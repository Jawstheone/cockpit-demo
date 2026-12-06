import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDemoEnv, scrubEnv, lockOutbound } from './demo.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Mini parseur .env (aucune dependance).
 * Ne remplace jamais une variable deja presente dans process.env.
 */
function loadDotEnv() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadDotEnv();

/** Mode demo (server/demo.js) : verrouille avant que les autres modules ne lisent l'environnement
 *  ou n'appellent le reseau. DEMO=1 implique MOCK=1 et rien ne peut le desactiver. */
export const DEMO = isDemoEnv();
if (DEMO) {
  const removed = scrubEnv();
  lockOutbound();
  if (removed.length) console.warn(`  [demo] variables ignorees : ${removed.join(', ')}`);
}

const DEFAULTS = {
  stages: { preprod: 'Pre-prod', prod: 'Prod' },
  healthCheck: {
    enabled: true,
    timeoutMs: 300_000,
    intervalMs: 5_000,
    requestTimeoutMs: 10_000,
    expectStatus: [200],
    path: '/',
  },
  privateBrowser: { browser: 'auto', mode: 'incognito', executablePath: null },
  deploy: { maxParallel: 7, pollIntervalMs: 5_000, deployTimeoutMs: 2_700_000 },
  /** Librairies (variable groups) : un environnement = un stage des CD.
   *  Production se lit sur le stage de pre-production (le swap n'a pas de config). */
  library: {
    groupPrefix: 'VAR-Sites-Front-',
    environments: [
      { key: 'Dev', stage: 'Development' },
      { key: 'Recette', stage: 'Recette' },
      { key: 'Staging', stage: 'Staging' },
      { key: 'Production', stage: 'Pr\u00e9-Production' },
    ],
  },
  /** Onglet Health Check : les Web Apps de chaque environnement.
   *  {slug}, {url} et {prodUrl} sont remplaces par brand. Les noms d'apps sont
   *  par brand (BRAND_APPS ci-dessous, ou "apps" dans config/brands.json). */
  health: {
    subscription: null,
    requestTimeoutMs: 30_000,
    restartGraceMs: 20_000,
    restartIntervalMs: 10_000,
    restartTimeoutMs: 180_000,
    /** Un site redirige vers ce domaine est affiche "Migre" (la marque a quitte son site
     *  propre pour une page du site groupe www.example.com). Regex sur l'hote. */
    migratedHostPattern: '^www\\.example\\.com$',
    environments: [
      { key: 'dev', label: 'Dev', resourceGroup: 'rg-demo-dev', url: 'https://dev.{slug}.example.com/fr-fr/', allowRestart: true },
      { key: 'rec', label: 'Recette', resourceGroup: 'rg-demo-rec', url: 'https://recette.{slug}.example.com/fr-fr/', allowRestart: true },
      { key: 'sta', label: 'Staging', note: 'via CDN', resourceGroup: 'rg-demo-sta', url: 'https://staging.{slug}.example.com/fr-fr/', allowRestart: true },
      { key: 'sta-origin', label: 'Staging origin', note: 'sans CDN', apps: 'sta', resourceGroup: 'rg-demo-sta', url: 'https://staging-origin.{slug}.example.com/fr-fr/', allowRestart: true },
      { key: 'preprod', label: 'Pré-prod', note: 'slot', resourceGroup: 'rg-demo-prd', url: '{url}/fr-fr/', allowRestart: true },
      { key: 'prod', label: 'Production', resourceGroup: 'rg-demo-prd', url: '{prodUrl}/fr-fr/', allowRestart: false },
    ],
  },
  /** Onglet Snyk : org "front" (region EU). Les sous-projets des repos suivis sont inclus ;
   *  categories : runtime (defaut, code des sites), tooling (outillage), excluded (masque par defaut,
   *  jamais d'alerte). Cle = nom Snyk complet "repo:fichier", ou nom du repo. */
  snyk: {
    appUrl: 'https://app.eu.snyk.io',
    orgSlug: 'front',
    // Toutes les orgs du groupe Snyk (poles Front, Api, Devops) et tous leurs repos, sauf :
    excludeRepos: [
      // Tests de bout en bout des sites : pas embarques dans les sites.
      'Brand Sites/Web.Testing',
    ],
    categories: {
      // Environnement Docker local (docker-compose), pas deploye.
      'Brand Sites/Web.Cms:docker/web/Dockerfile': 'excluded',
      'Brand Sites/Web.Cms:docker/nginx/Dockerfile': 'excluded',
      // Fichier supprime du repo : projet Snyk orphelin.
      'Brand Sites/Web.Cms:web/modules/custom/legacy/composer.lock': 'excluded',
      // Scripts de dev et tache de release Azure DevOps : pas embarques dans les sites.
      'Brand Sites/Web.Cms:package.json': 'tooling',
      'Brand Sites/Web.App:release/jsonVariableSubstitutionTask/package.json': 'tooling',
    },
    intervalMinutes: 120,
    startupDelayMs: 10_000,
    dbPath: 'data/snyk.db',
    retentionDays: 400,
    manualCooldownMs: 60_000,
  },
  // Onglet TNR : dernier run des pipelines Playwright (projet AZDO_PROJECT), lecture seule.
  // PAT : scopes Build (Read) et Test Management (Read) en plus de ceux des releases.
  tnr: {
    pipelines: [
      { name: 'Playwright-TNR-STAGING', label: 'STAGING' },
      { name: 'Playwright-TNR-RECETTE', label: 'RECETTE' },
      { name: 'Playwright-TNR-PROD', label: 'PROD' },
    ],
    historySize: 10,
    failingDays: 14,
    cacheMs: 120_000,
    // Taches dont les messages sont toujours montres dans le detail d'un run.
    highlightSteps: '^Verdict',
    // Delai apres un creneau planifie avant de signaler le run comme manquant.
    missedGraceMinutes: 45,
    // Artefacts qui contiennent les captures d'ecran des tests en echec (un par job).
    screenshotArtifacts: '^Defect_Screenshots',
  },
  brands: [],
};

