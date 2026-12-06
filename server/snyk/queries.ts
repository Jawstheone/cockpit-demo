/**
 * Agregats servis au front par les routes /api/snyk/*. Fonctions pures sur les donnees du
 * store (un millier d'issues : tout se calcule en memoire en quelques ms), testees dans
 * queries.test.ts.
 *
 * Etat affiche : l'etat Snyk (open / ignored / resolved), sauf qu'une issue non resolue avec
 * un masque local en vigueur s'affiche "masked" et sort des compteurs "ouvertes".
 */
import type { IssueEventType } from './diff.ts';
import { SEVERITIES, type IssueKind, type IssueState } from './normalize.ts';
import { PROJECT_CATEGORIES, type ProjectCategory } from './settings.ts';
import type { CountRow, MaskKind, MaskRow, SnapshotRow, StoredEvent, StoredIssue, StoredProject } from './store.ts';
import type { Severity } from './types.ts';

export type DisplayState = IssueState | 'masked';
export const DISPLAY_STATES: readonly DisplayState[] = ['open', 'masked', 'ignored', 'resolved'];
export const ISSUE_KINDS: readonly IssueKind[] = ['sca', 'code', 'license', 'iac', 'other'];

export type SeverityCounts = Record<Severity, number>;

export class QueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QueryError';
  }
}

export interface Dataset {
  projects: StoredProject[];
  issues: StoredIssue[];
  masks: Map<string, MaskRow>;
  lastSuccess: SnapshotRow | null;
}

// ---------------------------------------------------------------------------
// Filtres (query string)
// ---------------------------------------------------------------------------

export type IssueSort = 'priority' | 'discovered' | 'project' | 'updated';

export interface Filters {
  categories: ProjectCategory[];
  /** Poles : slugs d'org Snyk. Null : tous. */
  orgs: string[] | null;
  /** Repos Azure ("Brand Sites/Web.App"). Null : tous. */
  repos: string[] | null;
  projectIds: string[] | null;
  kinds: IssueKind[] | null;
  severities: Severity[] | null;
  states: DisplayState[];
  fixable: boolean | null;
  q: string | null;
  /** Issues decouvertes par Snyk depuis cette date (ISO). */
  discoveredSince: string | null;
  sort: IssueSort;
  limit: number;
  offset: number;
}

type Query = Record<string, unknown>;

function single(query: Query, key: string): string | null {
  const raw = query[key];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new QueryError(`Parametre "${key}" invalide`);
  return value.trim() || null;
}

function list<T extends string>(query: Query, key: string, allowed: readonly T[]): T[] | null {
  const value = single(query, key);
  if (value === null) return null;
  const items = value.split(',').map((s) => s.trim()).filter(Boolean);
  for (const item of items) {
    if (!allowed.includes(item as T)) throw new QueryError(`Valeur inconnue pour "${key}" : ${item} (attendu : ${allowed.join(', ')})`);
  }
  return items as T[];
}

function integer(query: Query, key: string, fallback: number, min: number, max: number): number {
  const value = single(query, key);
  if (value === null) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new QueryError(`"${key}" doit etre un entier entre ${min} et ${max}`);
  return n;
}

