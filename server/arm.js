/**
 * Azure Resource Manager + Kudu, avec la session `az login` de la personne
 * qui lance le serveur (pas de secret dans .env : chacun agit avec ses droits).
 *
 * GARDE-FOU RESTART : la seule ecriture possible est un POST .../restart sur
 * une Web App (ou un slot) declaree dans config.health, sur un environnement
 * qui autorise le restart. Tout le reste est en lecture (GET).
 */
import { execFile } from 'node:child_process';
import { config } from './config.js';

export const GUARD_RESTART = true;

const ARM = 'https://management.azure.com';
const WEB_API = '2023-12-01';

let token = null;

export class AzureLoginError extends Error {
  constructor(message) {
    super(message);
    this.status = 401;
  }
}

function az(args, timeout = 30_000) {
  return new Promise((resolve, reject) => {
    execFile('az', args, { timeout, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        if (error.code === 'ENOENT') return reject(new AzureLoginError('Azure CLI (az) introuvable : installe-le, puis lance az login.'));
        const hint = String(stderr).split('\n').find((l) => /az login/.test(l))?.trim();
        return reject(new AzureLoginError(`Session Azure absente ou expirée. Lance : ${hint ?? 'az login'}`));
      }
      resolve(stdout);
    });
  });
}

/** Jeton ARM de la session az, garde en memoire jusqu'a 5 min avant expiration. Jamais envoye au navigateur. */
async function armToken() {
  if (token && token.expiresAt - Date.now() > 5 * 60_000) return token;
  const raw = JSON.parse(await az(['account', 'get-access-token', '--resource', `${ARM}/`, '-o', 'json']));
  const expiresAt = raw.expires_on ? Number(raw.expires_on) * 1000 : new Date(raw.expiresOn).getTime();
  token = {
    value: raw.accessToken,
    expiresAt,
    subscription: config.health.subscription ?? raw.subscription,
    tenant: raw.tenant,
  };
  return token;
}

export async function azureStatus() {
  try {
    const t = await armToken();
    const sub = await armFetch('GET', `/subscriptions/${t.subscription}?api-version=2022-12-01`);
    return { ok: true, subscription: sub?.displayName ?? t.subscription, error: null };
  } catch (error) {
    return { ok: false, subscription: null, error: error.message };
  }
}

/** Les apps (et slots) que le restart a le droit de viser. */
function restartable() {
  const allowed = new Set();
  for (const env of config.health.environments) {
    if (!env.allowRestart) continue;
    for (const brand of config.brands) {
      const ref = brand.health.apps[env.apps ?? env.key];
      if (ref) allowed.add(`${env.resourceGroup}/${ref}`.toLowerCase());
    }
  }
  return allowed;
}

function assertRestartGuard(method, pathname) {
  if (method === 'GET') return;
  const m = /\/resourceGroups\/([^/]+)\/providers\/Microsoft\.Web\/sites\/([^/]+)(?:\/slots\/([^/]+))?\/restart$/i.exec(pathname);
  if (!GUARD_RESTART || !m) throw new Error(`GUARD_RESTART : ${method} ${pathname} bloqué.`);
  const ref = `${m[1]}/${m[2]}${m[3] ? `/${m[3]}` : ''}`.toLowerCase();
  if (!restartable().has(ref)) throw new Error(`GUARD_RESTART : ${ref} n'est pas une app redémarrable de la config.`);
}

