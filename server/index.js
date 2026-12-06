import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { config, configIssues, ROOT } from './config.js';
import { getCatalog, invalidateCatalog } from './versions.js';
import { runBus, startRun, abortRun, getCurrentRun } from './run.js';
import { openPrivate, resolveBrowser } from './browser.js';
import { pingOnce, healthUrl } from './health.js';
import { checkUrl, checkUrls } from './url-guard.js';
import { createLimiters, trustProxySetting } from './rate-limit.js';
import { publicError } from './public-error.js';
import { securityHeaders, staticCacheHeaders } from './security-headers.js';
import {
  getOverview,
  getKeyMatrix,
  getKeyGrid,
  getGroup,
  planChange,
  applyChange,
  getSplitPlan,
  applySplit,
  getReleaseOptions,
  createReleases,
} from './library.js';
import { getTargets, checkAll, getLogs, startRestart, publicJob } from './monitor.js';
import { getServers, getServerDetail } from './metrics.js';
import { SnykService, CooldownError, NotFoundError as SnykNotFoundError, describe as describeSnykError } from './snyk/service.ts';
import { QueryError as SnykQueryError } from './snyk/queries.ts';
import { SnykError } from './snyk/errors.ts';
import { CollectInProgressError } from './snyk/collect.ts';
import { AzdoError, AzdoHttpReader } from './tnr/azdo.ts';
import { AzdoBuildQueue } from './tnr/queue.ts';
import { TnrService, TnrConflictError, TnrNotFoundError, TnrQueryError } from './tnr/service.ts';
import { FIXTURE_PIPELINES, fakeAzure } from './tnr/fixtures.ts';
import { sessionMiddleware, sessionState, resetSession } from './session.js';

/** Une instance par session en demo, une seule hors demo. */
const sessionScoped = (create) => {
  const state = sessionState(() => ({ instance: create() }));
  return () => state().instance;
};

const app = express();
// N'annonce pas la techno du serveur (en-tete X-Powered-By: Express, signale par Snyk Code).
app.disable('x-powered-by');
// Appli hebergee derriere un proxy : TRUST_PROXY=1 pour lire l'IP du client (limites de debit).
app.set('trust proxy', trustProxySetting(process.env.TRUST_PROXY));
// CSP et en-tetes de securite sur toutes les reponses (server/security-headers.js).
app.use(securityHeaders());
// Limites de debit par IP, avant toute route (API et fichiers statiques).
const limiters = createLimiters();
app.use(limiters.all);
app.use('/api', limiters.actions);
// Le recapitulatif d'une duplication contient toutes les valeurs avant/apres.
// Le webhook Snyk est signe sur le corps brut : on le conserve pour cette route seulement.
app.use(
  express.json({
    limit: '5mb',
    verify: (req, res, buf) => {
      if (req.originalUrl.startsWith('/api/snyk/webhook')) req.rawBody = Buffer.from(buf);
    },
  }),
);

// Demo : chaque visiteur a son propre etat (server/session.js). Apres express.json : le contexte
// AsyncLocalStorage doit couvrir les gestionnaires, pas la lecture du corps de la requete.
app.use('/api', sessionMiddleware());

/* ---------------------------------- API --------------------------------- */

/** Demo : repart d'un etat neuf (nouvelle session). */
app.post('/api/demo/reset', (req, res) => {
  if (!config.demo) return res.status(404).json({ error: 'Route réservée à la démo' });
  resetSession(req, res);
  res.json({ ok: true });
});

app.get('/api/status', (req, res) => {
  res.json({
    ok: true,
    demo: config.demo,
    mock: config.mock,
    org: config.azure.org,
    project: config.azure.project,
    configFile: path.relative(ROOT, config.configFile),
    issues: configIssues(),
    browser: resolveBrowser(),
    stages: config.stages,
    healthCheck: config.healthCheck,
  });
});

app.get('/api/catalog', async (req, res) => {
  try {
    const data = await getCatalog({ force: req.query.refresh === '1' });
    res.json(data);
  } catch (error) {
    res.status(502).json(publicError(error, 502));
  }
});

app.post('/api/deploy', async (req, res) => {
  const { version, brandKeys } = req.body ?? {};
  if (!version) return res.status(400).json({ error: 'version manquante' });
  try {
    const run = await startRun({ version, brandKeys });
    res.json(run);
  } catch (error) {
    const status = error.code === 'RUN_IN_PROGRESS' ? 409 : 400;
    res.status(status).json(publicError(error, status, { code: error.code }));
  }
});