export function parseFilters(query: Query): Filters {
  const fixable = single(query, 'fixable');
  if (fixable !== null && fixable !== 'true' && fixable !== 'false') throw new QueryError('"fixable" doit valoir true ou false');
  const since = single(query, 'since');
  if (since !== null && Number.isNaN(Date.parse(since))) throw new QueryError('"since" doit etre une date ISO');
  const free = (key: string) => {
    const items = single(query, key)?.split(',').map((s) => s.trim()).filter(Boolean) ?? [];
    return items.length ? items : null;
  };
  // Les noms de repo ne contiennent pas de virgule (Azure DevOps l'interdit) : liste separee par des virgules.
  const projectIds = free('project');
  return {
    categories: list(query, 'category', PROJECT_CATEGORIES) ?? ['runtime', 'tooling'],
    orgs: free('org'),
    repos: free('repo'),
    projectIds: projectIds?.length ? projectIds : null,
    kinds: list(query, 'kind', ISSUE_KINDS),
    severities: list(query, 'severity', SEVERITIES),
    states: list(query, 'state', DISPLAY_STATES) ?? ['open'],
    fixable: fixable === null ? null : fixable === 'true',
    q: single(query, 'q')?.toLowerCase() ?? null,
    discoveredSince: since === null ? null : new Date(since).toISOString(),
    sort: list(query, 'sort', ['priority', 'discovered', 'project', 'updated'] as const)?.[0] ?? 'priority',
    limit: integer(query, 'limit', 50, 1, 500),
    offset: integer(query, 'offset', 0, 0, 1_000_000),
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function emptyCounts(): SeverityCounts {
  return { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
}

export function displayState(issue: Pick<StoredIssue, 'id' | 'state'>, masks: Map<string, MaskRow>): DisplayState {
  if (issue.state !== 'resolved' && masks.has(issue.id)) return 'masked';
  return issue.state;
}

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
const EXPLOIT_RANK: Record<string, number> = { Attacked: 0, Mature: 0, High: 1, Functional: 2, 'Proof of Concept': 3, PoC: 3 };

/** Priorite : severite, puis exploit connu, puis score de risque Snyk, puis corrigeable. */
export function comparePriority(a: StoredIssue, b: StoredIssue): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    (EXPLOIT_RANK[a.exploit ?? ''] ?? 9) - (EXPLOIT_RANK[b.exploit ?? ''] ?? 9) ||
    (b.riskScore ?? 0) - (a.riskScore ?? 0) ||
    Number(b.fixable) - Number(a.fixable) ||
    a.id.localeCompare(b.id)
  );
}

/** Filtres de perimetre : categories, poles, repos, projets. */
export type ScopeFilters = Pick<Filters, 'categories' | 'orgs' | 'repos' | 'projectIds'>;

function projectFilter(projects: StoredProject[], filters: ScopeFilters): Map<string, StoredProject> {
  return new Map(
    projects
      .filter((p) => filters.categories.includes(p.category))
      .filter((p) => !filters.orgs || filters.orgs.includes(p.orgSlug))
      .filter((p) => !filters.repos || filters.repos.includes(p.repo))
      .filter((p) => !filters.projectIds || filters.projectIds.includes(p.id))
      .map((p) => [p.id, p]),
  );
}

// ---------------------------------------------------------------------------
// Synthese : compteurs par projet et par severite
// ---------------------------------------------------------------------------

export interface Tally {
  /** Issues ouvertes (ni ignorees dans Snyk, ni masquees, ni resolues), par severite. */
  open: SeverityCounts;
  openTotal: number;
  fixableOpen: number;
  masked: number;
  ignored: number;
  resolved: number;
}

export interface ProjectSummary extends Tally {
  id: string;
  name: string;
  orgSlug: string;
  orgName: string;
  repo: string;
  azureProject: string;
  targetFile: string;
  branch: string | null;
  type: string;
  kind: StoredProject['kind'];
  category: ProjectCategory;
  url: string;
  lastSeenAt: string;
}

export interface Summary {
  updatedAt: string | null;
  totals: Tally;
  byKind: Record<IssueKind, SeverityCounts>;
  projects: ProjectSummary[];
}

function emptyTally(): Tally {
  return { open: emptyCounts(), openTotal: 0, fixableOpen: 0, masked: 0, ignored: 0, resolved: 0 };
}

function addToTally(tally: Tally, issue: StoredIssue, state: DisplayState): void {
  if (state === 'open') {
    tally.open[issue.severity] += 1;
    tally.openTotal += 1;
    if (issue.fixable) tally.fixableOpen += 1;
  } else {
    tally[state] += 1;
  }
}

/** Filtres appliques : categories, projets, familles d'issues. */
export function buildSummary(data: Dataset, filters: ScopeFilters & Pick<Filters, 'kinds'>): Summary {
  const projects = projectFilter(data.projects, filters);
  const perProject = new Map<string, Tally>([...projects.keys()].map((id) => [id, emptyTally()]));
  const totals = emptyTally();
  const byKind = Object.fromEntries(ISSUE_KINDS.map((k) => [k, emptyCounts()])) as Record<IssueKind, SeverityCounts>;
  for (const issue of data.issues) {
    const tally = perProject.get(issue.projectId);
    if (!tally) continue;
    if (filters.kinds && !filters.kinds.includes(issue.kind)) continue;
    const state = displayState(issue, data.masks);
    addToTally(tally, issue, state);
    addToTally(totals, issue, state);
    if (state === 'open') byKind[issue.kind][issue.severity] += 1;
  }
  return {
    updatedAt: data.lastSuccess?.finishedAt ?? null,
    totals,
    byKind,
    projects: [...projects.values()].map((p) => ({
      id: p.id,
      name: p.name,
      orgSlug: p.orgSlug,
      orgName: p.orgName,
      repo: p.repo,
      azureProject: p.azureProject,
      targetFile: p.targetFile,
      branch: p.branch,
      type: p.type,
      kind: p.kind,
      category: p.category,
      url: p.url,
      lastSeenAt: p.lastSeenAt,
      ...(perProject.get(p.id) ?? emptyTally()),
    })),
  };
}

// ---------------------------------------------------------------------------
// Perimetre : poles (orgs) > projets Azure > repos, pour les selecteurs de l'onglet
// ---------------------------------------------------------------------------

export interface RepoScope {
  repo: string;
  /** Nom court ("Web.App"). */
  name: string;
  projects: number;
  openTotal: number;
  open: SeverityCounts;
}

export interface AzureProjectScope {
  name: string;
  repos: RepoScope[];
}

export interface OrgScope {
  slug: string;
  name: string;
  projects: number;
  openTotal: number;
  open: SeverityCounts;
  azureProjects: AzureProjectScope[];
}

/** Arbre des poles et repos (categories et familles filtrees, sans filtre de pole/repo). */
export function buildScope(data: Dataset, filters: Pick<Filters, 'categories' | 'kinds'>): OrgScope[] {
  const projects = projectFilter(data.projects, { categories: filters.categories, orgs: null, repos: null, projectIds: null });
  const repoTally = new Map<string, RepoScope>();
  const repoOrg = new Map<string, { slug: string; name: string; azureProject: string }>();
  for (const p of projects.values()) {
    const key = `${p.orgSlug}\u0000${p.repo}`;
    const entry = repoTally.get(key) ?? { repo: p.repo, name: p.repo.slice(p.repo.indexOf('/') + 1), projects: 0, openTotal: 0, open: emptyCounts() };
    entry.projects += 1;
    repoTally.set(key, entry);
    repoOrg.set(key, { slug: p.orgSlug, name: p.orgName, azureProject: p.azureProject });
  }
  for (const issue of data.issues) {
    const p = projects.get(issue.projectId);
    if (!p || (filters.kinds && !filters.kinds.includes(issue.kind))) continue;
    if (displayState(issue, data.masks) !== 'open') continue;
    const entry = repoTally.get(`${p.orgSlug}\u0000${p.repo}`);
    if (!entry) continue;
    entry.openTotal += 1;
    entry.open[issue.severity] += 1;
  }
  const orgs = new Map<string, OrgScope>();
  for (const [key, repo] of repoTally) {
    const meta = repoOrg.get(key);
    if (!meta) continue;
    const org = orgs.get(meta.slug) ?? { slug: meta.slug, name: meta.name || meta.slug, projects: 0, openTotal: 0, open: emptyCounts(), azureProjects: [] };
    org.projects += repo.projects;
    org.openTotal += repo.openTotal;
    for (const sev of SEVERITIES) org.open[sev] += repo.open[sev];
    let azure = org.azureProjects.find((a) => a.name === meta.azureProject);
    if (!azure) {
      azure = { name: meta.azureProject, repos: [] };
      org.azureProjects.push(azure);
    }
    azure.repos.push(repo);
    orgs.set(meta.slug, org);
  }
  const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name);
  return [...orgs.values()].sort(byName).map((org) => ({
    ...org,
    azureProjects: org.azureProjects.sort(byName).map((a) => ({ ...a, repos: a.repos.sort(byName) })),
  }));
}

