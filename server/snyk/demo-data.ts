/**
 * Donnees Snyk de la demo : deterministes (graine fixe), fictives, sans aucun appel reseau.
 *
 * Trois poles (orgs Front, Api, Devops), leurs projets et ~140 issues (SCA, Code, licences, IaC) dont
 * le cycle de vie s'etale sur 90 jours : apparitions, correctifs, ignorees, changements de severite,
 * un sprint de remediation, un repo retire. L'historique est construit en rejouant une collecte par
 * jour avec les fonctions de la vraie collecte (normalizeCollection, diffIssues, saveCollection) :
 * tendance, journal et compteurs sont donc exactement ceux qu'aurait produits l'outil reel.
 *
 * Les paquets et versions sont reels et vulnerables, mais aucun identifiant CVE n'est invente :
 * seules des classes CWE generiques sont renseignees.
 */
import { diffIssues } from './diff.ts';
import { normalizeCollection, orgRef, repoOf, type NormalizedIssue, type NormalizedProject } from './normalize.ts';
import type { SnykSettings } from './settings.ts';
import type { SnykStore } from './store.ts';
import type { Issue, IssueAttributes, Org, Project, Severity } from './types.ts';

/** Profondeur de l'historique : collectes des jours 0 (il y a 90 jours) a 90 (aujourd'hui). */
export const DEMO_DAYS = 90;
export const DEMO_SEED = 20261206;
const DAY = 86_400_000;

// ---------------------------------------------------------------------------
// Hasard deterministe
// ---------------------------------------------------------------------------