app.post('/api/deploy/abort', (req, res) => {
  res.json(abortRun() ?? { state: 'idle' });
});

app.get('/api/run', (req, res) => {
  res.json(getCurrentRun() ?? { state: 'idle' });
});

/** Flux live du deroulement de la livraison. */
app.get('/api/run/stream', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const send = (run) => {
    res.write(`data: ${JSON.stringify(run ?? { state: 'idle' })}\n\n`);
  };

  // Bus de la session du visiteur (une livraison simulee ne s'affiche que chez lui en demo).
  const bus = runBus();
  send(getCurrentRun());
  const onRun = (run) => send(run);
  bus.on('run', onRun);

  // Empeche les proxys de couper la connexion quand rien ne bouge.
  const keepAlive = setInterval(() => res.write(': ping\n\n'), 15_000);

  req.on('close', () => {
    clearInterval(keepAlive);
    bus.off('run', onRun);
  });
});

/* Les URL viennent du navigateur : seules celles de la config (sites des brands, Azure DevOps)
 * sont acceptees, normalisees (server/url-guard.js). */
app.post('/api/open-private', (req, res) => {
  const { urls, mode } = req.body ?? {};
  if (mode !== undefined && !['incognito', 'temp-profile', 'normal'].includes(mode)) {
    return res.status(400).json({ ok: false, reason: `Mode inconnu : ${mode}` });
  }
  const checked = checkUrls(urls);
  if (checked.rejected.length) return res.status(400).json({ ok: false, reason: checked.rejected.join(' ; ') });
  const result = openPrivate(checked.urls, { mode });
  res.status(result.ok || result.demo ? 200 : 500).json(result);
});

app.post('/api/ping', async (req, res) => {
  const checked = checkUrl(req.body?.url);
  if (!checked.ok) return res.status(400).json({ error: checked.reason });
  res.json(await pingOnce(healthUrl(checked.url)));
});

/** Verifie les 7 sites d'un coup, sans livrer. Sert a repondre a la question
 *  "est-ce que tout est debout ?" en rouvrant la page le lendemain. */
app.post('/api/ping-all', async (req, res) => {
  const target = req.body?.target === 'prod' ? 'prod' : 'preprod';
  const results = await Promise.all(
    config.brands.map(async (brand) => {
      const url = target === 'prod' ? brand.prodUrl : brand.url;
      if (!url) {
        return { key: brand.key, ok: false, status: null, error: 'aucune URL configurée' };
      }
      const result = await pingOnce(healthUrl(url));
      return { key: brand.key, ...result };
    }),
  );
  res.json({ checkedAt: new Date().toISOString(), target, results });
});

/* ------------------------- Configuration (librairies) ------------------------- */

/** Erreur metier -> 4xx avec les etapes deja faites ; erreur Azure -> 502. */
function sendError(res, error) {
  const status = error.status && error.status < 600 ? error.status : 502;
  // Les etapes deja faites restent visibles : elles disent quoi verifier dans Azure.
  res.status(status).json(publicError(error, status, { steps: error.steps ?? [] }));
}

const route = (handler) => async (req, res) => {
  try {
    res.json(await handler(req));
  } catch (error) {
    sendError(res, error);
  }
};

app.get('/api/config/overview', route((req) => getOverview({ force: req.query.refresh === '1' })));
app.get('/api/config/key', route((req) => getKeyMatrix(String(req.query.name ?? ''), { force: req.query.refresh === '1' })));
app.get('/api/config/grid', route((req) => getKeyGrid(String(req.query.name ?? ''), { force: req.query.refresh === '1' })));
app.get('/api/config/group', route((req) => getGroup(req.query.id, { force: req.query.refresh === '1' })));
app.post('/api/config/plan', route((req) => planChange(req.body?.intent)));
app.post('/api/config/apply', route((req) => applyChange(req.body?.plan)));
app.get('/api/config/split', route((req) => getSplitPlan(String(req.query.env ?? ''))));
app.post('/api/config/split', route((req) => applySplit(String(req.body?.env ?? ''), { createOnly: !!req.body?.createOnly })));
app.get('/api/config/release-options', route((req) => getReleaseOptions(String(req.query.env ?? ''))));
app.post('/api/config/releases', route((req) => createReleases(req.body ?? {})));