// ---------------------------------------------------------------------------
// Liste des issues
// ---------------------------------------------------------------------------

export interface IssueView extends StoredIssue {
  displayState: DisplayState;
  projectName: string;
  orgSlug: string;
  orgName: string;
  repo: string;
  targetFile: string;
  category: ProjectCategory;
  mask: MaskRow | null;
}

export interface IssuePage {
  total: number;
  offset: number;
  limit: number;
  items: IssueView[];
}

function matchesText(issue: StoredIssue, q: string): boolean {
  return [issue.title, issue.key, issue.packageName, issue.file, ...issue.cves, ...issue.cwes].some((v) => v?.toLowerCase().includes(q));
}

export function listIssues(data: Dataset, filters: Filters): IssuePage {
  const projects = projectFilter(data.projects, filters);
  const rows: IssueView[] = [];
  for (const issue of data.issues) {
    const project = projects.get(issue.projectId);
    if (!project) continue;
    const state = displayState(issue, data.masks);
    if (!filters.states.includes(state)) continue;
    if (filters.kinds && !filters.kinds.includes(issue.kind)) continue;
    if (filters.severities && !filters.severities.includes(issue.severity)) continue;
    if (filters.fixable !== null && issue.fixable !== filters.fixable) continue;
    if (filters.discoveredSince && issue.createdAt < filters.discoveredSince) continue;
    if (filters.q && !matchesText(issue, filters.q)) continue;
    rows.push({
      ...issue,
      displayState: state,
      projectName: project.name,
      orgSlug: project.orgSlug,
      orgName: project.orgName,
      repo: project.repo,
      targetFile: project.targetFile,
      category: project.category,
      mask: data.masks.get(issue.id) ?? null,
    });
  }
  const sorters: Record<IssueSort, (a: IssueView, b: IssueView) => number> = {
    priority: comparePriority,
    discovered: (a, b) => b.createdAt.localeCompare(a.createdAt) || comparePriority(a, b),
    updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt) || comparePriority(a, b),
    project: (a, b) => a.projectName.localeCompare(b.projectName) || comparePriority(a, b),
  };
  rows.sort(sorters[filters.sort]);
  return { total: rows.length, offset: filters.offset, limit: filters.limit, items: rows.slice(filters.offset, filters.offset + filters.limit) };
}

