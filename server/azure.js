import { config } from './config.js';

/**
 * GARDE-FOU : cette app ne valide JAMAIS une approbation.
 * Le stage Pre-prod n'en a pas ; c'est le prod-swap qui en declenche une,
 * et il ne doit surtout pas partir. On lit les approbations en attente
 * (pour les AFFICHER en avertissement) mais aucun PATCH/POST n'est fait
 * sur /release/approvals. Si tu modifies ce fichier, garde cette regle.
 */
export const GUARD_NO_APPROVALS = true;

/**
 * GARDE-FOU LIBRAIRIES : une ecriture sur un variable group n'est acceptee que
 * si le groupe porte le prefixe config.library.groupPrefix (VAR-Sites-Front-),
 * et jamais avec une variable secrete (Azure ne renvoie pas leur valeur : un PUT
 * la remplacerait par du vide). Une definition de release ne peut etre ecrite
 * que par updateReleaseDefinition, et une release creee a TOUS ses stages en
 * manuel : rien ne se deploie tout seul, et surtout pas le swap de production.
 */
export const GUARD_LIBRARY = true;

const VSRM_HOST = 'https://vsrm.dev.azure.com';
const DEV_HOST = 'https://dev.azure.com';

/** Azure DevOps ne repond pas de la meme facon selon les versions d'API
 *  disponibles sur l'organisation : on essaie de la plus recente a la plus sure. */
const API_VERSIONS = {
  read: ['7.1', '7.1-preview.8', '6.0'],
  updateEnvironment: ['7.1-preview.7', '6.0-preview.6', '5.1-preview.6'],
  definitions: ['7.1', '7.1-preview.4', '6.0'],
  approvals: ['7.1', '7.1-preview.3', '6.0'],
  variableGroups: ['7.1', '7.1-preview.2', '6.0-preview.2'],
  createRelease: ['7.1', '7.1-preview.8', '6.0'],
};

function authHeader() {
  const token = Buffer.from(`:${config.azure.pat}`).toString('base64');
  return `Basic ${token}`;
}

function baseUrl(host, { orgLevel = false } = {}) {
  const org = encodeURIComponent(config.azure.org);
  if (orgLevel) return `${host}/${org}/_apis`;
  const project = encodeURIComponent(config.azure.project);
  return `${host}/${org}/${project}/_apis`;
}

function assertLibraryGuard(pathname, method, body, opts) {
  if (!GUARD_LIBRARY || method === 'GET') return;
  if (/\/distributedtask\/variablegroups/i.test(pathname)) {
    const prefix = config.library?.groupPrefix;
    const name = opts.guardGroupName;
    if (!prefix || typeof name !== 'string' || !name.startsWith(prefix)) {
      throw new Error(`GUARD_LIBRARY : ${method} bloque sur le groupe "${name ?? '?'}" (hors ${prefix}*).`);
    }
    if (body && body.name !== name) {
      throw new Error(`GUARD_LIBRARY : le nom envoye (${body.name}) ne correspond pas au groupe vise (${name}).`);
    }
    if (body && Object.values(body.variables ?? {}).some((v) => v?.isSecret)) {
      throw new Error(`GUARD_LIBRARY : ${name} contient une variable secrete, ecriture bloquee.`);
    }
  }
  if (/\/release\/definitions/i.test(pathname) && !opts.allowDefinitionWrite) {
    throw new Error(`GUARD_LIBRARY : ${method} sur une definition de release hors updateReleaseDefinition, bloque.`);
  }
}

class AzureError extends Error {
  constructor(message, { status, url, body } = {}) {
    super(message);
    this.name = 'AzureError';
    this.status = status;
    this.url = url;
    this.body = body;
  }
}