/* ------------------------------ Health Check ------------------------------ */

app.get('/api/health/targets', route(() => getTargets()));
app.post('/api/health/check', route((req) => checkAll({ envs: req.body?.envs })));
app.get('/api/health/logs', route((req) => getLogs(String(req.query.env ?? ''), String(req.query.brand ?? ''))));
app.post('/api/health/restart', route((req) => startRestart(req.body ?? {})));
app.get('/api/health/servers', route((req) => getServers({ force: req.query.refresh === '1' })));
app.get('/api/health/server', route((req) => getServerDetail(String(req.query.name ?? ''), String(req.query.range ?? '1h'))));
app.get('/api/health/job', route(() => publicJob() ?? { state: 'idle' }));

/* ---------------------------------- TNR --------------------------------- */

/** Adresse de Cockpit dans les prompts TNR (liens des captures). */
const tnrCockpitUrl = process.env.APP_PUBLIC_URL?.trim().replace(/\/+$/, '') || `http://localhost:${config.port}`;

/** Lecture seule des pipelines Playwright. En mode MOCK : faux Azure (server/tnr/fixtures.ts). */
function createTnr() {
  if (config.mock) {
    const fake = fakeAzure(Date.now());
    return new TnrService({ reader: fake.reader, queue: fake.queue, cockpitUrl: tnrCockpitUrl, settings: { ...config.tnr, pipelines: FIXTURE_PIPELINES } });
  }
  const { org, project, pat } = config.azure;
  const missing = ['AZDO_ORG', 'AZDO_PROJECT', 'AZDO_PAT'].filter((_, i) => ![org, project, pat][i]);
  return new TnrService({
    reader: missing.length ? null : new AzdoHttpReader({ org, project, pat }),
    queue: missing.length ? null : new AzdoBuildQueue({ org, project, pat }),
    settings: config.tnr,
    cockpitUrl: tnrCockpitUrl,
    problem: `Azure DevOps non configuré : ${missing.join(', ')} manquant(s) dans .env.`,
  });
}
/** Service TNR : par session en demo (chaque visiteur a sa file de relances simulees). */
const tnr = sessionScoped(createTnr);

function tnrError(res, error) {
  const status =
    error instanceof TnrQueryError ? 400 : error instanceof TnrNotFoundError ? 404 : error instanceof TnrConflictError ? 409 : error instanceof AzdoError ? 502 : 500;
  if (status >= 500) console.error(`  [tnr] ${error instanceof Error ? error.message : String(error)}`);
  res.status(status).json(publicError(error, status));
}

const tnrRoute = (handler) => async (req, res) => {
  try {
    res.json(await handler(req));
  } catch (error) {
    tnrError(res, error);
  }
};

/* Derniers runs des pipelines TNR (?refresh=1 pour relire Azure, sinon cache de 2 min). */
app.get('/api/tnr/overview', tnrRoute((req) => tnr().overview({ refresh: req.query.refresh === '1' })));
/* Tests en echec, etapes en erreur (fin de log) et artefacts d'un run d'un pipeline TNR suivi. */
app.get('/api/tnr/runs/:id/failures', tnrRoute((req) => tnr().failures(req.params.id)));
/* Log d'une etape d'un run (5000 dernieres lignes au plus). */
app.get('/api/tnr/runs/:id/logs/:logId', tnrRoute((req) => tnr().log(req.params.id, req.params.logId)));
/* Relance d'un pipeline TNR suivi (seule ecriture de l'onglet). Corps JSON { confirm: "<label>" } exige :
   un formulaire d'un autre site ne peut pas envoyer de JSON sans pre-requete CORS, donc pas de relance a son insu. */