/** mulberry32 : petit generateur pseudo-aleatoire, meme suite pour une meme graine. */
function prng(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Orgs et projets
// ---------------------------------------------------------------------------

const ORGS: Org[] = [
  { id: '00000000-0000-4000-8000-000000000001', type: 'org', attributes: { name: 'Front', slug: 'front' } },
  { id: '00000000-0000-4000-8000-000000000002', type: 'org', attributes: { name: 'Api', slug: 'api-a1B2c3D4' } },
  { id: '00000000-0000-4000-8000-000000000003', type: 'org', attributes: { name: 'Devops', slug: 'devops-k3L4m5N6' } },
];

type Eco = 'npm' | 'composer' | 'nuget' | 'docker' | 'code-js' | 'code-php' | 'code-cs' | 'iac-storage' | 'iac-network';

interface DemoProject {
  id: string;
  org: number;
  name: string;
  type: string;
  eco: Eco;
  /** Nombre d'issues a generer. */
  size: number;
  /** Present a partir de ce jour (defaut 0) et jusqu'a ce jour inclus (defaut : toujours). */
  from?: number;
  until?: number;
}

const pid = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;

const PROJECTS: DemoProject[] = [
  { id: pid(1), org: 0, name: 'Brand Sites/Web.App', type: 'sast', eco: 'code-js', size: 9 },
  { id: pid(2), org: 0, name: 'Brand Sites/Web.App:site/package.json', type: 'npm', eco: 'npm', size: 22 },
  { id: pid(3), org: 0, name: 'Brand Sites/Web.App:release/jsonVariableSubstitutionTask/package.json', type: 'npm', eco: 'npm', size: 8 },
  { id: pid(4), org: 0, name: 'Brand Sites/Web.Cms', type: 'sast', eco: 'code-php', size: 7 },
  { id: pid(5), org: 0, name: 'Brand Sites/Web.Cms:composer.lock', type: 'composer', eco: 'composer', size: 7 },
  { id: pid(6), org: 0, name: 'Brand Sites/Web.Cms:package.json', type: 'npm', eco: 'npm', size: 10 },
  { id: pid(7), org: 0, name: 'Brand Sites/Web.Cms:docker/web/Dockerfile', type: 'dockerfile', eco: 'docker', size: 16 },
  { id: pid(8), org: 0, name: 'Partners/PartnersApi:PartnersApi.csproj', type: 'nuget', eco: 'nuget', size: 5 },
  // Repo archive en cours de periode : ses issues "disparaissent" de Snyk.
  { id: pid(9), org: 0, name: 'Brand Sites/Web.Legacy:package.json', type: 'npm', eco: 'npm', size: 12, until: 44 },
  { id: pid(10), org: 1, name: 'Platform APIs/Orders.Api', type: 'sast', eco: 'code-cs', size: 6 },
  { id: pid(11), org: 1, name: 'Platform APIs/Orders.Api:Orders.csproj', type: 'nuget', eco: 'nuget', size: 6 },
  { id: pid(12), org: 1, name: 'Platform APIs/Catalog.Api:Catalog.csproj', type: 'nuget', eco: 'nuget', size: 5 },
  // Image ajoutee en cours de periode : ses issues arrivent d'un coup.
  { id: pid(13), org: 1, name: 'Platform APIs/Catalog.Api:Dockerfile', type: 'dockerfile', eco: 'docker', size: 14, from: 31 },
  { id: pid(14), org: 2, name: 'Devops/Infra.Terraform:modules/storage/main.tf', type: 'terraformconfig', eco: 'iac-storage', size: 5 },
  { id: pid(15), org: 2, name: 'Devops/Infra.Terraform:modules/network/main.tf', type: 'terraformconfig', eco: 'iac-network', size: 4 },
  { id: pid(16), org: 2, name: 'Devops/Pipelines.Agents:Dockerfile', type: 'dockerfile', eco: 'docker', size: 15 },
];

// ---------------------------------------------------------------------------
// Catalogue d'issues
// ---------------------------------------------------------------------------

interface Template {
  title: string;
  severity: Severity;
  cwe?: string;
  /** SCA : paquet et version vulnerable. */
  pkg?: string;
  version?: string;
  /** Code : fichier ; IaC : chemin de la ressource. */
  file?: string;
  license?: boolean;
}

const sca = (pkg: string, version: string, title: string, cwe: string, severity: Severity): Template => ({ pkg, version, title, cwe, severity });

const NPM: Template[] = [
  sca('lodash', '4.17.15', 'Prototype Pollution', 'CWE-1321', 'high'),
  sca('minimist', '1.2.5', 'Prototype Pollution', 'CWE-1321', 'medium'),
  sca('semver', '5.7.1', 'Regular Expression Denial of Service (ReDoS)', 'CWE-1333', 'medium'),
  sca('jsonwebtoken', '8.5.1', 'Improper Authentication', 'CWE-287', 'high'),
  sca('express', '4.17.1', 'Open Redirect', 'CWE-601', 'medium'),
  sca('path-to-regexp', '0.1.7', 'Regular Expression Denial of Service (ReDoS)', 'CWE-1333', 'high'),
  sca('ws', '7.4.5', 'Denial of Service (DoS)', 'CWE-400', 'high'),
  sca('tough-cookie', '4.0.0', 'Prototype Pollution', 'CWE-1321', 'medium'),
  sca('follow-redirects', '1.14.0', 'Information Exposure', 'CWE-200', 'medium'),
  sca('cookie', '0.4.1', 'Cross-site Scripting (XSS)', 'CWE-79', 'low'),
  sca('braces', '3.0.2', 'Excessive Platform Resource Consumption within a Loop', 'CWE-1050', 'high'),
  sca('cross-spawn', '7.0.3', 'Regular Expression Denial of Service (ReDoS)', 'CWE-1333', 'high'),
  sca('micromatch', '4.0.5', 'Regular Expression Denial of Service (ReDoS)', 'CWE-1333', 'medium'),
  sca('postcss', '8.4.21', 'Improper Input Validation', 'CWE-20', 'medium'),
  sca('body-parser', '1.19.0', 'Asymmetric Resource Consumption (Amplification)', 'CWE-405', 'high'),
  sca('form-data', '2.3.3', 'Use of Insufficiently Random Values', 'CWE-330', 'critical'),
  sca('handlebars', '4.7.6', 'Remote Code Execution (RCE)', 'CWE-94', 'critical'),
  sca('xml2js', '0.4.23', 'Prototype Pollution', 'CWE-1321', 'medium'),
  sca('axios', '0.21.1', 'Cross-site Request Forgery (CSRF)', 'CWE-352', 'medium'),
  sca('axios', '0.21.1', 'Regular Expression Denial of Service (ReDoS)', 'CWE-1333', 'high'),
  sca('nanoid', '3.3.6', 'Predictable Value Range from Previous Values', 'CWE-330', 'medium'),
  // Licences : paquets fictifs (aucune affirmation sur la licence d'un paquet reel).
  { pkg: '@demo/legacy-charts', version: '2.1.0', title: 'GPL-2.0 license', severity: 'medium', license: true },
  { pkg: 'demo-pdf-kit', version: '0.9.4', title: 'AGPL-3.0 license', severity: 'high', license: true },
  { pkg: '@demo/maps-sdk', version: '5.0.2', title: 'LGPL-3.0 license', severity: 'low', license: true },
];

const COMPOSER: Template[] = [
  sca('guzzlehttp/guzzle', '7.4.1', 'Improper Removal of Sensitive Information Before Storage or Transfer', 'CWE-212', 'high'),
  sca('symfony/http-foundation', '5.4.9', 'Open Redirect', 'CWE-601', 'medium'),
  sca('twig/twig', '3.4.1', 'Directory Traversal', 'CWE-22', 'high'),
  sca('drupal/core', '9.4.3', 'Access Restriction Bypass', 'CWE-284', 'medium'),
  sca('drupal/core', '9.4.3', 'Cross-site Scripting (XSS)', 'CWE-79', 'medium'),
  sca('symfony/http-kernel', '5.4.9', 'Information Exposure', 'CWE-200', 'low'),
  sca('guzzlehttp/psr7', '2.1.0', 'HTTP Header Injection', 'CWE-113', 'medium'),
];

const NUGET: Template[] = [
  sca('Newtonsoft.Json', '12.0.3', 'Improper Handling of Exceptional Conditions', 'CWE-755', 'high'),
  sca('System.Text.Json', '8.0.4', 'Denial of Service (DoS)', 'CWE-400', 'high'),
  sca('Microsoft.Data.SqlClient', '5.1.1', 'Information Exposure', 'CWE-200', 'high'),
  sca('System.IdentityModel.Tokens.Jwt', '6.24.0', 'Uncontrolled Resource Consumption', 'CWE-400', 'medium'),
  sca('System.Net.Http', '4.3.0', 'Information Exposure', 'CWE-200', 'high'),
  sca('Azure.Identity', '1.10.2', 'Race Condition', 'CWE-362', 'medium'),
];

const DOCKER: Template[] = [
  sca('openssl', '3.0.11', 'Out-of-bounds Read', 'CWE-125', 'medium'),
  sca('glibc', '2.36', 'Out-of-bounds Write', 'CWE-787', 'high'),
  sca('zlib', '1.2.13', 'Integer Overflow or Wraparound', 'CWE-190', 'critical'),
  sca('curl', '7.88.1', 'Use After Free', 'CWE-416', 'medium'),
  sca('libxml2', '2.9.14', 'NULL Pointer Dereference', 'CWE-476', 'low'),
  sca('expat', '2.5.0', 'XML External Entity (XXE) Injection', 'CWE-611', 'high'),
  sca('sqlite3', '3.40.1', 'Out-of-bounds Read', 'CWE-125', 'low'),
  sca('perl', '5.36.0', 'Heap-based Buffer Overflow', 'CWE-122', 'medium'),
  sca('systemd', '252.17', 'Improper Input Validation', 'CWE-20', 'low'),
  sca('ncurses', '6.4', 'Out-of-bounds Read', 'CWE-125', 'low'),
  sca('tar', '1.34', 'Improper Input Validation', 'CWE-20', 'low'),
  sca('gnutls28', '3.7.9', 'Information Exposure', 'CWE-200', 'medium'),
  sca('krb5', '1.20.1', 'Integer Overflow or Wraparound', 'CWE-190', 'medium'),
  sca('libgcrypt20', '1.10.1', 'Information Exposure', 'CWE-203', 'low'),
  sca('pcre2', '10.42', 'Out-of-bounds Read', 'CWE-125', 'low'),
  sca('libtasn1-6', '4.19.0', 'Inefficient Algorithmic Complexity', 'CWE-407', 'medium'),
  sca('shadow', '4.13', 'Improper Authentication', 'CWE-287', 'low'),
  sca('util-linux', '2.38.1', 'Information Exposure', 'CWE-200', 'low'),
];

const code = (title: string, cwe: string, severity: Severity, file: string): Template => ({ title, cwe, severity, file });

const CODE: Record<'code-js' | 'code-php' | 'code-cs', Template[]> = {
  'code-js': [
    code('Cross-site Scripting (XSS)', 'CWE-79', 'high', 'site/src/pages/search.tsx'),
    code('Server-Side Request Forgery (SSRF)', 'CWE-918', 'high', 'site/src/server/proxy.ts'),
    code('Open Redirect', 'CWE-601', 'medium', 'site/src/server/routes/login.ts'),
    code('Path Traversal', 'CWE-22', 'high', 'site/src/server/routes/assets.ts'),
    code('Use of Hardcoded Credentials', 'CWE-798', 'medium', 'site/scripts/seed.js'),
    code('Information Exposure - Server Error Message', 'CWE-209', 'low', 'site/src/server/errors.ts'),
    code('Cross-Site Request Forgery (CSRF)', 'CWE-352', 'medium', 'site/src/server/app.ts'),
    code('Regular Expression Denial of Service (ReDoS)', 'CWE-1333', 'low', 'site/src/lib/slug.ts'),
    code('Prototype Pollution', 'CWE-1321', 'medium', 'site/src/lib/merge.ts'),
  ],
  'code-php': [
    code('SQL Injection', 'CWE-89', 'high', 'web/modules/custom/brand_api/src/Controller/ApiController.php'),
    code('Cross-site Scripting (XSS)', 'CWE-79', 'medium', 'web/themes/custom/brand/templates/teaser.html.twig'),
    code('Path Traversal', 'CWE-22', 'medium', 'web/modules/custom/brand_media/src/Service/Importer.php'),
    code('Use of Password Hash With Insufficient Computational Effort', 'CWE-916', 'medium', 'web/modules/custom/brand_api/src/Auth/TokenHelper.php'),
    code('Server-Side Request Forgery (SSRF)', 'CWE-918', 'high', 'web/modules/custom/brand_media/src/Service/Fetcher.php'),
    code('Information Exposure', 'CWE-200', 'low', 'web/sites/default/settings.php'),
    code('Use of Hardcoded Credentials', 'CWE-798', 'high', 'scripts/deploy/sync.php'),
  ],
  'code-cs': [
    code('SQL Injection', 'CWE-89', 'high', 'src/Orders.Api/Repositories/OrderSearch.cs'),
    code('Path Traversal', 'CWE-22', 'high', 'src/Orders.Api/Services/ExportService.cs'),
    code('Use of Hardcoded Secrets', 'CWE-547', 'medium', 'src/Orders.Api/appsettings.Development.json'),
    code('Information Exposure - Server Error Message', 'CWE-209', 'low', 'src/Orders.Api/Middleware/ErrorHandler.cs'),
    code('Insecure Deserialization', 'CWE-502', 'high', 'src/Orders.Api/Integration/QueueReader.cs'),
    code('Log Forging', 'CWE-117', 'low', 'src/Orders.Api/Controllers/OrdersController.cs'),
  ],
};

const iac = (title: string, severity: Severity, file: string): Template => ({ title, severity, file });

const IAC: Record<'iac-storage' | 'iac-network', Template[]> = {
  'iac-storage': [
    iac('Storage account permits public blob access', 'high', 'resource > azurerm_storage_account[assets] > allow_nested_items_to_be_public'),
    iac('Storage account minimum TLS version is below 1.2', 'medium', 'resource > azurerm_storage_account[assets] > min_tls_version'),
    iac('Storage logging is disabled', 'low', 'resource > azurerm_storage_account[logs] > queue_properties > logging'),
    iac('Key Vault purge protection is disabled', 'medium', 'resource > azurerm_key_vault[main] > purge_protection_enabled'),
    iac('Storage account allows access from all networks', 'medium', 'resource > azurerm_storage_account[assets] > network_rules > default_action'),
  ],
  'iac-network': [
    iac('Network security group allows SSH from the internet', 'high', 'resource > azurerm_network_security_rule[ssh] > source_address_prefix'),
    iac('Network security group allows RDP from the internet', 'high', 'resource > azurerm_network_security_rule[rdp] > source_address_prefix'),
    iac('Network watcher flow logs are disabled', 'low', 'resource > azurerm_network_watcher_flow_log[main] > enabled'),
    iac('Public IP address assigned to a virtual machine', 'medium', 'resource > azurerm_public_ip[agent] > allocation_method'),
  ],
};

function catalog(eco: Eco): Template[] {
  if (eco === 'npm') return NPM;
  if (eco === 'composer') return COMPOSER;
  if (eco === 'nuget') return NUGET;
  if (eco === 'docker') return DOCKER;
  if (eco === 'code-js' || eco === 'code-php' || eco === 'code-cs') return CODE[eco];
  return IAC[eco];
}

// ---------------------------------------------------------------------------
// Cycle de vie des issues
// ---------------------------------------------------------------------------

interface DemoIssue {
  id: string;
  key: string;
  project: DemoProject;
  t: Template;
  type: IssueAttributes['type'];
  severity: Severity;
  /** Jour d'apparition dans Snyk ; date de creation Snyk (anterieure pour les issues deja la au jour 0). */
  intro: number;
  createdDaysAgo: number;
  resolved: number | null;
  ignored: number | null;
  /** Jour a partir duquel Snyk propose un correctif (null : jamais). */
  fixableFrom: number | null;
  severityChange: { day: number; to: Severity } | null;
  exploit: string | null;
  risk: number | null;
  line: number | null;
}

const SEVERITIES: Severity[] = ['low', 'medium', 'high', 'critical'];
const RISK_BASE: Record<Severity, number> = { critical: 780, high: 560, medium: 330, low: 140, info: 40 };
const ECO_KEY: Record<string, string> = { npm: 'JS', composer: 'PHP', nuget: 'DOTNET', docker: 'DEBIAN12' };

export interface DemoDataset {
  orgs: Org[];
  projects: DemoProject[];
  issues: DemoIssue[];
}

let cached: DemoDataset | null = null;

/** Jeu de donnees complet, independant de la date (jours relatifs). Calcule une fois par processus. */
export function demoDataset(seed = DEMO_SEED): DemoDataset {
  if (cached && seed === DEMO_SEED) return cached;
  const rnd = prng(seed);
  const issues: DemoIssue[] = [];
  let n = 0;
  for (const project of PROJECTS) {
    const from = project.from ?? 0;
    const last = project.until ?? DEMO_DAYS;
    // Modeles melanges (Fisher-Yates), sans doublon dans un projet.
    const shuffled = [...catalog(project.eco)];
    for (let k = shuffled.length - 1; k > 0; k -= 1) {
      const j = Math.floor(rnd() * (k + 1));
      [shuffled[k], shuffled[j]] = [shuffled[j]!, shuffled[k]!];
    }
    const templates = shuffled.slice(0, project.size);
    for (const t of templates) {
      n += 1;
      const isCode = project.eco.startsWith('code-');
      const isIac = project.eco.startsWith('iac-');
      // Severite du modele, decalee d'un cran une fois sur cinq.
      let severity = t.severity;
      if (rnd() < 0.2) severity = SEVERITIES[Math.max(0, Math.min(3, SEVERITIES.indexOf(severity) + (rnd() < 0.5 ? -1 : 1)))]!;
      if (project.eco === 'docker' && severity === 'critical' && rnd() < 0.5) severity = 'high';
      // Apparition : la moitie des issues est deja la au premier jour ; quelques nouvelles recentes.
      const r = rnd();
      const intro = r < 0.5 ? from : r < 0.88 ? from + Math.floor(rnd() * (last - from)) : Math.max(from, DEMO_DAYS - 1 - Math.floor(rnd() * 8));
      // Resolution : un tiers des issues, dont une bonne part pendant le sprint de remediation (J58-J64).
      let resolved: number | null = null;
      if (rnd() < 0.36) {
        const sprint = 58 + Math.floor(rnd() * 7);
        const day = rnd() < 0.5 && sprint > intro + 2 ? sprint : intro + 3 + Math.floor(rnd() * (DEMO_DAYS - intro));
        resolved = day <= Math.min(last, DEMO_DAYS) ? day : null;
      }
      const ignored = resolved === null && rnd() < 0.06 ? intro + 1 + Math.floor(rnd() * Math.max(1, DEMO_DAYS - intro - 1)) : null;
      // Correctif : SCA surtout (moins souvent pour les images), jamais pour Code, licences et IaC.
      let fixableFrom: number | null = null;
      if (!isCode && !isIac && !t.license) {
        const chance = project.eco === 'docker' ? 0.35 : 0.7;
        if (rnd() < chance) fixableFrom = rnd() < 0.12 ? intro + 5 + Math.floor(rnd() * 30) : intro;
      }
      const severityChange =
        rnd() < 0.05 && severity !== 'critical' ? { day: intro + 4 + Math.floor(rnd() * 20), to: SEVERITIES[SEVERITIES.indexOf(severity) + 1]! } : null;
      const exploitRoll = rnd();
      const exploit = isCode || isIac || t.license ? null : exploitRoll < 0.12 ? 'Mature' : exploitRoll < 0.32 ? 'Proof of Concept' : null;
      const risk = isIac || t.license ? null : Math.min(1000, RISK_BASE[severity] + Math.floor(rnd() * 160) + (exploit === 'Mature' ? 120 : 0));
      const eco = ECO_KEY[project.eco] ?? 'CODE';
      const key = isCode
        ? `demo-code-${String(n).padStart(4, '0')}`
        : isIac
          ? `SNYK-CC-AZURE-DEMO${String(n).padStart(4, '0')}`
          : t.license
            ? `snyk:lic:npm:${t.pkg}:${t.title.replace(' license', '')}`
            : `SNYK-${eco}-${t.pkg!.replace(/[^A-Za-z0-9]/g, '').toUpperCase()}-DEMO${String(n).padStart(4, '0')}`;
      issues.push({
        id: `d0000000-0000-4000-a000-${String(n).padStart(12, '0')}`,
        key,
        project,
        t,
        type: isCode ? 'code' : isIac ? 'config' : t.license ? 'license' : 'package_vulnerability',
        severity,
        intro,
        createdDaysAgo: intro === 0 ? DEMO_DAYS + 5 + Math.floor(rnd() * 300) : DEMO_DAYS - intro,
        resolved,
        ignored,
        fixableFrom,
        severityChange,
        exploit,
        risk,
        line: isCode ? 12 + Math.floor(rnd() * 240) : null,
      });
    }
  }
  const dataset = { orgs: ORGS, projects: PROJECTS, issues };
  if (seed === DEMO_SEED) cached = dataset;
  return dataset;
}

// ---------------------------------------------------------------------------
// Vue "API Snyk" d'un jour donne
// ---------------------------------------------------------------------------

/** Date d'un jour de l'historique : 07:00 heure de Paris environ, le jour 90 = il y a 25 min. */
export function demoDayTime(day: number, now: Date): Date {
  if (day >= DEMO_DAYS) return new Date(now.getTime() - 25 * 60_000);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 5, 0, 0);
  return new Date(today - (DEMO_DAYS - day) * DAY);
}

