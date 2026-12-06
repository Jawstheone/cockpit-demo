import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT } from './config.js';
import { getCatalog, invalidateCatalog } from './versions.js';
import { getRelease, deployStage, findStage, listPendingApprovals, releaseWebUrl } from './client.js';
import { waitUntilUp, healthUrl } from './health.js';
import { sessionState } from './session.js';

function newBus() {
  const bus = new EventEmitter();
  bus.setMaxListeners(50);
  return bus;
}

/**
 * Statuts d'une brand pendant une livraison :
 * pending -> triggering -> queued -> deploying -> deployed -> checking -> up
 *                                              \-> failed (a n'importe quelle etape)
 * skipped : la version choisie n'existe pas pour cette brand.
 */
export const BRAND_STATUS = {
  pending: 'pending',
  triggering: 'triggering',
  queued: 'queued',
  deploying: 'deploying',
  deployed: 'deployed',
  checking: 'checking',
  up: 'up',
  failed: 'failed',
  skipped: 'skipped',
};

const TERMINAL = new Set([BRAND_STATUS.up, BRAND_STATUS.failed, BRAND_STATUS.skipped]);

const AZURE_FAILED = new Set(['rejected', 'canceled', 'partiallySucceeded']);

/** Livraison courante, son bus SSE et son abort : par session en demo (server/session.js). */
const S = sessionState(() => ({ bus: newBus(), currentRun: restore(), abortController: null }));

/** Bus des mises a jour de la livraison (flux SSE) de la session courante. */
export const runBus = () => S().bus;

/* --------------------------- Persistance disque --------------------------- */
/* Fermer l'onglet ne perd rien (l'etat vit cote serveur et le flux SSE le
   renvoie a la reconnexion). Redemarrer le serveur, si : d'ou ce fichier.
   Il garde la derniere livraison, pour retrouver ses liens et son resultat
   le lendemain matin. */

const STATE_FILE = path.join(ROOT, '.run-state.json');
let saveTimer = null;

function save({ immediate = false } = {}) {
  // Demo : la livraison reste en memoire, rien n'est ecrit sur le disque.
  if (config.demo) return;
  clearTimeout(saveTimer);
  const write = () => {
    try {
      fs.writeFileSync(STATE_FILE, JSON.stringify(S().currentRun ?? null), 'utf8');
    } catch {
      // Un disque plein ou un dossier en lecture seule ne doit pas casser
      // une livraison en cours : la persistance est un confort, pas un besoin.
    }
  };
  if (immediate) write();
  else saveTimer = setTimeout(write, 400);
}

function restore() {
  if (config.demo) return null;
  try {
    if (!fs.existsSync(STATE_FILE)) return null;
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (!saved?.brands) return null;

    // Une livraison qui tournait au moment de l'arret : on ne peut pas
    // reprendre le suivi (les timers sont morts), et surtout on ne va pas
    // pretendre qu'elle a reussi. On dit exactement ce qui s'est passe.
    if (saved.state === 'running') {
      for (const brand of saved.brands) {
        if (!TERMINAL.has(brand.status)) {
          brand.status = BRAND_STATUS.failed;
          brand.message = 'Suivi perdu au redémarrage du serveur (le déploiement Azure, lui, a continué)';
        }
      }
      saved.state = 'finished';
      saved.outcome = 'partial';
      saved.interrupted = true;
    }
    saved.restored = true;
    return saved;
  } catch {
    return null;
  }
}

export function getCurrentRun() {
  return S().currentRun;
}

function emit() {
  S().bus.emit('run', S().currentRun);
  save({ immediate: S().currentRun?.state === 'finished' });
}

function patchBrand(key, patch) {
  const brand = S().currentRun.brands.find((b) => b.key === key);
  if (!brand) return;
  Object.assign(brand, patch, { updatedAt: new Date().toISOString() });
  recomputeRunState();
  emit();
}