app.post(
  '/api/tnr/pipelines/:label/run',
  tnrRoute(async (req) => {
    if (!req.is('application/json') || req.body?.confirm !== req.params.label) throw new TnrQueryError('Confirmation de la relance manquante');
    const result = await tnr().relaunch(req.params.label);
    console.log(`  [tnr] relance ${result.label} : run #${result.buildNumber}${result.branch ? ` (${result.branch})` : ''}`);
    return result;
  }),
);
/* Prompt Claude Code pour un test en echec du run (?job=WBE1&test=<nom complet>), genere a la demande. */
app.get('/api/tnr/runs/:id/prompt', tnrRoute((req) => tnr().testPrompt(req.params.id, req.query.job, req.query.test)));
/* Captures d'ecran des tests en echec d'un run (artefacts Defect_Screenshots), sans les images. */
app.get('/api/tnr/runs/:id/screenshots', tnrRoute((req) => tnr().screenshots(req.params.id)));
/* Une capture (?artifact=&file=) : seulement une image listee pour ce run, jamais un autre fichier. */
app.get('/api/tnr/runs/:id/screenshot', async (req, res) => {
  try {
    const { type, data } = await tnr().screenshot(req.params.id, req.query.artifact, req.query.file);
    res.set({
      'Content-Type': type,
      'Content-Length': String(data.length),
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'",
    });
    res.end(data);
  } catch (error) {
    tnrError(res, error);
  }
});

/* ---------------------------------- Snyk -------------------------------- */

/** Service Snyk : par session en demo (base :memory: propre a chaque visiteur, masquages compris). */
const snyk = sessionScoped(() => new SnykService({ rawSettings: config.snyk, env: process.env, root: ROOT, localUrl: `http://localhost:${config.port}`, demo: config.demo }));

/** Demo : routes qui contactent Snyk ou Teams, ou recoivent leurs appels. Desactivees, avec un message. */
const demoOff = (what) => (req, res, next) => (config.demo ? res.status(403).json({ error: `Démo : ${what} (aucun appel à Snyk ni à Teams).` }) : next());

/** Erreurs Snyk -> statut HTTP de NOTRE API (un 401 Snyk n'est pas un 401 de l'appli). */
function sendSnykError(res, error) {
  if (error instanceof CollectInProgressError) return res.status(409).json(publicError(error, 409));
  if (error instanceof SnykQueryError) return res.status(400).json(publicError(error, 400));
  if (error instanceof SnykNotFoundError) return res.status(404).json(publicError(error, 404));
  if (error instanceof CooldownError) {
    res.set('Retry-After', String(Math.ceil(error.retryInMs / 1000)));
    return res.status(429).json(publicError(error, 429));
  }
  if (error instanceof SnykError) {
    const status = error.kind === 'config' ? 503 : 502;
    return res.status(status).json(publicError(error, status, { kind: error.kind }));
  }
  console.error(`  [snyk] ${describeSnykError(error)}`);
  return res.status(500).json(publicError(error, 500));
}

const snykRoute = (handler) => async (req, res) => {
  try {
    res.json(await handler(req));
  } catch (error) {
    sendSnykError(res, error);
  }
};

/** Resultat de collecte pour le front : les alertes en resume (le detail se lit via les routes de donnees). */
const publicCollect = (result) => ({
  ...result,
  alerts: result.alerts.map((a) => ({ id: a.id, title: a.title, severity: a.severity, projectId: a.projectId, url: a.url })),
  alertProjects: result.alertProjects.map((p) => ({ id: p.id, name: p.name })),
});

app.get('/api/snyk/status', snykRoute(() => snyk().status()));

/* Donnees agregees. Filtres communs (query string, listes separees par des virgules) :
 *   category=runtime,tooling (defaut) | org=<slug>,... | repo=<repo Azure>,... | project=<id>,...
 *   kind=sca,code,license,iac,other
 *   severity=critical,high,... | state=open (defaut),masked,ignored,resolved | fixable=true|false
 *   q=texte | since=<date ISO de decouverte> | sort=priority|discovered|updated|project | limit | offset */
app.get('/api/snyk/scope', snykRoute((req) => snyk().scope(req.query)));
/* Prompt de remediation autonome d'un repo, a coller dans Claude Code (?repo=Projet Azure/Repo). */
app.get('/api/snyk/prompt', snykRoute((req) => snyk().prompt(req.query)));
app.get('/api/snyk/summary', snykRoute((req) => snyk().summary(req.query)));
app.get('/api/snyk/issues', snykRoute((req) => snyk().issues(req.query)));
app.get('/api/snyk/top', snykRoute((req) => snyk().top(req.query)));
app.get('/api/snyk/trend', snykRoute((req) => snyk().trend(req.query)));
app.get('/api/snyk/events', snykRoute((req) => snyk().events(req.query)));