/** Top des issues ouvertes critiques puis hautes, par priorite. */
export function topIssues(data: Dataset, filters: ScopeFilters & Pick<Filters, 'kinds'>, limit: number): IssueView[] {
  return listIssues(data, {
    ...filters,
    severities: ['critical', 'high'],
    states: ['open'],
    fixable: null,
    q: null,
    discoveredSince: null,
    sort: 'priority',
    limit,
    offset: 0,
  }).items;
}

// ---------------------------------------------------------------------------
// Tendances
// ---------------------------------------------------------------------------

export interface TrendPoint {
  /** Jour (Europe/Paris) au format AAAA-MM-JJ ; une valeur par jour : la derniere collecte du jour. */
  date: string;
  at: string;
  /** Null pour un point reconstitue. */
  snapshotId: number | null;
  /** Vrai avant la premiere collecte : recalcule a partir des dates Snyk des issues. */
  reconstructed: boolean;
  open: SeverityCounts;
  openTotal: number;
  fixableOpen: number;
  ignored: number;
  resolved: number;
}

export interface ActivityPoint {
  date: string;
  new: number;
  reopened: number;
  resolved: number;
  reconstructed: boolean;
}

export interface Trend {
  from: string;
  days: number;
  /** Premier jour mesure par une vraie collecte (null si aucune). */
  firstCollectedDate: string | null;
  points: TrendPoint[];
  activity: ActivityPoint[];
}

const PARIS_DAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });

export function parisDay(iso: string): string {
  return PARIS_DAY.format(new Date(iso));
}

/** Jours (AAAA-MM-JJ) de `from` a `to` inclus. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const cursor = new Date(`${from}T12:00:00Z`);
  const end = new Date(`${to}T12:00:00Z`);
  while (cursor <= end) {
    out.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

/** Etat d'une issue au jour `date` d'apres ses dates Snyk (creation, resolution). */
function addReconstructed(point: TrendPoint, issue: StoredIssue, date: string): void {
  if (parisDay(issue.createdAt) > date) return;
  if (issue.resolvedAt && parisDay(issue.resolvedAt) <= date) {
    point.resolved += 1;
  } else if (issue.state === 'ignored') {
    point.ignored += 1;
  } else {
    point.open[issue.severity] += 1;
    point.openTotal += 1;
    if (issue.fixable) point.fixableOpen += 1;
  }
}

