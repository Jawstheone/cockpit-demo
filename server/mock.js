/**
 * Faux Azure DevOps : meme surface d'API que server/azure.js.
 * Active avec MOCK=1. Permet de valider tout le parcours (choix de version,
 * livraison des 7 brands, suivi live, health check, liens) sans PAT et
 * sans toucher a quoi que ce soit de reel.
 */
import { config } from './config.js';
import { normalizeStageName } from './azure.js';
import { sessionState } from './session.js';

export const GUARD_NO_APPROVALS = true;
export const GUARD_LIBRARY = true;

/** Deux releases portent volontairement le meme numero de build (index 0 et 1) :
 *  c'est le cas reel d'un re-run de pipeline sur le meme artefact, et ca sert
 *  de test de non-regression — la plus recente doit etre celle qui est ciblee. */
const VERSIONS = ['1.0.4171.0', '1.0.4171.0', '1.0.4168.0', '1.0.4165.0', '1.0.4160.0', '1.0.4152.0'];
/**
 * Scenarios de test, via MOCK_SCENARIO :
 *   normal   (defaut) : des versions livrables au-dessus de la prod
 *   uptodate          : la prod est deja la derniere -> "rien a livrer"
 *   noprod            : aucune release deployee en prod -> stage mal nomme ?
 *   delivered         : la pre-prod porte deja la derniere version -> "deja livre"
 *                       (l'etat qu'on retrouve en rouvrant la page le lendemain)
 */
const SCENARIO = process.env.MOCK_SCENARIO ?? 'normal';
/** Index de la version actuellement en prod dans VERSIONS. */
const PROD_INDEX = SCENARIO === 'uptodate' ? 0 : SCENARIO === 'noprod' ? -1 : 3;
/** A partir de quel index la pre-prod est deja deployee. */
const PREPROD_FROM = SCENARIO === 'delivered' ? 0 : PROD_INDEX;

const PREPROD = config.stages.preprod;
const PROD = config.stages.prod;

/** Stages des CD simulees : ceux des librairies (Production = pre-prod), puis le swap. */
const LIB_ENVS = config.library.environments;
const STAGE_NAMES = [
  ...LIB_ENVS.map((e) => e.stage).filter((name) => normalizeStageName(name) !== normalizeStageName(PREPROD)),
  PREPROD,
  PROD,
];

/** Etat du faux Azure : par session en demo (server/session.js), chaque visiteur a ses releases et ses librairies. */
const S = sessionState(() => ({
  store: new Map(), // releaseId -> release
  nextId: 1000,
  releasesByDefinition: new Map(),
  groups: new Map(),
  definitions: new Map(),
  groupSeq: 500,
}));

function buildRelease(definitionId, version, index) {
  const id = S().nextId++;
  const createdOn = new Date(Date.now() - index * 36e5 * 6).toISOString();
  const release = {
    id,
    name: `CD-${definitionId}.${2570 + (VERSIONS.length - index)}`,
    createdOn,
    artifacts: [
      {
        isPrimary: true,
        alias: 'ci-artifact',
        definitionReference: { version: { id: String(id), name: version } },
      },
    ],
    environments: STAGE_NAMES.map((name, i) => ({
      id: id * 10 + i + 1,
      name,
      status:
        index < 0
          ? 'notStarted'
          : name === PREPROD
            ? index >= PREPROD_FROM ? 'succeeded' : 'notStarted'
            : name === PROD
              ? index === PROD_INDEX ? 'succeeded' : 'notStarted'
              : 'succeeded',
    })),
    releaseDefinition: { id: definitionId, name: `CD ${definitionId}` },
    _links: { web: { href: `https://dev.azure.com/mock/_releaseProgress?releaseId=${id}` } },
    _mock: { definitionId, version, index },
  };
  S().store.set(id, release);
  return release;
}

function releasesFor(definitionId) {
  if (!S().releasesByDefinition.has(definitionId)) {
    S().releasesByDefinition.set(
      definitionId,
      VERSIONS.map((version, index) => buildRelease(definitionId, version, index)),
    );
  }
  return S().releasesByDefinition.get(definitionId);
}

export { normalizeStageName, findStage, releaseVersion, releaseWebUrl, AzureError } from './azure.js';

export async function listReleaseDefinitions() {
  ensureLibrary();
  return [...S().definitions.values()].map(clone);
}

export async function getReleaseDefinition(definitionId) {
  await delay(80);
  ensureLibrary();
  const definition = S().definitions.get(Number(definitionId));
  return definition ? clone(definition) : null;
}

export async function updateReleaseDefinition(definition) {
  await delay(150);
  ensureLibrary();
  const current = S().definitions.get(definition.id);
  if (!current) throw new Error(`Definition ${definition.id} introuvable (mock)`);
  if (definition.revision !== current.revision) throw new Error('Revision obsolete (mock)');
  const saved = { ...clone(definition), revision: current.revision + 1, modifiedOn: now() };
  S().definitions.set(definition.id, saved);
  return clone(saved);
}