/** Web App de chaque brand par environnement (brands "brand-1" a "brand-7" de la config d'exemple).
 *  Pre-prod = slot de l'app de production. Surchargeable avec "health": { "slug", "apps" }
 *  sur une brand de config/brands.json. */
const BRAND_APPS = Object.fromEntries(
  [1, 2, 3, 4, 5, 6, 7].map((n) => {
    const nn = String(n).padStart(2, '0');
    const apps = { dev: `app-demo-dev-${nn}`, rec: `app-demo-rec-${nn}`, sta: `app-demo-sta-${nn}`, preprod: `app-demo-prd-${nn}/preprod`, prod: `app-demo-prd-${nn}` };
    return [`brand-${n}`, { slug: `brand${n}`, apps }];
  }),
);

function brandHealth(brand) {
  const known = BRAND_APPS[brand.key] ?? { slug: String(brand.key), apps: {} };
  return { slug: brand.health?.slug ?? known.slug, apps: { ...known.apps, ...(brand.health?.apps ?? {}) } };
}

/** Prefixe des variables specifiques ("brand1:...") et suffixe du groupe
 *  ("VAR-Sites-Front-Dev-Brand1"), par cle de brand, quand ils ne se deduisent pas de la cle
 *  et du nom (voir brandLibrary). Surchargeable avec "library": { "prefix": "...", "label": "..." }
 *  dans config/brands.json. */
const BRAND_LIBRARY = {};

function brandLibrary(brand) {
  const known = BRAND_LIBRARY[brand.key] ?? {
    prefix: String(brand.key).toLowerCase().replace(/[^a-z0-9]/g, ''),
    label: String(brand.name ?? brand.key).replace(/[^A-Za-z0-9]/g, ''),
  };
  return { ...known, ...(brand.library ?? {}) };
}