async function request(host, pathname, options = {}) {
  const { method = 'GET', query = {}, body, versions, orgLevel = false } = options;
  assertLibraryGuard(pathname, method, body, options);
  // Verrou d'execution, pas seulement une convention : meme si quelqu'un ajoute
  // un jour un appel d'approbation, il ne partira pas. Les scopes PAT d'Azure
  // DevOps ne permettent PAS de separer "deployer un stage" de "approuver"
  // (les deux sont sous vso.release_execute) : ce garde-fou est donc la seule
  // protection technique disponible.
  if (GUARD_NO_APPROVALS && /\/release\/approvals/i.test(pathname) && method !== 'GET') {
    throw new Error(
      `GUARD_NO_APPROVALS : tentative de ${method} sur ${pathname} bloquee. ` +
        'Cette application ne valide jamais une approbation (prod-swap).',
    );
  }

  let lastError;
  for (const apiVersion of versions) {
    const url = new URL(`${baseUrl(host, { orgLevel })}${pathname}`);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    url.searchParams.set('api-version', apiVersion);

    const res = await fetch(url, {
      method,
      headers: {
        Authorization: authHeader(),
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    const text = await res.text();

    if (res.ok) {
      return text ? JSON.parse(text) : null;
    }

    // Azure renvoie du HTML (page de login) quand le PAT est invalide ou expire.
    if (res.status === 203 || text.trimStart().startsWith('<')) {
      throw new AzureError(
        'Azure DevOps a renvoye une page de connexion : le PAT est invalide, expire, ou n\'a pas les scopes necessaires (Release, Variable Groups).',
        { status: res.status, url: url.toString() },
      );
    }

    const isVersionProblem =
      (res.status === 400 || res.status === 404) && /api-version|version/i.test(text);
    lastError = new AzureError(
      `Azure DevOps ${res.status} sur ${method} ${pathname} : ${text.slice(0, 400)}`,
      { status: res.status, url: url.toString(), body: text },
    );
    if (!isVersionProblem) throw lastError;
    // sinon : on retente avec l'api-version suivante
  }
  throw lastError;
}

/* ------------------------------------------------------------------ */
/* Helpers metier                                                      */
/* ------------------------------------------------------------------ */

export function normalizeStageName(name = '') {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

const PREPROD_ALIASES = ['preprod', 'preproduction', 'pprd', 'preprd'];
const PROD_ALIASES = ['prod', 'production', 'productionswap', 'prodswap', 'prd', 'swap'];

/**
 * Retrouve un stage par son nom, tolerant aux variations
 * ("Pre-prod", "PreProd", "Pré-production", "Production Swap"...).
 *
 * PIEGE : "preproduction".includes("prod") est VRAI. Une recherche par
 * inclusion naive fait donc pointer la prod sur la pre-production, et comme
 * la pre-prod arrive avant dans la liste des stages, c'est elle qui gagne.
 * D'ou l'exclusion explicite ci-dessous.
 */
export function findStage(environments = [], wantedName) {
  const wanted = normalizeStageName(wantedName);
  if (!wanted) return null;

  // 1. Nom exact (le cas nominal quand config/brands.json est bien rempli)
  const exact = environments.find((env) => normalizeStageName(env.name) === wanted);
  if (exact) return exact;

  // 2. Alias connus
  const isPreprod = PREPROD_ALIASES.includes(wanted);
  const isProd = !isPreprod && PROD_ALIASES.includes(wanted);
  const aliases = isPreprod ? PREPROD_ALIASES : isProd ? PROD_ALIASES : [wanted];
  const byAlias = environments.find((env) => aliases.includes(normalizeStageName(env.name)));
  if (byAlias) return byAlias;

  // 3. Inclusion, en refusant le faux positif pre-production / production
  return (
    environments.find((env) => {
      const name = normalizeStageName(env.name);
      if (!name.includes(wanted)) return false;
      if (isProd && name.startsWith('pre')) return false;
      if (isPreprod && !name.startsWith('pre')) return false;
      return true;
    }) ?? null
  );
}

/** Numero de build/artefact d'une release (artefact primaire en priorite). */
export function releaseVersion(release) {
  const artifacts = release?.artifacts ?? [];
  const primary = artifacts.find((a) => a.isPrimary) ?? artifacts[0];
  const version = primary?.definitionReference?.version;
  return version?.name ?? version?.id ?? null;
}

/**
 * Lien vers Azure DevOps. Quand on connait le stage, on pointe directement
 * sur SES logs (_a=release-environment-logs) et pas sur la vue d'ensemble
 * du pipeline : c'est un clic de moins pour arriver a ce qu'on veut lire.
 *
 * Azure fournit `_links.web.href` deja parametre en `_a=release-pipeline-progress`.
 * On repart de cette URL (elle porte le bon host et le bon projet) mais on
 * REMPLACE les parametres au lieu d'en concatener : sinon on obtient une URL
 * avec deux `_a`, et c'est le premier qui gagne.
 */
export function releaseWebUrl(release, environmentId) {
  const org = encodeURIComponent(config.azure.org);
  const project = encodeURIComponent(config.azure.project);
  const fallback = `${DEV_HOST}/${org}/${project}/_releaseProgress`;

  let url;
  try {
    url = new URL(release?._links?.web?.href ?? fallback);
  } catch {
    url = new URL(fallback);
  }

  if (release?.id != null) url.searchParams.set('releaseId', String(release.id));
  if (environmentId) {
    url.searchParams.set('_a', 'release-environment-logs');
    url.searchParams.set('environmentId', String(environmentId));
  } else {
    url.searchParams.set('_a', 'release-pipeline-progress');
  }
  return url.toString();
}

/* ------------------------------------------------------------------ */
/* API publique                                                        */
/* ------------------------------------------------------------------ */

export async function listReleaseDefinitions() {
  const data = await request(VSRM_HOST, '/release/definitions', {
    query: { $expand: 'environments' },
    versions: API_VERSIONS.definitions,
  });
  return data?.value ?? [];
}

export async function getReleaseDefinition(definitionId) {
  return request(VSRM_HOST, `/release/definitions/${definitionId}`, {
    versions: API_VERSIONS.definitions,
  });
}

/** Les N dernieres releases d'une definition, avec stages et artefacts. */
export async function listReleases(definitionId, { top = 60 } = {}) {
  const data = await request(VSRM_HOST, '/release/releases', {
    query: {
      definitionId,
      $expand: 'environments,artifacts',
      $top: top,
      queryOrder: 'descending',
    },
    versions: API_VERSIONS.read,
  });
  return data?.value ?? [];
}

export async function getRelease(releaseId) {
  return request(VSRM_HOST, `/release/releases/${releaseId}`, {
    query: { $expand: 'environments,artifacts' },
    versions: API_VERSIONS.read,
  });
}

/** Declenche le deploiement d'un stage. C'est le seul appel ecrivain de l'app. */
export async function deployStage(releaseId, environmentId, comment) {
  return request(VSRM_HOST, `/release/releases/${releaseId}/environments/${environmentId}`, {
    method: 'PATCH',
    body: { status: 'inProgress', comment: comment ?? 'Declenche depuis Cockpit' },
    versions: API_VERSIONS.updateEnvironment,
  });
}

/** LECTURE SEULE : sert uniquement a afficher "approbation prod en attente,
 *  ne pas valider". Aucune fonction d'approbation n'existe dans ce fichier. */
export async function listPendingApprovals(releaseIds = []) {
  if (!releaseIds.length) return [];
  const data = await request(VSRM_HOST, '/release/approvals', {
    query: {
      statusFilter: 'pending',
      releaseIdsFilter: releaseIds.join(','),
      includeMyGroupApprovals: true,
    },
    versions: API_VERSIONS.approvals,
  });
  return data?.value ?? [];
}

/* ------------------------------------------------------------------ */
/* Librairies (variable groups)                                        */
/* ------------------------------------------------------------------ */

/** Tous les groupes geres (VAR-Sites-Front-*), avec leurs variables. */
export async function listVariableGroups() {
  const data = await request(DEV_HOST, '/distributedtask/variablegroups', {
    query: { groupName: `${config.library.groupPrefix}*` },
    versions: API_VERSIONS.variableGroups,
  });
  return data?.value ?? [];
}

/** null si le groupe n'existe pas (Azure repond 200 vide ou 404). */
export async function getVariableGroup(groupId) {
  try {
    return await request(DEV_HOST, `/distributedtask/variablegroups/${groupId}`, {
      versions: API_VERSIONS.variableGroups,
    });
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

export async function addVariableGroup(body) {
  return request(DEV_HOST, '/distributedtask/variablegroups', {
    method: 'POST',
    body,
    orgLevel: true,
    guardGroupName: body?.name,
    versions: API_VERSIONS.variableGroups,
  });
}

/** PUT = remplacement du groupe ENTIER : le body doit partir du groupe relu. */
export async function updateVariableGroup(groupId, body) {
  return request(DEV_HOST, `/distributedtask/variablegroups/${groupId}`, {
    method: 'PUT',
    body,
    orgLevel: true,
    guardGroupName: body?.name,
    versions: API_VERSIONS.variableGroups,
  });
}

export async function deleteVariableGroup(groupId, groupName, projectIds) {
  return request(DEV_HOST, `/distributedtask/variablegroups/${groupId}`, {
    method: 'DELETE',
    query: { projectIds: projectIds.join(',') },
    orgLevel: true,
    guardGroupName: groupName,
    versions: API_VERSIONS.variableGroups,
  });
}

/** Seule facon d'ecrire une definition : l'appelant verifie ensuite, en la
 *  relisant, que seuls les liens de groupes ont change. */
export async function updateReleaseDefinition(definition) {
  return request(VSRM_HOST, '/release/definitions', {
    method: 'PUT',
    body: definition,
    allowDefinitionWrite: true,
    versions: API_VERSIONS.definitions,
  });
}

/** Cree une release avec TOUS les stages en manuel : rien ne part tout seul. */
export async function createRelease(body, allStageNames) {
  const manual = new Set(body?.manualEnvironments ?? []);
  if (!allStageNames?.length || allStageNames.some((name) => !manual.has(name))) {
    throw new Error('GUARD_LIBRARY : une release doit etre creee avec tous ses stages en manuel.');
  }
  return request(VSRM_HOST, '/release/releases', {
    method: 'POST',
    body,
    versions: API_VERSIONS.createRelease,
  });
}

export { AzureError };