function emptyPoint(date: string, at: string, snapshotId: number | null, reconstructed: boolean): TrendPoint {
  return { date, at, snapshotId, reconstructed, open: emptyCounts(), openTotal: 0, fixableOpen: 0, ignored: 0, resolved: 0 };
}

/**
 * Courbes par jour.
 * - A partir de la premiere collecte : compteurs reels enregistres a chaque collecte (etat Snyk au
 *   moment de la collecte ; le masquage local n'est pas historise).
 * - Avant : reconstitution a partir des dates Snyk de chaque issue connue (decouverte `createdAt`,
 *   resolution `resolvedAt`). Exacte pour ouvertes / resolues ; les issues ignorees aujourd'hui
 *   sont comptees ignorees sur toute leur vie (Snyk ne donne pas la date d'ignore), et la severite
 *   est la severite actuelle.
 * - Un projet entre dans le perimetre apres la premiere collecte (nouvelle org, repo importe) est
 *   reconstitue de la meme facon jusqu'a sa propre premiere collecte : pas de marche d'escalier.
 */
export function buildTrend(
  counts: (CountRow & { at: string })[],
  events: StoredEvent[],
  projects: StoredProject[],
  issues: StoredIssue[],
  filters: ScopeFilters & Pick<Filters, 'kinds'>,
  range: { from: string; days: number; now: string; firstCollectedAt?: string | null },
): Trend {
  const allowed = projectFilter(projects, filters);
  const keep = (projectId: string, kind: IssueKind) => allowed.has(projectId) && (!filters.kinds || filters.kinds.includes(kind));
  const fromDay = parisDay(range.from);
  const firstDayOf = new Map([...allowed.values()].map((p) => [p.id, parisDay(p.firstSeenAt)]));
  const kept = issues.filter((i) => keep(i.projectId, i.kind));

  // --- Collectes reelles : derniere collecte de chaque jour
  const lastOfDay = new Map<string, { snapshotId: number; at: string }>();
  for (const row of counts) {
    const day = parisDay(row.at);
    const current = lastOfDay.get(day);
    if (!current || row.snapshotId > current.snapshotId) lastOfDay.set(day, { snapshotId: row.snapshotId, at: row.at });
  }
  const real = new Map<number, TrendPoint>();
  for (const [date, { snapshotId, at }] of lastOfDay) real.set(snapshotId, emptyPoint(date, at, snapshotId, false));
  for (const row of counts) {
    const point = real.get(row.snapshotId);
    if (!point || !keep(row.projectId, row.kind)) continue;
    if (row.state === 'open') {
      point.open[row.severity] += row.count;
      point.openTotal += row.count;
      if (row.fixable) point.fixableOpen += row.count;
    } else {
      point[row.state] += row.count;
    }
  }
  const realPoints = [...real.values()].sort((a, b) => a.date.localeCompare(b.date));
  // Projets pas encore collectes ce jour-la : reconstitues.
  for (const point of realPoints) {
    for (const issue of kept) {
      if ((firstDayOf.get(issue.projectId) ?? '') > point.date) addReconstructed(point, issue, point.date);
    }
  }
  // Premiere collecte de TOUT l'historique (pas seulement de la fenetre demandee).
  const firstCollectedDate = range.firstCollectedAt ? parisDay(range.firstCollectedAt) : (realPoints[0]?.date ?? null);

  // --- Reconstitution des jours anterieurs a la premiere collecte
  const reconstructed: TrendPoint[] = [];
  const earliest = kept.reduce<string | null>((min, i) => (min === null || i.createdAt < min ? i.createdAt : min), null);
  const lastReconstructedDay = firstCollectedDate
    ? new Date(Date.parse(`${firstCollectedDate}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
    : parisDay(range.now);
  if (earliest) {
    const start = [fromDay, parisDay(earliest)].sort()[1] ?? fromDay;
    for (const date of start <= lastReconstructedDay ? daysBetween(start, lastReconstructedDay) : []) {
      const point = emptyPoint(date, `${date}T23:59:59.999Z`, null, true);
      for (const issue of kept) addReconstructed(point, issue, date);
      reconstructed.push(point);
    }
  }

  // --- Activite : evenements des collectes, et dates Snyk jusqu'a la premiere collecte incluse
  // (la collecte de reference n'emet pas d'evenement "new").
  const activity = new Map<string, ActivityPoint>();
  const bump = (date: string, type: 'new' | 'reopened' | 'resolved', reconstructedDay: boolean) => {
    if (date < fromDay) return;
    const day = activity.get(date) ?? { date, new: 0, reopened: 0, resolved: 0, reconstructed: reconstructedDay };
    day[type] += 1;
    activity.set(date, day);
  };
  const reconstructUntil = firstCollectedDate ?? parisDay(range.now);
  // Jusqu'a la premiere collecte du projet (s'il est arrive apres la premiere collecte globale).
  const untilFor = (projectId: string) => [reconstructUntil, firstDayOf.get(projectId) ?? ''].sort()[1] ?? reconstructUntil;
  for (const issue of kept) {
    const until = untilFor(issue.projectId);
    const created = parisDay(issue.createdAt);
    if (created <= until) bump(created, 'new', true);
    if (issue.resolvedAt) {
      const resolved = parisDay(issue.resolvedAt);
      if (resolved <= until) bump(resolved, 'resolved', true);
    }
  }
  for (const event of events) {
    if (event.type !== 'new' && event.type !== 'reopened' && event.type !== 'resolved') continue;
    if (!allowed.has(event.projectId)) continue;
    const date = parisDay(event.at);
    if (date <= untilFor(event.projectId) && event.type !== 'reopened') continue; // deja compte par les dates Snyk
    bump(date, event.type, false);
  }

  return {
    from: range.from,
    days: range.days,
    firstCollectedDate,
    points: [...reconstructed, ...realPoints.filter((p) => p.date >= fromDay)],
    activity: [...activity.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
}

// ---------------------------------------------------------------------------
// Journal des changements
// ---------------------------------------------------------------------------

export interface EventView extends StoredEvent {
  title: string | null;
  severity: Severity | null;
  projectName: string | null;
  url: string | null;
}

export function listEvents(events: StoredEvent[], data: Dataset, filters: ScopeFilters & { types: IssueEventType[] | null }): EventView[] {
  const projects = projectFilter(data.projects, filters);
  const issues = new Map(data.issues.map((i) => [i.id, i]));
  return events
    .filter((e) => projects.has(e.projectId) && (!filters.types || filters.types.includes(e.type)))
    .map((e) => {
      const issue = issues.get(e.issueId);
      return {
        ...e,
        title: issue?.title ?? null,
        severity: issue?.severity ?? null,
        projectName: projects.get(e.projectId)?.name ?? null,
        url: issue?.url ?? null,
      };
    });
}

// ---------------------------------------------------------------------------
// Masquage : validation des saisies
// ---------------------------------------------------------------------------

export interface MaskInput {
  kind: MaskKind;
  reason: string;
  author: string;
  expiresAt: string | null;
}

export function parseMaskInput(body: unknown, now: string): MaskInput {
  if (typeof body !== 'object' || body === null) throw new QueryError('Corps JSON attendu');
  const b = body as Record<string, unknown>;
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  const author = typeof b.author === 'string' ? b.author.trim() : '';
  if (!reason) throw new QueryError('Le motif est obligatoire');
  if (reason.length > 500) throw new QueryError('Motif trop long (500 caracteres max)');
  if (!author) throw new QueryError("L'auteur est obligatoire");
  if (author.length > 80) throw new QueryError('Auteur trop long (80 caracteres max)');
  let expiresAt: string | null = null;
  if (b.expiresAt !== undefined && b.expiresAt !== null && b.expiresAt !== '') {
    if (typeof b.expiresAt !== 'string' || Number.isNaN(Date.parse(b.expiresAt))) throw new QueryError("Date d'expiration invalide");
    expiresAt = new Date(b.expiresAt).toISOString();
    if (expiresAt <= now) throw new QueryError("La date d'expiration doit etre dans le futur");
  }
  const kind = b.kind === undefined || b.kind === null || b.kind === '' ? 'accepted' : b.kind;
  if (kind !== 'accepted' && kind !== 'awaiting_fix') throw new QueryError('Type de masque inconnu (attendu : accepted ou awaiting_fix)');
  return { kind, reason, author, expiresAt };
}