export async function createRelease(body, allStageNames) {
  const manual = new Set(body?.manualEnvironments ?? []);
  if (!allStageNames?.length || allStageNames.some((name) => !manual.has(name))) {
    throw new Error('GUARD_LIBRARY : une release doit etre creee avec tous ses stages en manuel.');
  }
  await delay(200);
  const version = body.artifacts?.[0]?.instanceReference?.name ?? 'inconnue';
  const release = buildRelease(body.definitionId, version, -1);
  release.createdOn = now();
  releasesFor(body.definitionId).unshift(release);
  return clone(release);
}

/* --------------------------- Librairies simulees --------------------------- */
/* Dev, Recette et Staging sont deja decoupes (Global + 1 groupe par brand),
   les anciens groupes existent encore sans etre lies. Production n'est pas
   decoupee : c'est le cas a traiter par le split. */


function now() {
  return new Date().toISOString();
}

function makeGroup(name, description, variables) {
  const id = S().groupSeq++;
  const group = {
    id,
    name,
    description,
    type: 'Vsts',
    variables: Object.fromEntries(
      Object.entries(variables).map(([key, value]) => [key, { value, isSecret: false }]),
    ),
    createdOn: '2026-10-01T09:00:00.000Z',
    modifiedOn: '2026-10-01T09:00:00.000Z',
    modifiedBy: { displayName: 'Mock' },
    variableGroupProjectReferences: [
      { name, description, projectReference: { id: 'mock-project-id', name: config.azure.project || 'Mock' } },
    ],
  };
  S().groups.set(id, group);
  return group;
}

function globalValues(env) {
  const lower = env.toLowerCase();
  return {
    'clientServerAppConfig.apiBaseUrl': `https://api-${lower}.example.com`,
    'clientServerAppConfig.featureToggles.enableNewSearch': env === 'Production' ? 'false' : 'true',
    'clientServerAppConfig.featureToggles.enableLoyalty': 'true',
    'clientServerAppConfig.cacheTtlSeconds': env === 'Dev' ? '0' : '300',
    'clientServerAppConfig.supportedLocales': '["fr","en","de"]',
    'urgentMessage.enabled': 'false',
    'urgentMessage.startDate': '2026-11-20T08:00:00Z',
  };
}

function brandValues(env, brand, index) {
  const p = brand.library.prefix;
  return {
    [`${p}:clientServerAppConfig.featureToggles.enableStayConfigurator`]:
      env === 'Production' && index % 2 ? 'false' : 'true',
    [`${p}:clientServerAppConfig.siteUrl`]: `https://${env.toLowerCase()}.${p}.example.com`,
    [`${p}:clientServerAppConfig.analytics.gtmId`]: `GTM-${p.slice(0, 4).toUpperCase()}${index}`,
    // Un doublon volontaire : cle commune ET specifique, pour voir la priorite.
    ...(index === 1 ? { [`${p}:clientServerAppConfig.featureToggles.enableLoyalty`]: 'false' } : {}),
  };
}

function ensureLibrary() {
  if (S().definitions.size) return;
  const prefix = config.library.groupPrefix;
  const links = new Map(); // `${brandKey}|${stage}` -> ids

  for (const env of LIB_ENVS) {
    const all = { ...globalValues(env.key) };
    config.brands.forEach((brand, i) => Object.assign(all, brandValues(env.key, brand, i)));
    const legacy = makeGroup(`${prefix}${env.key}`, `Front Brand Sites - ${env.key}`, all);
    const split = env.key !== 'Production';
    const global = split
      ? makeGroup(`${prefix}${env.key}-Global`, `Front Brand Sites - ${env.key} - shared by all brands`, globalValues(env.key))
      : null;
    config.brands.forEach((brand, i) => {
      const own = split
        ? makeGroup(`${prefix}${env.key}-${brand.library.label}`, `Front Brand Sites - ${env.key} - ${brand.library.label} only`, brandValues(env.key, brand, i))
        : null;
      links.set(`${brand.key}|${normalizeStageName(env.stage)}`, split ? [global.id, own.id] : [legacy.id]);
    });
  }

  for (const brand of config.brands) {
    S().definitions.set(brand.definitionId, {
      id: brand.definitionId,
      name: brand.pipeline ?? `SitesFront-${brand.key.toUpperCase()}-WebApp-CD`,
      revision: 42,
      modifiedOn: '2026-10-01T09:00:00.000Z',
      variableGroups: [],
      environments: STAGE_NAMES.map((name, i) => ({
        id: brand.definitionId * 100 + i + 1,
        name,
        rank: i + 1,
        variableGroups: links.get(`${brand.key}|${normalizeStageName(name)}`) ?? [],
        deployPhases: [
          {
            name: 'Agent job',
            workflowTasks:
              name === PROD
                ? [{ name: 'Swap slots', enabled: true, inputs: {} }]
                : [
                    { name: 'JSON variable substitution', enabled: true, inputs: { variablesPrefix: '' } },
                    { name: 'JSON variable substitution', enabled: true, inputs: { variablesPrefix: brand.library.prefix } },
                    { name: 'Azure App Service deploy', enabled: true, inputs: {} },
                  ],
          },
        ],
      })),
    });
  }
}