function readBrandsFile() {
  const candidates = [
    // En demo, seule la config d'exemple (marques fictives) est lue.
    ...(!DEMO && process.env.BRANDS_FILE ? [path.resolve(ROOT, process.env.BRANDS_FILE)] : []),
    ...(DEMO ? [] : [path.join(ROOT, 'config', 'brands.json')]),
    path.join(ROOT, 'config', 'brands.example.json'),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { parsed, file, isExample: file.endsWith('brands.example.json') };
    }
  }
  throw new Error(
    'Aucun fichier de config trouve. Copie config/brands.example.json en config/brands.json.',
  );
}

function buildConfig() {
  const { parsed, file, isExample } = readBrandsFile();

  const config = {
    ...DEFAULTS,
    ...parsed,
    stages: { ...DEFAULTS.stages, ...(parsed.stages ?? {}) },
    healthCheck: { ...DEFAULTS.healthCheck, ...(parsed.healthCheck ?? {}) },
    privateBrowser: { ...DEFAULTS.privateBrowser, ...(parsed.privateBrowser ?? {}) },
    deploy: { ...DEFAULTS.deploy, ...(parsed.deploy ?? {}) },
    library: { ...DEFAULTS.library, ...(parsed.library ?? {}) },
    health: { ...DEFAULTS.health, ...(parsed.health ?? {}) },
    tnr: { ...DEFAULTS.tnr, ...(parsed.tnr ?? {}) },
    snyk: {
      ...DEFAULTS.snyk,
      ...(parsed.snyk ?? {}),
      categories: { ...DEFAULTS.snyk.categories, ...(parsed.snyk?.categories ?? {}) },
    },
  };

  config.configFile = file;
  config.isExampleConfig = isExample;

  config.azure = {
    org: process.env.AZDO_ORG ?? '',
    project: process.env.AZDO_PROJECT ?? '',
    pat: process.env.AZDO_PAT ?? '',
  };
  config.demo = DEMO;
  // Demo : base Snyk en memoire, jamais de fichier sur le disque de l'instance.
  if (DEMO) config.snyk.dbPath = ':memory:';
  config.mock = DEMO || process.env.MOCK === '1' || process.env.MOCK === 'true';
  config.port = Number(process.env.PORT ?? 5174);
  config.host = process.env.HOST?.trim() || undefined;

  config.brands = (parsed.brands ?? []).map((brand) => ({
    ...brand,
    stages: { ...config.stages, ...(brand.stages ?? {}) },
    library: brandLibrary(brand),
    health: brandHealth(brand),
  }));

  return config;
}

export const config = buildConfig();

/** Liste des problemes de config a afficher dans l'UI plutot que de planter. */
export function configIssues() {
  const issues = [];
  if (config.isExampleConfig && !config.demo) {
    issues.push({
      level: 'warn',
      message:
        'config/brands.json absent : la config d\'exemple est utilisee. Lance `npm run discover` puis remplis config/brands.json.',
    });
  }
  if (!config.mock) {
    if (!config.azure.org) issues.push({ level: 'error', message: 'AZDO_ORG manquant dans .env' });
    if (!config.azure.project)
      issues.push({ level: 'error', message: 'AZDO_PROJECT manquant dans .env' });
    if (!config.azure.pat) issues.push({ level: 'error', message: 'AZDO_PAT manquant dans .env' });
  }
  const bad = config.brands.filter((b) => !b.definitionId);
  if (bad.length) {
    issues.push({
      level: 'error',
      message: `definitionId manquant pour : ${bad.map((b) => b.name || b.key).join(', ')}`,
    });
  }
  const noUrl = config.brands.filter((b) => !b.url);
  if (noUrl.length) {
    issues.push({
      level: 'warn',
      message: `url pre-prod manquante pour : ${noUrl.map((b) => b.name || b.key).join(', ')}`,
    });
  }
  return issues;
}