function present(project: DemoProject, day: number): boolean {
  return day >= (project.from ?? 0) && day <= (project.until ?? Infinity);
}

function rawProject(p: DemoProject, created: Date): Project {
  const colon = p.name.indexOf(':');
  return {
    id: p.id,
    type: 'project',
    attributes: {
      name: p.name,
      type: p.type,
      target_file: colon === -1 ? '' : p.name.slice(colon + 1),
      target_reference: 'main',
      origin: 'azure-repos',
      created: created.toISOString(),
      status: 'active',
    },
    relationships: {
      organization: { data: { id: ORGS[p.org]!.id, type: 'org' } },
      target: { data: { id: `target-${p.id}`, type: 'target' } },
    },
  };
}

function rawIssue(i: DemoIssue, day: number, now: Date): Issue {
  const at = (d: number) => demoDayTime(d, now).toISOString();
  const resolved = i.resolved !== null && day >= i.resolved;
  const ignored = !resolved && i.ignored !== null && day >= i.ignored;
  const severity = i.severityChange && day >= i.severityChange.day ? i.severityChange.to : i.severity;
  const fixable = i.fixableFrom !== null && day >= i.fixableFrom;
  const changes = [i.intro, i.resolved, i.ignored, i.fixableFrom, i.severityChange?.day].filter((d): d is number => d !== null && d !== undefined && d <= day);
  const created = new Date(demoDayTime(i.intro, now).getTime() - (i.intro === 0 ? (i.createdDaysAgo - DEMO_DAYS) * DAY : 0));
  const representation = i.t.pkg
    ? { dependency: { package_name: i.t.pkg, package_version: i.t.version ?? '' } }
    : i.type === 'code'
      ? { sourceLocation: { file: i.t.file ?? '', region: { start: { line: i.line ?? 1, column: 5 }, end: { line: i.line ?? 1, column: 42 } } } }
      : { resourcePath: i.t.file ?? '' };
  return {
    id: i.id,
    type: 'issue',
    attributes: {
      key: i.key,
      title: i.t.title,
      type: i.type,
      status: resolved ? 'resolved' : 'open',
      ignored,
      effective_severity_level: severity,
      created_at: created.toISOString(),
      updated_at: at(Math.max(...changes, i.intro)),
      classes: i.t.cwe ? [{ id: i.t.cwe, source: 'CWE', type: 'weakness' }] : [],
      coordinates: [{ is_upgradeable: fixable, is_patchable: false, is_pinnable: false, is_fixable_snyk: false, is_fixable_upstream: false, representations: [representation] }],
      ...(i.exploit ? { exploit_details: { maturity_levels: [{ format: 'CVSSv3', level: i.exploit }] } } : {}),
      ...(i.risk !== null ? { risk: { factors: [], score: { model: 'v1', value: i.risk } } } : {}),
      ...(resolved ? { resolution: { type: 'disappeared', resolved_at: at(i.resolved!) } } : {}),
    },
    relationships: {
      organization: { data: { id: ORGS[i.project.org]!.id, type: 'organization' } },
      scan_item: { data: { id: i.project.id, type: 'project' } },
    },
  };
}

