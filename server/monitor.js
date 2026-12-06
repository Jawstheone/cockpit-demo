/**
 * Onglet Health Check : etat des 7 sites sur chaque environnement, logs Azure
 * d'une app, et redemarrage. Portage de scripts shell (health-*.sh,
 * restart-*.sh), en direct depuis le poste au lieu d'une pipeline.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config, ROOT } from './config.js';
import { pingOnce } from './health.js';
import { sessionState } from './session.js';
import { activityLog, azureStatus, getSite, restartSite, siteLogs } from './arm.js';

const H = config.health;
const AUDIT_FILE = path.join(ROOT, 'config-audit.log');

/** Memes en-tetes que les scripts : le CDN bloque les clients qui ne ressemblent pas a un navigateur. */
const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
};

export class MonitorError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function fill(template, brand) {
  const trim = (u) => String(u ?? '').replace(/\/+$/, '');
  if (/\{url\}/.test(template) && !brand.url) return null;
  if (/\{prodUrl\}/.test(template) && !brand.prodUrl) return null;
  return template
    .replace('{slug}', brand.health.slug)
    .replace('{url}', trim(brand.url))
    .replace('{prodUrl}', trim(brand.prodUrl));
}

/** Une case de la grille : env x brand, avec son app Azure. */
export function target(envKey, brandKey) {
  const env = H.environments.find((e) => e.key === envKey);
  if (!env) throw new MonitorError(`Environnement inconnu : ${envKey}`);
  const brand = config.brands.find((b) => b.key === brandKey);
  if (!brand) throw new MonitorError(`Brand inconnue : ${brandKey}`);
  const ref = brand.health.apps[env.apps ?? env.key] ?? (config.mock ? `mock-${env.apps ?? env.key}-${brand.key}` : null);
  const [app, slot] = ref ? ref.split('/') : [null, null];
  return {
    env,
    brand,
    url: fill(env.url, brand),
    app,
    slot: slot ?? null,
    resourceGroup: env.resourceGroup,
    canRestart: !!env.allowRestart && !!app,
  };
}

export async function getTargets() {
  return {
    mock: config.mock,
    azure: config.mock ? { ok: true, subscription: 'mock', error: null } : await azureStatus(),
    environments: H.environments.map((env) => ({
      key: env.key,
      label: env.label,
      note: env.note ?? null,
      resourceGroup: env.resourceGroup,
      allowRestart: !!env.allowRestart,
      apps: config.brands.map((brand) => {
        const t = target(env.key, brand.key);
        return { brandKey: brand.key, url: t.url, app: t.app, slot: t.slot };
      }),
    })),
    brands: config.brands.map((b) => ({ key: b.key, name: b.name, color: b.color ?? null })),
  };
}

/* ------------------------------------------------------------------ */
/* Mock                                                                */
/* ------------------------------------------------------------------ */

/** En mock, Brand 4 est migree (redirigee vers le site groupe www.example.com), Brand 2 redirige ailleurs. */
const mockRedirect = new Map([
  ['prod|brand-4', 'https://www.example.com/fr-fr/brand-4'],
  ['prod|brand-2', 'https://www.brand2.example.net/fr-fr/'],
]);

const mockDown = new Map([
  ['sta-origin|brand-2', 503],
  ['dev|brand-5', null],
]);

function mockPing(t) {
  const sleep = 150 + Math.round(Math.random() * 600);
  return new Promise((resolve) =>
    setTimeout(() => {
      const key = `${t.env.key}|${t.brand.key}`;
      if (!mockDown.has(key)) return resolve({ ok: true, status: 200, durationMs: sleep, error: null, finalUrl: mockRedirect.get(key) ?? t.url });
      const status = mockDown.get(key);
      resolve({ ok: false, status, durationMs: status ? sleep : H.requestTimeoutMs, error: status ? null : 'timeout' });
    }, sleep),
  );
}

/* ------------------------------------------------------------------ */
/* Verification                                                        */
/* ------------------------------------------------------------------ */