/* Alertes Teams : historique et message de test (valide le lien du workflow). */
app.get('/api/snyk/alerts', snykRoute(() => snyk().alerts()));
app.post('/api/snyk/alerts/test', demoOff('test des alertes Teams désactivé'), snykRoute(() => snyk().testTeams()));

/* Webhook Snyk (appli hebergee, URL https publique). Signature HMAC verifiee sur le corps brut ;
 * un project_snapshot d'un projet suivi declenche une collecte (regroupee sur 60 s). */
app.post('/api/snyk/webhook', demoOff('webhook Snyk désactivé'), (req, res) => {
  const result = snyk().handleWebhook({ rawBody: req.rawBody, headers: req.headers });
  res.status(result.status).json(result.body);
});

/* Masquage local (Snyk n'est pas modifie). Corps : { reason, author, expiresAt? } / { author }. */
app.get('/api/snyk/masks', snykRoute((req) => snyk().masks(req.query)));
app.put('/api/snyk/issues/:id/mask', snykRoute((req) => snyk().mask(req.params.id, req.body)));
app.delete('/api/snyk/issues/:id/mask', snykRoute((req) => snyk().unmask(req.params.id, req.body)));

/** Bouton "Rafraichir" de l'onglet : meme niveau de confiance que les autres actions de l'UI,
 *  avec un delai minimal entre deux collectes (manualCooldownMs). En demo : collecte sur le faux client
 *  (donnees du jour), sans aucun appel reseau. */
app.post('/api/snyk/refresh', snykRoute(async () => publicCollect(await snyk().collect('manual'))));

/** Cron externe (appli hebergee) : `Authorization: Bearer <SNYK_COLLECT_SECRET>`.
 *  Desactivee tant que SNYK_COLLECT_SECRET n'est pas defini. */
app.post('/api/snyk/collect', demoOff('collecte Snyk désactivée'), async (req, res) => {
  if (!snyk().cronEnabled) return res.status(404).json({ error: 'Route desactivee : SNYK_COLLECT_SECRET non defini' });
  const header = String(req.get('authorization') ?? '');
  const provided = header.startsWith('Bearer ') ? header.slice(7) : undefined;
  if (!snyk().verifyCollectSecret(provided)) return res.status(401).json({ error: 'Secret invalide' });
  try {
    res.json(publicCollect(await snyk().collect('cron')));
  } catch (error) {
    sendSnykError(res, error);
  }
});

app.post('/api/cache/clear', (req, res) => {
  invalidateCatalog();
  res.json({ ok: true });
});

/* ------------------------- Front statique (prod) ------------------------- */

const dist = path.join(ROOT, 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { setHeaders: staticCacheHeaders }));
  app.get(/^(?!\/api).*/, (req, res) => res.sendFile(path.join(dist, 'index.html'), { headers: { 'Cache-Control': 'no-cache' } }));
}

/* -------------------------------- Demarrage ------------------------------ */

// HOST : adresse d'ecoute (ex. 127.0.0.1 derriere un reverse proxy sur la meme machine). Par defaut, toutes.
export const server = app.listen(config.port, config.host, () => {
  const issues = configIssues();
  console.log('');
  console.log(`  Cockpit — serveur sur http://${config.host ?? 'localhost'}:${config.port}`);
  if (config.demo) console.log('  MODE DEMO : donnees fictives, aucun appel externe (verrouille).');
  else if (config.mock) console.log('  MODE MOCK : aucune requete vers Azure DevOps.');
  else console.log(`  Azure DevOps : ${config.azure.org} / ${config.azure.project}`);
  console.log(`  Config : ${path.relative(ROOT, config.configFile)}`);
  if (fs.existsSync(dist)) console.log(`  Front servi depuis dist/`);
  else console.log(`  Front en dev : http://localhost:5173`);
  for (const issue of issues) {
    console.log(`  [${issue.level === 'error' ? 'ERREUR' : 'info'}] ${issue.message}`);
  }
  console.log('');
  if (!config.mock) snyk().start();
});

/* Arret propre (docker stop, systemctl stop) : ferme les connexions ouvertes, dont les flux SSE. */
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    console.log(`  ${signal} recu : arret du serveur.`);
    server.close(() => process.exit(0));
    server.closeAllConnections();
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