function recomputeRunState() {
  const brands = S().currentRun.brands;
  const done = brands.every((b) => TERMINAL.has(b.status));
  if (!done) {
    S().currentRun.state = 'running';
    return;
  }
  S().currentRun.state = 'finished';
  S().currentRun.finishedAt ??= new Date().toISOString();
  const failed = brands.filter((b) => b.status === BRAND_STATUS.failed).length;
  const up = brands.filter((b) => b.status === BRAND_STATUS.up).length;
  S().currentRun.outcome = failed === 0 ? 'success' : up > 0 ? 'partial' : 'failure';
}

export async function startRun({ version, brandKeys }) {
  if (S().currentRun && S().currentRun.state === 'running') {
    const error = new Error('Une livraison est deja en cours.');
    error.code = 'RUN_IN_PROGRESS';
    throw error;
  }

  invalidateCatalog();
  const catalog = await getCatalog({ force: true });
  const versionEntry = catalog.versions.find((v) => v.version === version);
  if (!versionEntry) {
    const error = new Error(`Version ${version} introuvable dans les releases disponibles.`);
    error.code = 'VERSION_NOT_FOUND';
    throw error;
  }

  const selected = config.brands.filter(
    (brand) => !brandKeys?.length || brandKeys.includes(brand.key),
  );

  S().abortController = new AbortController();
  S().currentRun = {
    id: randomUUID(),
    version,
    state: 'running',
    outcome: null,
    mock: config.mock,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    approvalWarning: null,
    brands: selected.map((brand) => {
      const candidate = versionEntry.byBrand[brand.key];
      return {
        key: brand.key,
        name: brand.name,
        color: brand.color ?? null,
        url: brand.url ?? null,
        definitionId: brand.definitionId,
        status: candidate ? BRAND_STATUS.pending : BRAND_STATUS.skipped,
        message: candidate ? null : `Version ${version} absente de cette CD`,
        releaseId: candidate?.releaseId ?? null,
        releaseName: candidate?.releaseName ?? null,
        environmentId: candidate?.environmentId ?? null,
        webUrl: candidate?.webUrl ?? null,
        healthAttempts: 0,
        healthStatus: null,
        startedAt: null,
        finishedAt: null,
        updatedAt: new Date().toISOString(),
      };
    }),
  };
  emit();

  // On ne bloque pas la reponse HTTP : la livraison vit dans le bus SSE.
  runAll(versionEntry).catch((error) => {
    S().currentRun.state = 'finished';
    S().currentRun.outcome = 'failure';
    S().currentRun.error = error.message;
    S().currentRun.finishedAt = new Date().toISOString();
    emit();
  });

  return S().currentRun;
}

export function abortRun() {
  S().abortController?.abort();
  if (S().currentRun?.state === 'running') {
    for (const brand of S().currentRun.brands) {
      if (!TERMINAL.has(brand.status)) {
        brand.status = BRAND_STATUS.failed;
        brand.message = 'Suivi interrompu (le deploiement Azure, lui, continue)';
      }
    }
    recomputeRunState();
    emit();
  }
  return S().currentRun;
}

async function runAll(versionEntry) {
  const todo = S().currentRun.brands.filter((b) => b.status === BRAND_STATUS.pending);
  const limit = Math.max(1, config.deploy.maxParallel);

  const queue = [...todo];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) {
      const brand = queue.shift();
      await deployBrand(brand, versionEntry).catch((error) => {
        patchBrand(brand.key, { status: BRAND_STATUS.failed, message: error.message });
      });
    }
  });
  await Promise.all(workers);

  await checkPendingApprovals();
  recomputeRunState();
  emit();
}