async function armFetch(method, pathAndQuery) {
  const t = await armToken();
  assertRestartGuard(method, pathAndQuery.split('?')[0]);
  let res;
  try {
    res = await fetch(`${ARM}${pathAndQuery}`, {
      method,
      headers: { Authorization: `Bearer ${t.value}`, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    // "fetch failed" seul ne dit rien : la vraie raison est dans error.cause.
    const cause = error.cause?.code ?? error.cause?.message ?? error.message;
    const wrapped = new Error(`Connexion à Azure interrompue (${cause}).`);
    wrapped.network = true;
    throw wrapped;
  }
  if (res.status === 401) {
    token = null;
    throw new AzureLoginError('Session Azure refusée : relance az login.');
  }
  const text = await res.text();
  if (!res.ok) {
    let message = text.slice(0, 300);
    try {
      message = JSON.parse(text).error?.message ?? message;
    } catch {
      /* texte brut */
    }
    const error = new Error(`Azure ${res.status} : ${message}`);
    error.status = res.status === 403 ? 403 : 502;
    throw error;
  }
  return text ? JSON.parse(text) : null;
}

function sitePath(t, rg, app, slot) {
  return `/subscriptions/${t.subscription}/resourceGroups/${rg}/providers/Microsoft.Web/sites/${app}${slot ? `/slots/${slot}` : ''}`;
}

/** Etat ARM d'une Web App (ou d'un slot) + nom d'hote Kudu. */
export async function getSite(rg, app, slot) {
  const t = await armToken();
  const site = await armFetch('GET', `${sitePath(t, rg, app, slot)}?api-version=${WEB_API}`);
  const p = site.properties ?? {};
  return {
    id: site.id,
    state: p.state ?? null,
    kind: site.kind ?? null,
    lastModified: p.lastModifiedTimeUtc ?? null,
    serverFarmId: p.serverFarmId ?? null,
    scmHost: (p.hostNameSslStates ?? []).find((h) => h.hostType === 'Repository')?.name ?? null,
  };
}

/** Plan App Service (le serveur) : taille et nombre d'instances. */
export async function getPlan(planId) {
  const plan = await armFetch('GET', `${planId}?api-version=${WEB_API}`);
  return {
    id: plan.id,
    name: plan.name,
    resourceGroup: plan.id.split('/')[4],
    sku: plan.sku?.name ?? null,
    capacity: plan.sku?.capacity ?? plan.properties?.currentNumberOfWorkers ?? 1,
  };
}

/** Les apps hebergees sur un plan (hors slots). */
export async function listPlanSites(planId) {
  const data = await armFetch('GET', `${planId}/sites?api-version=${WEB_API}`);
  return (data?.value ?? []).map((s) => ({ id: s.id, name: s.name }));
}

/** Azure Monitor : series de metriques d'une ressource (lecture seule). */
export async function getMetrics(resourceId, { names, timespan, interval = 'PT1M', aggregation = 'Average', filter } = {}) {
  const query = new URLSearchParams({
    'api-version': '2018-01-01',
    metricnames: names.join(','),
    timespan,
    interval,
    aggregation,
  });
  if (filter) query.set('$filter', filter);
  const data = await armFetch('GET', `${resourceId}/providers/microsoft.insights/metrics?${query}`);
  return data?.value ?? [];
}

export async function restartSite(rg, app, slot) {
  const t = await armToken();
  // synchronous=false : Azure repond des que l'ordre est pris, sans attendre la fin du
  // redemarrage (sinon la connexion reste ouverte des minutes et finit coupee).
  await armFetch('POST', `${sitePath(t, rg, app, slot)}/restart?softRestart=false&synchronous=false&api-version=${WEB_API}`);
}

/** Journal d'activite Azure de la ressource (restarts, swaps, deploiements, arrets...). */
export async function activityLog(resourceId, hours = 24) {
  const t = await armToken();
  const since = new Date(Date.now() - hours * 3600_000).toISOString();
  const filter = `eventTimestamp ge '${since}' and resourceUri eq '${resourceId}'`;
  const data = await armFetch(
    'GET',
    `/subscriptions/${t.subscription}/providers/Microsoft.Insights/eventtypes/management/values?api-version=2015-04-01&$filter=${encodeURIComponent(filter)}`,
  );
  return (data?.value ?? [])
    // Les audits Azure Policy noient les evenements utiles (restart, swap, arret...).
    .filter((e) => !/policy/i.test(`${e.operationName?.value ?? ''} ${e.operationName?.localizedValue ?? ''}`))
    .map((e) => ({
    at: e.eventTimestamp,
    operation: e.operationName?.localizedValue ?? e.operationName?.value ?? '',
    status: e.status?.localizedValue ?? e.status?.value ?? '',
    caller: e.caller ?? null,
  }));
}

/** GET sur Kudu (SCM), authentifie avec le meme jeton. Lecture seule. */
async function kudu(scmHost, path, { range } = {}) {
  const t = await armToken();
  const url = path.startsWith('https://') ? path : `https://${scmHost}${path}`;
  if (new URL(url).hostname !== scmHost) throw new Error('Kudu : hôte inattendu.');
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${t.value}`, ...(range ? { Range: `bytes=-${range}` } : {}) },
  });
  if (!res.ok && res.status !== 206) throw new Error(`Kudu ${res.status} sur ${path}`);
  return res;
}

const TAIL_BYTES = 256 * 1024;

function logKind(name) {
  if (/_default_docker\.log$/.test(name)) return 'app';
  if (/_scm_docker\.log$/.test(name)) return 'scm';
  if (/_docker\.log$/.test(name)) return 'platform';
  return 'app';
}

async function listVfs(scmHost, dir, filter) {
  try {
    const vfs = await (await kudu(scmHost, `/api/vfs/${dir}`)).json();
    return vfs
      .filter((f) => f.mime !== 'inode/directory' && filter(f.name))
      .map((f) => ({ lastUpdated: f.mtime, size: f.size, href: f.href, path: f.path }));
  } catch {
    return [];
  }
}

/** Les fichiers de log du conteneur (Linux) ou de l'application (Windows) : le plus recent de chaque sorte. */
export async function siteLogs(scmHost, { lines = 300 } = {}) {
  let list = [];
  try {
    list = await (await kudu(scmHost, '/api/logs/docker')).json();
  } catch {
    list = [];
  }
  // Sur un slot, /api/logs/docker revient souvent vide alors que les fichiers sont la.
  if (!list.length) list = await listVfs(scmHost, 'LogFiles/', (n) => /_docker\.log$/.test(n));
  if (!list.length) list = await listVfs(scmHost, 'LogFiles/Application/', () => true);
  const latest = new Map();
  for (const f of list.sort((a, b) => String(b.lastUpdated).localeCompare(String(a.lastUpdated)))) {
    const kind = logKind(String(f.href));
    if (!latest.has(kind)) latest.set(kind, f);
  }
  const recent = [...latest.values()];
  return Promise.all(
    recent.map(async (f) => {
      try {
        const res = await kudu(scmHost, f.href, { range: TAIL_BYTES });
        const text = await res.text();
        const all = text.split(/\r?\n/);
        // Avec un Range, la premiere ligne est souvent coupee.
        const body = (res.status === 206 ? all.slice(1) : all).filter((l, i, arr) => l || i < arr.length - 1);
        return {
          name: String(f.path ?? f.href).split('/').pop(),
          kind: logKind(String(f.href)),
          lastUpdated: f.lastUpdated,
          size: f.size,
          lines: body.slice(-lines),
          error: null,
        };
      } catch (error) {
        return { name: String(f.href).split('/').pop(), kind: logKind(String(f.href)), lastUpdated: f.lastUpdated, size: f.size, lines: [], error: error.message };
      }
    }),
  );
}