export async function listVariableGroups() {
  await delay(120);
  ensureLibrary();
  return [...S().groups.values()].filter((g) => g.name.startsWith(config.library.groupPrefix)).map(clone);
}

export async function getVariableGroup(groupId) {
  await delay(40);
  ensureLibrary();
  const group = S().groups.get(Number(groupId));
  return group ? clone(group) : null;
}

function assertMockGuard(name, body) {
  if (!name?.startsWith(config.library.groupPrefix)) throw new Error(`GUARD_LIBRARY : ${name} hors prefixe (mock)`);
  if (body && body.name !== name) throw new Error('GUARD_LIBRARY : nom incoherent (mock)');
  if (body && Object.values(body.variables ?? {}).some((v) => v?.isSecret)) throw new Error('GUARD_LIBRARY : secret (mock)');
}

export async function addVariableGroup(body) {
  await delay(150);
  ensureLibrary();
  assertMockGuard(body?.name, body);
  if ([...S().groups.values()].some((g) => g.name === body.name)) throw new Error(`Le groupe ${body.name} existe deja (mock)`);
  const values = Object.fromEntries(Object.entries(body.variables).map(([k, v]) => [k, v.value]));
  const group = makeGroup(body.name, body.description, values);
  group.modifiedOn = now();
  return clone(group);
}

export async function updateVariableGroup(groupId, body) {
  await delay(150);
  ensureLibrary();
  const current = S().groups.get(Number(groupId));
  if (!current) throw new Error(`Groupe ${groupId} introuvable (mock)`);
  assertMockGuard(body?.name, body);
  const saved = { ...current, ...clone(body), id: current.id, modifiedOn: now(), modifiedBy: { displayName: 'Mock' } };
  S().groups.set(current.id, saved);
  return clone(saved);
}

export async function deleteVariableGroup(groupId, groupName) {
  await delay(150);
  ensureLibrary();
  assertMockGuard(groupName);
  S().groups.delete(Number(groupId));
  return null;
}

export async function listReleases(definitionId) {
  await delay(120);
  const releases = releasesFor(definitionId).map(clone);
  // MOCK_ORDER=asc renvoie les releases de la plus ancienne a la plus recente.
  // Sert a prouver que le choix de la release ne depend PAS de l'ordre dans
  // lequel Azure DevOps les renvoie (cf. le tri dans server/versions.js).
  return process.env.MOCK_ORDER === 'asc' ? releases.reverse() : releases;
}

export async function getRelease(releaseId) {
  await delay(60);
  const release = S().store.get(releaseId);
  if (!release) throw new Error(`Release ${releaseId} introuvable (mock)`);
  const running = release._mock.deployStartedAt;
  if (running) {
    const env = release.environments.find((e) => e.name === PREPROD);
    const elapsed = Date.now() - running;
    // ~15s de deploiement simule, un brand sur sept part en echec pour
    // qu'on voie a quoi ressemble le cas rouge.
    const willFail = release._mock.definitionId % 7 === 3;
    if (elapsed > 15_000) env.status = willFail ? 'rejected' : 'succeeded';
    else env.status = 'inProgress';
  }
  return clone(release);
}

export async function deployStage(releaseId, environmentId) {
  await delay(200);
  const release = S().store.get(releaseId);
  if (!release) throw new Error(`Release ${releaseId} introuvable (mock)`);
  release._mock.deployStartedAt = Date.now();
  const env = release.environments.find((e) => e.id === environmentId);
  if (env) env.status = 'queued';
  return { id: environmentId, status: 'queued' };
}

export async function listPendingApprovals(releaseIds = []) {
  // Simule l'approbation prod-swap qui se declenche apres la pre-prod.
  return releaseIds
    .map((id) => S().store.get(id))
    .filter((r) => r?._mock?.deployStartedAt && Date.now() - r._mock.deployStartedAt > 15_000)
    .map((r) => ({
      id: r.id * 3,
      release: { id: r.id, name: r.name },
      releaseEnvironment: { id: r.id * 10 + 5, name: PROD },
      approvalType: 'preDeploy',
      status: 'pending',
    }));
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