/** Ce que renverrait l'API Snyk pour une org, un jour donne. */
export function demoSnapshot(dataset: DemoDataset, orgIndex: number, day: number, now: Date): { projects: Project[]; issues: Issue[] } {
  const created = demoDayTime(0, now);
  const projects = dataset.projects.filter((p) => p.org === orgIndex && present(p, day));
  const ids = new Set(projects.map((p) => p.id));
  return {
    projects: projects.map((p) => rawProject(p, created)),
    issues: dataset.issues.filter((i) => ids.has(i.project.id) && i.intro <= day).map((i) => rawIssue(i, day, now)),
  };
}

// ---------------------------------------------------------------------------
// Base de la demo
// ---------------------------------------------------------------------------

/**
 * Remplit une base vide : une collecte par jour sur 90 jours, puis quelques masquages locaux.
 * Meme enchainement que collect.ts (normalisation, evenements, enregistrement), en synchrone.
 */
export function seedDemoStore(store: SnykStore, settings: SnykSettings, now = new Date(), dataset = demoDataset()): void {
  for (let day = 0; day <= DEMO_DAYS; day += 1) {
    const startedAt = demoDayTime(day, now);
    const snapshotId = store.startSnapshot('schedule', startedAt.toISOString(), { isAlive: () => false });
    if (snapshotId === null) throw new Error('Collecte de demo impossible : une collecte est deja en cours');
    const projects: NormalizedProject[] = [];
    const issues: NormalizedIssue[] = [];
    dataset.orgs.forEach((org, index) => {
      const raw = demoSnapshot(dataset, index, day, now);
      const batch = normalizeCollection(raw.projects, raw.issues, settings, orgRef(org));
      projects.push(...batch.projects);
      issues.push(...batch.issues);
    });
    const baseline = store.isBaseline();
    const knownRepos = new Set(store.projects({ includeGone: true }).map((p) => p.repo));
    const events = diffIssues(store.knownIssues(), issues, {
      baseline,
      isBaseline: (issue) => !knownRepos.has(repoOf(projects.find((p) => p.id === issue.projectId)?.name ?? '')),
    });
    const finishedAt = new Date(startedAt.getTime() + 18_000 + day * 97).toISOString();
    store.saveCollection({ snapshotId, finishedAt, projects, issues, events, baseline });
  }
  addDemoMasks(store, dataset, now);
}

