/**
 * Normalisation des projets et issues Snyk dans le format de l'onglet Snyk.
 * Fonctions pures : aucune I/O, testees dans normalize.test.ts.
 */
import type { Issue, IssueCoordinate, Org, Project, Severity } from './types.ts';
import type { ProjectCategory, SnykSettings } from './settings.ts';

/** SCA = dependances (manifestes), container = images (Dockerfile), code = Snyk Code (SAST),
 *  iac = infrastructure as code (Terraform, Kubernetes, ARM...). */
export type ProjectKind = 'sca' | 'code' | 'container' | 'iac';
/** Famille d'issue affichee : vulnerabilite de dependance, faille de code, licence, mauvaise
 *  configuration d'infrastructure (IaC), autre. */
export type IssueKind = 'sca' | 'code' | 'license' | 'iac' | 'other';

/** Org Snyk = un "pole" (Front, Api, Devops). */
export interface OrgRef {
  id: string;
  slug: string;
  name: string;
}

export function orgRef(org: Org): OrgRef {
  return { id: org.id, slug: org.attributes.slug, name: org.attributes.name };
}
/** Etat effectif : "ignored" prime sur "open" (issue ouverte mais ignoree dans Snyk). */
export type IssueState = 'open' | 'ignored' | 'resolved';

export const SEVERITIES: readonly Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

export interface NormalizedProject {
  id: string;
  name: string;
  orgId: string;
  orgSlug: string;
  /** Nom de l'org, affiche comme "pole". */
  orgName: string;
  /** Repo Azure ("Brand Sites/Web.App"), partie avant ":" du nom Snyk. */
  repo: string;
  /** Projet Azure DevOps ("Brand Sites"), partie avant "/" du repo. Vide si absent. */
  azureProject: string;
  /** Fichier analyse ("site/package.json"), vide pour un projet Code. */
  targetFile: string;
  branch: string | null;
  type: string;
  kind: ProjectKind;
  category: ProjectCategory;
  status: string;
  url: string;
}

export interface NormalizedIssue {
  id: string;
  key: string;
  projectId: string;
  title: string;
  severity: Severity;
  kind: IssueKind;
  snykType: string;
  state: IssueState;
  /** Date de decouverte par Snyk. */
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  fixable: boolean;
  packageName: string | null;
  packageVersion: string | null;
  file: string | null;
  line: number | null;
  cves: string[];
  cwes: string[];
  /** Maturite d'exploit la plus forte annoncee (ex. "Attacked", "High"), null si inconnue. */
  exploit: string | null;
  riskScore: number | null;
  url: string;
}

// ---------------------------------------------------------------------------
// Projets
// ---------------------------------------------------------------------------

export function repoOf(projectName: string): string {
  const colon = projectName.indexOf(':');
  return colon === -1 ? projectName : projectName.slice(0, colon);
}

/** Projet Azure DevOps d'un repo Snyk ("Brand Sites/Web.App" -> "Brand Sites"). */
export function azureProjectOf(repo: string): string {
  const slash = repo.indexOf('/');
  return slash === -1 ? '' : repo.slice(0, slash);
}

export function projectKind(type: string): ProjectKind {
  if (type === 'sast') return 'code';
  // Types IaC : terraformconfig, terraformplan, k8sconfig, helmconfig, cloudformationconfig, armconfig.
  if (type.endsWith('config') || type === 'terraformplan') return 'iac';
  if (type === 'dockerfile' || type === 'apk' || type === 'deb' || type === 'rpm' || type === 'linux') return 'container';
  return 'sca';
}

/** Categorie configuree pour le projet exact, sinon pour son repo, sinon runtime. */
export function categoryOf(projectName: string, settings: Pick<SnykSettings, 'categories'>): ProjectCategory {
  return settings.categories[projectName] ?? settings.categories[repoOf(projectName)] ?? 'runtime';
}

/** Suivi sauf si son repo est exclu (settings.excludeRepos). */
export function isInScope(projectName: string, settings: Pick<SnykSettings, 'excludeRepos'>): boolean {
  return !settings.excludeRepos.includes(repoOf(projectName));
}

/** Org suivie : toutes si `settings.orgs` est null, sinon par nom ou slug (sans casse). */
export function isOrgInScope(org: OrgRef, settings: Pick<SnykSettings, 'orgs'>): boolean {
  if (!settings.orgs) return true;
  const wanted = settings.orgs.map((o) => o.toLowerCase());
  return wanted.includes(org.name.toLowerCase()) || wanted.includes(org.slug.toLowerCase());
}

/** Org par defaut (mode mono-org, tests) : slug des reglages. */
export function defaultOrg(settings: Pick<SnykSettings, 'orgSlug'>): OrgRef {
  return { id: '', slug: settings.orgSlug, name: settings.orgSlug };
}

export function projectUrl(projectId: string, settings: Pick<SnykSettings, 'appUrl'>, orgSlug: string): string {
  return `${settings.appUrl}/org/${encodeURIComponent(orgSlug)}/project/${encodeURIComponent(projectId)}`;
}

export function normalizeProject(project: Project, settings: SnykSettings, org: OrgRef = defaultOrg(settings)): NormalizedProject {
  const a = project.attributes;
  const colon = a.name.indexOf(':');
  const repo = repoOf(a.name);
  return {
    id: project.id,
    name: a.name,
    orgId: org.id,
    orgSlug: org.slug,
    orgName: org.name,
    repo,
    azureProject: azureProjectOf(repo),
    targetFile: a.target_file || (colon === -1 ? '' : a.name.slice(colon + 1)),
    branch: a.target_reference ?? null,
    type: a.type,
    kind: projectKind(a.type),
    category: categoryOf(a.name, settings),
    status: a.status,
    url: projectUrl(project.id, settings, org.slug),
  };
}