async function deployBrand(brand, versionEntry) {
  const candidate = versionEntry.byBrand[brand.key];
  patchBrand(brand.key, {
    status: BRAND_STATUS.triggering,
    startedAt: new Date().toISOString(),
    message: 'Declenchement du stage pre-prod',
  });

  await deployStage(candidate.releaseId, candidate.environmentId, `Cockpit - ${versionEntry.version}`);
  patchBrand(brand.key, { status: BRAND_STATUS.queued, message: 'En file d\'attente Azure' });

  const brandConfig = config.brands.find((b) => b.key === brand.key);
  const deadline = Date.now() + config.deploy.deployTimeoutMs;

  while (Date.now() < deadline) {
    if (S().abortController.signal.aborted) return;
    await sleep(config.deploy.pollIntervalMs);

    const release = await getRelease(candidate.releaseId);
    const stage = findStage(release.environments, brandConfig.stages.preprod);
    const status = stage?.status ?? 'unknown';

    if (status === 'inProgress') {
      patchBrand(brand.key, {
        status: BRAND_STATUS.deploying,
        message: 'Deploiement en cours',
        webUrl: releaseWebUrl(release, stage.id),
      });
    } else if (status === 'succeeded') {
      patchBrand(brand.key, { status: BRAND_STATUS.deployed, message: 'Stage pre-prod OK' });
      await runHealthCheck(brand, brandConfig);
      return;
    } else if (AZURE_FAILED.has(status)) {
      patchBrand(brand.key, {
        status: BRAND_STATUS.failed,
        message: `Stage Azure : ${status}`,
        finishedAt: new Date().toISOString(),
      });
      return;
    } else {
      patchBrand(brand.key, { status: BRAND_STATUS.queued, message: `Stage : ${status}` });
    }
  }

  patchBrand(brand.key, {
    status: BRAND_STATUS.failed,
    message: 'Timeout du suivi de deploiement',
    finishedAt: new Date().toISOString(),
  });
}

async function runHealthCheck(brand, brandConfig) {
  if (!config.healthCheck.enabled || !brandConfig.url) {
    patchBrand(brand.key, {
      status: BRAND_STATUS.up,
      message: brandConfig.url ? 'Health check desactive' : 'Pas d\'URL configuree',
      finishedAt: new Date().toISOString(),
    });
    return;
  }

  const url = healthUrl(brandConfig.url);
  patchBrand(brand.key, { status: BRAND_STATUS.checking, message: `Verification de ${url}` });

  const result = await waitUntilUp(url, {
    signal: S().abortController.signal,
    onAttempt: ({ attempt, result: attemptResult }) => {
      patchBrand(brand.key, {
        healthAttempts: attempt,
        healthStatus: attemptResult.status,
        message: attemptResult.ok
          ? 'Site UP'
          : `Tentative ${attempt} : ${attemptResult.status ?? attemptResult.error}`,
      });
    },
  });

  patchBrand(brand.key, {
    status: result.ok ? BRAND_STATUS.up : BRAND_STATUS.failed,
    message: result.ok
      ? `Site UP (HTTP ${result.status ?? 200})`
      : `Site injoignable apres ${result.attempts} tentatives (${result.error ?? result.status})`,
    healthAttempts: result.attempts ?? 0,
    healthStatus: result.status ?? null,
    finishedAt: new Date().toISOString(),
  });
}

/** Lecture seule : on previent qu'une approbation prod-swap attend,
 *  et surtout on ne la valide pas. */
async function checkPendingApprovals() {
  try {
    const releaseIds = S().currentRun.brands.map((b) => b.releaseId).filter(Boolean);
    const approvals = await listPendingApprovals(releaseIds);
    if (approvals.length) {
      S().currentRun.approvalWarning = {
        count: approvals.length,
        message:
          'Des approbations sont en attente cote Azure (prod-swap). Cockpit ne les valide jamais : a laisser en l\'etat.',
        items: approvals.map((a) => ({
          releaseName: a.release?.name ?? null,
          stage: a.releaseEnvironment?.name ?? null,
        })),
      };
      emit();
    }
  } catch {
    // Pas de scope approvals sur le PAT : ce n'est pas bloquant.
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