/** Duree de validite du modele : au-dela, les dates ("derniere collecte il y a 25 min") vieilliraient trop. */
const TEMPLATE_TTL_MS = 3_600_000;
let template: { at: number; changeset: Uint8Array } | null = null;

/**
 * Remplit la base d'un visiteur en rejouant un changeset calcule au plus une fois par heure : les
 * 91 collectes coutent ~80 ms, le rejeu quelques ms. Chaque nouvelle session ne coute donc presque rien.
 */
export function seedDemoStoreFromTemplate(store: SnykStore, settings: SnykSettings, createStore: () => SnykStore, now = new Date()): void {
  if (!template || now.getTime() - template.at > TEMPLATE_TTL_MS || now.getTime() < template.at) {
    const scratch = createStore();
    try {
      template = { at: now.getTime(), changeset: scratch.captureChangeset(() => seedDemoStore(scratch, settings, now)) };
    } finally {
      scratch.close();
    }
  }
  store.applyChangeset(template.changeset);
}

/** Masquages locaux d'exemple : risques acceptes (dont un qui expire) et une attente de correctif. */
function addDemoMasks(store: SnykStore, dataset: DemoDataset, now: Date): void {
  const open = (i: DemoIssue) => i.resolved === null && i.ignored === null && store.hasIssue(i.id);
  const find = (predicate: (i: DemoIssue) => boolean) => dataset.issues.find((i) => open(i) && predicate(i));
  const day = (d: number) => demoDayTime(d, now).toISOString();
  const masks = [
    {
      issue: find((i) => i.type === 'code' && i.project.eco === 'code-js' && i.t.cwe === 'CWE-79'),
      reason: 'Faux positif : la valeur passe par le composant Text, qui échappe le HTML.',
      author: 'Camille Martin',
      createdAt: day(71),
      expiresAt: null,
    },
    {
      issue: find((i) => i.type === 'license'),
      reason: 'Licence validée avec le juridique pour cet usage (outil interne, non distribué).',
      author: 'Jane Doe',
      createdAt: day(64),
      expiresAt: new Date(now.getTime() + 120 * DAY).toISOString(),
    },
    {
      issue: find((i) => i.type === 'config' && i.severity !== 'high'),
      reason: 'Compte de stockage de logs, isolé par le pare-feu du réseau privé. À revoir avec la refonte réseau.',
      author: 'Équipe Devops',
      createdAt: day(80),
      expiresAt: new Date(now.getTime() + 30 * DAY).toISOString(),
    },
  ];
  for (const m of masks) {
    if (m.issue) store.addMask({ issueId: m.issue.id, reason: m.reason, author: m.author, createdAt: m.createdAt, expiresAt: m.expiresAt });
  }
  const waiting = find((i) => i.type === 'package_vulnerability' && i.fixableFrom === null && (i.severity === 'high' || i.severity === 'critical'));
  if (waiting) {
    store.addMask({
      issueId: waiting.id,
      reason: 'Aucune version corrigée publiée : en attente du correctif de l’éditeur.',
      author: 'Camille Martin',
      createdAt: day(76),
      expiresAt: null,
      kind: 'awaiting_fix',
    });
  }
}

/** Faux client Snyk : l'etat du dernier jour, pour le bouton "Rafraichir" de la demo. */
export function demoClient(now: () => Date = () => new Date(), dataset = demoDataset()) {
  const indexOf = (orgId?: string) => Math.max(0, dataset.orgs.findIndex((o) => o.id === orgId));
  return {
    listOrgs: async () => dataset.orgs,
    listProjects: async (_query: unknown = {}, orgId?: string) => demoSnapshot(dataset, indexOf(orgId), DEMO_DAYS, now()).projects,
    listIssues: async (_query: unknown = {}, orgId?: string) => demoSnapshot(dataset, indexOf(orgId), DEMO_DAYS, now()).issues,
  };
}