async function ping(t, timeoutMs = H.requestTimeoutMs) {
  if (!t.url) return { ok: false, status: null, durationMs: 0, error: 'URL non configurée' };
  if (config.mock) return mockPing(t);
  return pingOnce(t.url, { requestTimeoutMs: timeoutMs, expectStatus: [200], headers: BROWSER_HEADERS });
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/** Ou le site a fini par atterrir, s'il a quitte son propre domaine. */
function landing(requested, finalUrl) {
  if (!requested || !finalUrl) return { redirectedTo: null, migrated: false };
  let from;
  let to;
  try {
    from = new URL(requested).hostname;
    to = new URL(finalUrl).hostname;
  } catch {
    return { redirectedTo: null, migrated: false };
  }
  if (from === to) return { redirectedTo: null, migrated: false };
  const pattern = H.migratedHostPattern ? new RegExp(H.migratedHostPattern, 'i') : null;
  return { redirectedTo: finalUrl, migrated: !!pattern?.test(to) };
}

export async function checkAll({ envs } = {}) {
  const keys = envs?.length ? envs : H.environments.map((e) => e.key);
  const targets = keys.flatMap((envKey) => config.brands.map((b) => target(envKey, b.key)));
  const results = await pool(targets, 12, async (t) => {
    const r = await ping(t);
    return {
      env: t.env.key,
      brandKey: t.brand.key,
      ok: r.ok,
      status: r.status ?? null,
      durationMs: r.durationMs ?? null,
      error: r.error ?? null,
      ...landing(t.url, r.finalUrl),
      checkedAt: new Date().toISOString(),
    };
  });
  return { checkedAt: new Date().toISOString(), results };
}

/* ------------------------------------------------------------------ */
/* Logs                                                                */
/* ------------------------------------------------------------------ */

export async function getLogs(envKey, brandKey) {
  const t = target(envKey, brandKey);
  if (!t.app) throw new MonitorError(`Aucune Web App configurée pour ${t.brand.name} en ${t.env.label}.`);
  const where = { app: t.app, slot: t.slot, resourceGroup: t.resourceGroup };
  if (config.mock) {
    const now = Date.now();
    const line = (s, msg) => `${new Date(now - s * 1000).toISOString()} ${msg}`;
    return {
      ...where,
      state: 'Running',
      files: [
        {
          name: '2026_11_26_mock_default_docker.log', kind: 'app', lastUpdated: new Date(now).toISOString(), size: 2048, error: null,
          lines: [line(90, 'Listening on port 8080'), line(40, 'GET /fr-fr/ 200 412ms'), line(12, 'Error: connect ECONNREFUSED 10.0.0.12:443'), line(11, '    at TCPConnectWrap.afterConnect (node:net:1555:16)'), line(5, 'GET /fr-fr/ 503 30001ms')],
        },
        {
          name: '2026_11_26_mock_docker.log', kind: 'platform', lastUpdated: new Date(now - 60_000).toISOString(), size: 1024, error: null,
          lines: [line(300, 'Container mock_default started'), line(20, 'Container mock_default: Waiting for response to warmup request...')],
        },
      ],
      activity: [{ at: new Date(now - 3600_000).toISOString(), operation: 'Restart Web App', status: 'Succeeded', caller: 'mock@example.com' }],
      errors: [],
    };
  }
  const site = await getSite(t.resourceGroup, t.app, t.slot);
  const errors = [];
  const [files, activity] = await Promise.all([
    site.scmHost ? siteLogs(site.scmHost).catch((e) => (errors.push(`Logs : ${e.message}`), [])) : (errors.push('Pas d’hôte Kudu pour cette app.'), []),
    activityLog(site.id).catch((e) => (errors.push(`Journal d'activité : ${e.message}`), [])),
  ]);
  return { ...where, state: site.state, files, activity, errors };
}

/* ------------------------------------------------------------------ */
/* Redemarrage                                                         */
/* ------------------------------------------------------------------ */

/** Redemarrage en cours : par session en demo (server/session.js). */
const S = sessionState(() => ({ job: null }));

function audit(details) {
  // Demo : rien n'est ecrit sur le disque de l'instance publique.
  if (config.demo) return;
  try {
    const line = { at: new Date().toISOString(), user: os.userInfo().username, mock: config.mock, action: 'restart', ...details };
    fs.appendFileSync(AUDIT_FILE, `${JSON.stringify(line)}\n`, 'utf8');
  } catch {
    /* confort */
  }
}

export function getJob() {
  return S().job;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Redemarre les apps demandees puis attend leur retour en 200, comme restart-*.sh.
 * onlyKo : verifie d'abord et ne redemarre que celles qui ne repondent pas.
 */
export function startRestart({ targets: wanted, onlyKo = false } = {}) {
  if (S().job?.state === 'running') throw new MonitorError('Un redémarrage est déjà en cours.', 409);
  if (!Array.isArray(wanted) || !wanted.length) throw new MonitorError('Aucune app choisie.');
  const targets = wanted.map((w) => target(w.env, w.brandKey));
  const refused = targets.filter((t) => !t.canRestart);
  if (refused.length) {
    throw new MonitorError(`Redémarrage non autorisé : ${refused.map((t) => `${t.brand.name} · ${t.env.label}`).join(', ')}.`, 403);
  }

  // Staging et Staging origin partagent les memes apps : une seule fois chacune.
  const byApp = new Map();
  for (const t of targets) {
    const id = `${t.resourceGroup}/${t.app}/${t.slot ?? ''}`;
    if (!byApp.has(id)) byApp.set(id, t);
  }

  S().job = {
    id: Date.now().toString(36),
    state: 'running',
    onlyKo,
    startedAt: new Date().toISOString(),
    endedAt: null,
    items: [...byApp.values()].map((t) => ({
      env: t.env.key,
      brandKey: t.brand.key,
      app: t.slot ? `${t.app}/${t.slot}` : t.app,
      url: t.url,
      phase: onlyKo ? 'precheck' : 'pending',
      lastStatus: null,
      attempts: 0,
      message: null,
      _t: t,
    })),
  };
  const current = S().job;
  run(current).catch((error) => {
    current.state = 'finished';
    current.endedAt = new Date().toISOString();
    for (const item of current.items) if (!['up', 'skipped', 'error', 'timeout'].includes(item.phase)) {
      item.phase = 'error';
      item.message = error.message;
    }
  });
  return publicJob(current);
}

export function publicJob(j = S().job) {
  if (!j) return null;
  return { ...j, items: j.items.map(({ _t, ...rest }) => rest) };
}

async function run(current) {
  if (current.onlyKo) {
    await Promise.all(
      current.items.map(async (item) => {
        const r = await ping(item._t, 10_000);
        item.lastStatus = r.status;
        item.phase = r.ok ? 'skipped' : 'pending';
        item.message = r.ok ? 'déjà UP, pas de redémarrage' : null;
      }),
    );
  }
  const todo = current.items.filter((i) => i.phase === 'pending');

  await Promise.all(
    todo.map(async (item) => {
      const t = item._t;
      item.phase = 'restarting';
      try {
        if (config.mock) await sleep(800);
        else await restartSite(t.resourceGroup, t.app, t.slot);
        audit({ env: t.env.key, brandKey: t.brand.key, resourceGroup: t.resourceGroup, app: item.app, ok: true });
      } catch (error) {
        audit({ env: t.env.key, brandKey: t.brand.key, resourceGroup: t.resourceGroup, app: item.app, ok: false, error: error.message });
        if (!error.network) {
          item.phase = 'error';
          item.message = error.message;
          return;
        }
        // La requete est partie mais la reponse s'est perdue : Azure a pu redemarrer.
        // On juge sur le site lui-meme.
        item.message = `${error.message} L'ordre a pu passer : vérification du site.`;
      }
      item.phase = 'waiting';
      if (config.mock) {
        const appsKey = t.env.apps ?? t.env.key;
        for (const e of H.environments) if ((e.apps ?? e.key) === appsKey) mockDown.delete(`${e.key}|${t.brand.key}`);
      }
      // L'ancien processus peut encore repondre quelques secondes apres l'ordre de restart.
      await sleep(config.mock ? 1500 : H.restartGraceMs);
      const deadline = Date.now() + H.restartTimeoutMs;
      while (Date.now() < deadline) {
        item.attempts += 1;
        const r = await ping(t, 10_000);
        item.lastStatus = r.status;
        if (r.ok) {
          item.phase = 'up';
          item.message = `UP après ${item.attempts} essai(s)${item.message ? ' (réponse Azure perdue : vérifie le journal d’activité)' : ''}`;
          return;
        }
        await sleep(config.mock ? 1000 : H.restartIntervalMs);
      }
      item.phase = 'timeout';
      item.message = `toujours KO après ${Math.round(H.restartTimeoutMs / 1000)} s : consulte les logs`;
    }),
  );
  current.state = 'finished';
  current.endedAt = new Date().toISOString();
}
