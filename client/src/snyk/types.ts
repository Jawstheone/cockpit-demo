/** Reponses des routes /api/snyk/* (miroir de server/snyk/queries.ts et service.ts). */

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type IssueKind = 'sca' | 'code' | 'license' | 'iac' | 'other';
export type ProjectKind = 'sca' | 'code' | 'container' | 'iac';
export type ProjectCategory = 'runtime' | 'tooling' | 'excluded';
export type DisplayState = 'open' | 'masked' | 'ignored' | 'resolved';
export type SeverityCounts = Record<Severity, number>;

export interface SnapshotRow {
  id: number;
  startedAt: string;
  finishedAt: string | null;
  trigger: string;
  status: 'running' | 'ok' | 'error';
  error: string | null;
  durationMs: number | null;
  projects: number | null;
  issues: number | null;
  events: number | null;
  baseline: boolean;
}

export interface SnykStatus {
  configured: boolean;
  problem: string | null;
  collecting: boolean;
  intervalMinutes: number;
  nextRunAt: string | null;
  lastSnapshot: SnapshotRow | null;
  lastSuccess: SnapshotRow | null;
  cronEnabled: boolean;
  teamsEnabled: boolean;
  webhookEnabled: boolean;
  lastAlert: AlertRow | null;
  token: { mode: 'oauth' | 'token' | null; scope: 'group' | 'org' | null; expiresAt: string | null; problem: string | null; rejected: boolean };
}

export interface AlertRow {
  id: number;
  issueId: string;
  snapshotId: number | null;
  createdAt: string;
  kind: 'new' | 'fix_available';
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'dropped';
  attempts: number;
  sentAt: string | null;
  error: string | null;
}

export interface Tally {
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
  kind: ProjectKind;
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

export type MaskKind = 'accepted' | 'awaiting_fix';

export interface MaskRow {
  id: number;
  issueId: string;
  kind: MaskKind;
  reason: string;
  author: string;
  createdAt: string;
  expiresAt: string | null;
  removedAt: string | null;
  removedBy: string | null;
}

export interface IssueView {
  id: string;
  key: string;
  projectId: string;
  title: string;
  severity: Severity;
  kind: IssueKind;
  snykType: string;
  state: 'open' | 'ignored' | 'resolved';
  displayState: DisplayState;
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
  exploit: string | null;
  riskScore: number | null;
  url: string;
  firstSeenAt: string;
  lastSeenAt: string;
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

export interface TrendPoint {
  date: string;
  at: string;
  snapshotId: number | null;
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
  firstCollectedDate: string | null;
  points: TrendPoint[];
  activity: ActivityPoint[];
}

export type EventType = 'new' | 'reopened' | 'resolved' | 'ignored' | 'unignored' | 'severity_changed' | 'gone';

export interface EventView {
  id: number;
  snapshotId: number;
  at: string;
  type: EventType;
  issueId: string;
  projectId: string;
  from: string | null;
  to: string | null;
  title: string | null;
  severity: Severity | null;
  projectName: string | null;
  url: string | null;
}

export interface CollectResult {
  snapshotId: number;
  baseline: boolean;
  orgs: { id: string; slug: string; name: string }[];
  newRepos: string[];
  projects: number;
  issues: number;
  durationMs: number;
  events: Record<EventType, number>;
  alerts: { id: string; title: string; severity: Severity; projectId: string; url: string }[];
}

/** Filtres envoyes en query string (listes separees par des virgules). */
export interface SnykQuery {
  category?: ProjectCategory[];
  /** Poles : slugs d'org. */
  org?: string[];
  repo?: string[];
  project?: string[];
  kind?: IssueKind[];
  severity?: Severity[];
  state?: DisplayState[];
  fixable?: boolean;
  q?: string;
  since?: string;
  sort?: 'priority' | 'discovered' | 'updated' | 'project';
  limit?: number;
  offset?: number;
  days?: number;
}

/** GET /api/snyk/scope : poles > projets Azure > repos. */
export interface RepoScope {
  repo: string;
  name: string;
  projects: number;
  openTotal: number;
  open: SeverityCounts;
}

export interface OrgScope {
  slug: string;
  name: string;
  projects: number;
  openTotal: number;
  open: SeverityCounts;
  azureProjects: { name: string; repos: RepoScope[] }[];
}

/** GET /api/snyk/prompt?repo=... */
export interface RemediationPrompt {
  filename: string;
  text: string;
  repo: string;
  orgName: string;
  projects: number;
  open: number;
  masked: number;
  truncated: number;
}