// ---------------------------------------------------------------------------
// Issues
// ---------------------------------------------------------------------------

export function issueKind(type: string): IssueKind {
  if (type === 'package_vulnerability') return 'sca';
  if (type === 'code') return 'code';
  if (type === 'license') return 'license';
  if (type === 'config') return 'iac';
  return 'other';
}

export function issueState(status: string, ignored: boolean): IssueState {
  if (status === 'resolved') return 'resolved';
  return ignored ? 'ignored' : 'open';
}

/** Corrigeable : Snyk propose une montee de version, un patch, un pin, ou un correctif. */
export function isFixable(coordinates: IssueCoordinate[] | undefined): boolean {
  return (coordinates ?? []).some(
    (c) => c.is_upgradeable === true || c.is_patchable === true || c.is_pinnable === true || c.is_fixable_snyk === true || c.is_fixable_upstream === true,
  );
}

/** Du plus au moins grave. Valeurs constatees : CVSSv4 "Attacked", CVSSv3 "High" / "Functional",
 *  "Proof of Concept" ; "Not Defined" = pas d'information (ignore). */
const EXPLOIT_RANK = ['Attacked', 'Mature', 'High', 'Functional', 'Proof of Concept', 'PoC', 'Unproven', 'No Known Exploit'];

function strongestExploit(levels: { level: string }[] | undefined): string | null {
  const known = (levels ?? []).map((l) => l.level).filter((l) => l && l !== 'Not Defined' && l !== 'No Data');
  if (!known.length) return null;
  return [...known].sort((x, y) => rank(x) - rank(y))[0] ?? null;
}

function rank(level: string): number {
  const index = EXPLOIT_RANK.indexOf(level);
  return index === -1 ? EXPLOIT_RANK.length : index;
}

function firstDependency(coordinates: IssueCoordinate[] | undefined): { name: string; version: string } | null {
  for (const c of coordinates ?? []) {
    for (const r of c.representations ?? []) {
      if ('dependency' in r) return { name: r.dependency.package_name, version: r.dependency.package_version };
    }
  }
  return null;
}

function firstLocation(coordinates: IssueCoordinate[] | undefined): { file: string; line: number | null } | null {
  for (const c of coordinates ?? []) {
    for (const r of c.representations ?? []) {
      if ('sourceLocation' in r) return { file: r.sourceLocation.file, line: r.sourceLocation.region?.start.line ?? null };
      if ('resourcePath' in r) return { file: r.resourcePath, line: null };
    }
  }
  return null;
}

/** Lien vers l'issue dans l'interface Snyk : page du projet, ancre sur la cle de l'issue. */
export function issueUrl(projectId: string, key: string, settings: Pick<SnykSettings, 'appUrl'>, orgSlug: string): string {
  return `${projectUrl(projectId, settings, orgSlug)}#issue-${encodeURIComponent(key)}`;
}

/** Null si l'issue n'est rattachee a aucun projet (scan_item d'un autre type). */
export function normalizeIssue(issue: Issue, settings: SnykSettings, orgSlug: string = settings.orgSlug): NormalizedIssue | null {
  const scan = issue.relationships?.scan_item?.data;
  if (!scan || scan.type !== 'project') return null;
  const a = issue.attributes;
  const dep = firstDependency(a.coordinates);
  const loc = firstLocation(a.coordinates);
  const state = issueState(a.status, a.ignored);
  return {
    id: issue.id,
    key: a.key,
    projectId: scan.id,
    title: a.title,
    severity: a.effective_severity_level,
    kind: issueKind(a.type),
    snykType: a.type,
    state,
    createdAt: a.created_at,
    updatedAt: a.updated_at,
    resolvedAt: state === 'resolved' ? (a.resolution?.resolved_at ?? a.updated_at) : null,
    fixable: isFixable(a.coordinates),
    packageName: dep?.name ?? null,
    packageVersion: dep?.version ?? null,
    file: loc?.file ?? null,
    line: loc?.line ?? null,
    cves: [...new Set((a.problems ?? []).filter((p) => p.source === 'NVD' || p.id.startsWith('CVE-')).map((p) => p.id))],
    cwes: [...new Set((a.classes ?? []).filter((c) => c.source === 'CWE').map((c) => c.id))],
    exploit: strongestExploit(a.exploit_details?.maturity_levels),
    riskScore: a.risk?.score?.value ?? null,
    url: issueUrl(scan.id, a.key, settings, orgSlug),
  };
}

/** Projets du perimetre (repos non exclus) d'une org et leurs issues normalisees. */
export function normalizeCollection(
  projects: Project[],
  issues: Issue[],
  settings: SnykSettings,
  org: OrgRef = defaultOrg(settings),
): { projects: NormalizedProject[]; issues: NormalizedIssue[] } {
  const inScope = projects.filter((p) => isInScope(p.attributes.name, settings)).map((p) => normalizeProject(p, settings, org));
  const ids = new Set(inScope.map((p) => p.id));
  const normalized: NormalizedIssue[] = [];
  for (const issue of issues) {
    const n = normalizeIssue(issue, settings, org.slug);
    if (n && ids.has(n.projectId)) normalized.push(n);
  }
  return { projects: inScope.sort((x, y) => x.name.localeCompare(y.name)), issues: normalized };
}
