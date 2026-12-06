/**
 * Stockage SQLite (node:sqlite, integre a Node 22, aucune dependance) des collectes Snyk.
 *
 * On ne copie pas les ~1 000 issues a chaque collecte (12 par jour) : la base garde
 * - issues / projects : le dernier etat connu, avec premiere et derniere vue ;
 * - issue_events      : les changements detectes (nouvelle, resolue, reintroduite...) ;
 * - snapshot_counts   : les compteurs agreges de chaque collecte, pour les tendances ;
 * - snapshots         : le journal des collectes (declencheur, duree, erreur).
 * Avec la retention (400 jours par defaut), la base reste de l'ordre de quelques dizaines de Mo.
 */
import fs from 'node:fs';
import path from 'node:path';
import { constants, DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { IssueEvent, KnownIssue } from './diff.ts';
import type { IssueKind, IssueState, NormalizedIssue, NormalizedProject, ProjectKind } from './normalize.ts';
import type { ProjectCategory } from './settings.ts';
import type { Severity } from './types.ts';

export type SnapshotTrigger = 'startup' | 'schedule' | 'manual' | 'cli' | 'cron' | 'webhook';
export type SnapshotStatus = 'running' | 'ok' | 'error';

export interface SnapshotRow {
  id: number;
  startedAt: string;
  finishedAt: string | null;
  trigger: SnapshotTrigger;
  status: SnapshotStatus;
  error: string | null;
  durationMs: number | null;
  projects: number | null;
  issues: number | null;
  events: number | null;
  baseline: boolean;
}

export interface CountRow {
  snapshotId: number;
  projectId: string;
  kind: IssueKind;
  severity: Severity;
  state: IssueState;
  fixable: boolean;
  count: number;
}

export interface StoredIssue extends NormalizedIssue {
  firstSeenAt: string;
  lastSeenAt: string;
  gone: boolean;
}

export interface StoredProject extends NormalizedProject {
  firstSeenAt: string;
  lastSeenAt: string;
  gone: boolean;
}

export interface StoredEvent extends IssueEvent {
  id: number;
  snapshotId: number;
  at: string;
}

const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS snapshots (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  trigger     TEXT NOT NULL,
  status      TEXT NOT NULL,
  error       TEXT,
  duration_ms INTEGER,
  projects    INTEGER,
  issues      INTEGER,
  events      INTEGER,
  baseline    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS projects (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  org_id        TEXT NOT NULL DEFAULT '',
  org_slug      TEXT NOT NULL DEFAULT '',
  org_name      TEXT NOT NULL DEFAULT '',
  repo          TEXT NOT NULL,
  azure_project TEXT NOT NULL DEFAULT '',
  target_file   TEXT NOT NULL,
  branch        TEXT,
  type          TEXT NOT NULL,
  kind          TEXT NOT NULL,
  category      TEXT NOT NULL,
  status        TEXT NOT NULL,
  url           TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  gone          INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS issues (
  id              TEXT PRIMARY KEY,
  key             TEXT NOT NULL,
  project_id      TEXT NOT NULL,
  title           TEXT NOT NULL,
  severity        TEXT NOT NULL,
  kind            TEXT NOT NULL,
  snyk_type       TEXT NOT NULL,
  state           TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  resolved_at     TEXT,
  fixable         INTEGER NOT NULL,
  package_name    TEXT,
  package_version TEXT,
  file            TEXT,
  line            INTEGER,
  cves            TEXT NOT NULL,
  cwes            TEXT NOT NULL,
  exploit         TEXT,
  risk_score      INTEGER,
  url             TEXT NOT NULL,
  first_seen_at   TEXT NOT NULL,
  last_seen_at    TEXT NOT NULL,
  gone            INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS issues_project ON issues (project_id);
CREATE INDEX IF NOT EXISTS issues_state_severity ON issues (state, severity);

CREATE TABLE IF NOT EXISTS issue_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_id INTEGER NOT NULL REFERENCES snapshots (id) ON DELETE CASCADE,
  at          TEXT NOT NULL,
  type        TEXT NOT NULL,
  issue_id    TEXT NOT NULL,
  project_id  TEXT NOT NULL,
  from_value  TEXT,
  to_value    TEXT
);
CREATE INDEX IF NOT EXISTS issue_events_at ON issue_events (at);
CREATE INDEX IF NOT EXISTS issue_events_issue ON issue_events (issue_id);

CREATE TABLE IF NOT EXISTS snapshot_counts (
  snapshot_id INTEGER NOT NULL REFERENCES snapshots (id) ON DELETE CASCADE,
  project_id  TEXT NOT NULL,
  kind        TEXT NOT NULL,
  severity    TEXT NOT NULL,
  state       TEXT NOT NULL,
  fixable     INTEGER NOT NULL,
  count       INTEGER NOT NULL,
  PRIMARY KEY (snapshot_id, project_id, kind, severity, state, fixable)
);

-- Masquage local (dans l'outil seulement, Snyk n'est pas modifie). Historise : une levee
-- renseigne removed_at au lieu de supprimer la ligne.
CREATE TABLE IF NOT EXISTS masks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id    TEXT NOT NULL,
  reason      TEXT NOT NULL,
  author      TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  expires_at  TEXT,
  removed_at  TEXT,
  removed_by  TEXT
);
CREATE INDEX IF NOT EXISTS masks_issue ON masks (issue_id);

-- File d'alertes Teams : une ligne par issue a signaler ; un echec est retente aux collectes suivantes.
CREATE TABLE IF NOT EXISTS alerts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id    TEXT NOT NULL,
  snapshot_id INTEGER,
  created_at  TEXT NOT NULL,
  status      TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  sent_at     TEXT,
  error       TEXT
);
CREATE INDEX IF NOT EXISTS alerts_status ON alerts (status);
`;

/** sending : reservee par un envoi en cours (evite qu'un autre envoi, ou un autre processus, la poste aussi). */
export type AlertStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'dropped';

/** new : nouvelle issue critique/haute ; fix_available : correctif apparu pour une issue en attente. */
export type AlertKind = 'new' | 'fix_available';

export interface AlertRow {
  id: number;
  issueId: string;
  kind: AlertKind;
  snapshotId: number | null;
  createdAt: string;
  status: AlertStatus;
  attempts: number;
  sentAt: string | null;
  error: string | null;
}

/** accepted : risque accepte ; awaiting_fix : pas de correctif, a demasquer (et signaler) des qu'il sort. */
export type MaskKind = 'accepted' | 'awaiting_fix';

/** Auteur des levees automatiques de masque. */
export const AUTO_UNMASK_AUTHOR = 'Cockpit (correctif disponible)';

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

type Row = Record<string, SQLInputValue>;

function text(row: Row, key: string): string {
  const value = row[key];
  return typeof value === 'string' ? value : String(value ?? '');
}
function textOrNull(row: Row, key: string): string | null {
  const value = row[key];
  return value === null || value === undefined ? null : String(value);
}
function intOrNull(row: Row, key: string): number | null {
  const value = row[key];
  return value === null || value === undefined ? null : Number(value);
}
function bool(row: Row, key: string): boolean {
  return Number(row[key]) === 1;
}
function jsonList(row: Row, key: string): string[] {
  try {
    const parsed: unknown = JSON.parse(text(row, key));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/** Vrai si un processus de ce pid existe (la base est locale : serveur et CLI tournent sur la meme machine). */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM : le processus existe mais appartient a un autre utilisateur.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class SnykStore {
  readonly file: string;
  readonly #db: DatabaseSync;

  /** `file` : chemin du fichier SQLite, ou ':memory:' pour les tests. */
  constructor(file: string) {
    this.file = file;
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.#db = new DatabaseSync(file);
    // WAL : le serveur et le script CLI peuvent lire pendant qu'une collecte ecrit.
    this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000; PRAGMA foreign_keys = ON;');
    this.#db.exec(SCHEMA);
    this.#migrate();
    this.#db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run('schema_version', String(SCHEMA_VERSION));
  }

  /** Colonnes ajoutees apres coup sur une base existante. */
  #migrate(): void {
    const columns = (this.#db.prepare('PRAGMA table_info(alerts)').all() as Row[]).map((row) => text(row, 'name'));
    if (!columns.includes('claimed_at')) this.#db.exec('ALTER TABLE alerts ADD COLUMN claimed_at TEXT');
    const snapshotColumns = (this.#db.prepare('PRAGMA table_info(snapshots)').all() as Row[]).map((row) => text(row, 'name'));
    if (!snapshotColumns.includes('pid')) this.#db.exec('ALTER TABLE snapshots ADD COLUMN pid INTEGER');
    const maskColumns = (this.#db.prepare('PRAGMA table_info(masks)').all() as Row[]).map((row) => text(row, 'name'));
    if (!maskColumns.includes('kind')) this.#db.exec("ALTER TABLE masks ADD COLUMN kind TEXT NOT NULL DEFAULT 'accepted'");
    if (!columns.includes('kind')) this.#db.exec("ALTER TABLE alerts ADD COLUMN kind TEXT NOT NULL DEFAULT 'new'");
    // Multi-orgs (poles) : org et projet Azure de chaque projet. Les projets existants sont completes
    // a la collecte suivante ; le projet Azure se deduit deja du repo.
    const projectColumns = (this.#db.prepare('PRAGMA table_info(projects)').all() as Row[]).map((row) => text(row, 'name'));
    for (const column of ['org_id', 'org_slug', 'org_name', 'azure_project']) {
      if (!projectColumns.includes(column)) this.#db.exec(`ALTER TABLE projects ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
    }
    this.#db.exec("UPDATE projects SET azure_project = substr(repo, 1, instr(repo, '/') - 1) WHERE azure_project = '' AND instr(repo, '/') > 1");
  }

  close(): void {
    this.#db.close();
  }

  /**
   * Enregistre les ecritures faites par `fn` sous forme de changeset SQLite (extension session), pour
   * les rejouer d'un coup sur une autre base : la demo remplit ainsi chaque base de visiteur sans
   * refaire les 91 collectes. https://nodejs.org/api/sqlite.html#databasecreatesessionoptions
   */
  captureChangeset(fn: () => void): Uint8Array {
    const session = this.#db.createSession();
    try {
      fn();
      return session.changeset();
    } finally {
      session.close();
    }
  }

  /** Rejoue un changeset de captureChangeset, en une transaction. Erreur au moindre conflit. */
  applyChangeset(changeset: Uint8Array): void {
    this.#transaction(() => {
      const applied = this.#db.applyChangeset(changeset, { onConflict: () => constants.SQLITE_CHANGESET_ABORT });
      if (!applied) throw new Error('Changeset SQLite non applique');
    });
  }

  #transaction<T>(fn: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // Snapshots
  // -------------------------------------------------------------------------

  /** Une collecte restee "running" depuis plus de `staleMs` a ete interrompue (arret du serveur). */
  markStaleRunning(now: string, staleMs = 15 * 60_000): number {
    const limit = new Date(Date.parse(now) - staleMs).toISOString();
    const result = this.#db
      .prepare("UPDATE snapshots SET status = 'error', error = 'Collecte interrompue (serveur arrete ?)', finished_at = ? WHERE status = 'running' AND started_at < ?")
      .run(now, limit);
    return Number(result.changes);
  }

  /**
   * Ouvre une collecte, sauf si une autre tourne deja (meme dans un autre processus : serveur et
   * `npm run snyk:collect` partagent la base). Verification et insertion dans la meme transaction.
   * Null si une collecte recente est deja "running".
   */
  startSnapshot(
    trigger: SnapshotTrigger,
    startedAt: string,
    options: { staleMs?: number; pid?: number; isAlive?: (pid: number) => boolean } = {},
  ): number | null {
    const { staleMs = 15 * 60_000, pid: owner = process.pid, isAlive = pidAlive } = options;
    return this.#transaction(() => {
      this.markStaleRunning(startedAt, staleMs);
      // Collecte "running" dont le processus n'existe plus (serveur redemarre en pleine collecte,
      // node --watch, deploiement) : interrompue, sans attendre le delai de peremption.
      const running = this.#db.prepare("SELECT id, pid FROM snapshots WHERE status = 'running'").all() as Row[];
      const interrupt = this.#db.prepare("UPDATE snapshots SET status = 'error', error = 'Collecte interrompue (processus arrete)', finished_at = ? WHERE id = ?");
      let busy = false;
      for (const row of running) {
        const pid = intOrNull(row, 'pid');
        // Notre propre pid : une ancienne instance (pid recycle) ; la collecte en cours de CE processus
        // est deja protegee par le verrou de collect.ts.
        if (pid === null || pid === owner || !isAlive(pid)) interrupt.run(startedAt, Number(row.id));
        else busy = true;
      }
      if (busy) return null;
      const result = this.#db.prepare("INSERT INTO snapshots (started_at, trigger, status, pid) VALUES (?, ?, 'running', ?)").run(startedAt, trigger, owner);
      return Number(result.lastInsertRowid);
    });
  }

  /** Date de la toute premiere collecte reussie (debut des donnees reelles des tendances). */
  firstSuccessAt(): string | null {
    const row = this.#db.prepare("SELECT MIN(finished_at) AS at FROM snapshots WHERE status = 'ok'").get() as Row | undefined;
    return row ? textOrNull(row, 'at') : null;
  }

  failSnapshot(id: number, finishedAt: string, error: string): void {
    this.#db
      .prepare("UPDATE snapshots SET status = 'error', error = ?, finished_at = ?, duration_ms = CAST((julianday(?) - julianday(started_at)) * 86400000 AS INTEGER) WHERE id = ?")
      .run(error, finishedAt, finishedAt, id);
  }

  /** Vrai si aucune collecte n'a encore reussi : la suivante sert de reference (pas d'evenement "new"). */
  isBaseline(): boolean {
    return !this.#db.prepare("SELECT 1 FROM snapshots WHERE status = 'ok' LIMIT 1").get();
  }

  knownIssues(): Map<string, KnownIssue> {
    const rows = this.#db.prepare('SELECT id, project_id, state, severity, gone FROM issues').all() as Row[];
    return new Map(
      rows.map((row) => [
        text(row, 'id'),
        { id: text(row, 'id'), projectId: text(row, 'project_id'), state: text(row, 'state') as IssueState, severity: text(row, 'severity') as Severity, gone: bool(row, 'gone') },
      ]),
    );
  }

  /**
   * Enregistre une collecte reussie en une transaction : etat courant, evenements, compteurs.
   * Les evenements sont calcules par l'appelant (diffIssues) sur `knownIssues()`.
   */
  saveCollection(input: {
    snapshotId: number;
    finishedAt: string;
    projects: NormalizedProject[];
    issues: NormalizedIssue[];
    events: IssueEvent[];
    baseline: boolean;
  }): void {
    const { snapshotId, finishedAt: at } = input;
    this.#transaction(() => {
      const upsertProject = this.#db.prepare(`
        INSERT INTO projects (id, name, org_id, org_slug, org_name, repo, azure_project, target_file, branch, type, kind, category, status, url,
          first_seen_at, last_seen_at, gone)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
        ON CONFLICT (id) DO UPDATE SET name = excluded.name, org_id = excluded.org_id, org_slug = excluded.org_slug,
          org_name = excluded.org_name, repo = excluded.repo, azure_project = excluded.azure_project, target_file = excluded.target_file,
          branch = excluded.branch, type = excluded.type, kind = excluded.kind, category = excluded.category,
          status = excluded.status, url = excluded.url, last_seen_at = excluded.last_seen_at, gone = 0`);
      for (const p of input.projects) {
        upsertProject.run(p.id, p.name, p.orgId, p.orgSlug, p.orgName, p.repo, p.azureProject, p.targetFile, p.branch, p.type, p.kind, p.category, p.status, p.url, at, at);
      }
      const projectIds = input.projects.map((p) => p.id);
      this.#db
        .prepare(`UPDATE projects SET gone = 1 WHERE id NOT IN (${projectIds.map(() => '?').join(',') || "''"})`)
        .run(...projectIds);

      const upsertIssue = this.#db.prepare(`
        INSERT INTO issues (id, key, project_id, title, severity, kind, snyk_type, state, created_at, updated_at, resolved_at, fixable,
          package_name, package_version, file, line, cves, cwes, exploit, risk_score, url, first_seen_at, last_seen_at, gone)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
        ON CONFLICT (id) DO UPDATE SET key = excluded.key, project_id = excluded.project_id, title = excluded.title,
          severity = excluded.severity, kind = excluded.kind, snyk_type = excluded.snyk_type, state = excluded.state,
          created_at = excluded.created_at, updated_at = excluded.updated_at, resolved_at = excluded.resolved_at,
          fixable = excluded.fixable, package_name = excluded.package_name, package_version = excluded.package_version,
          file = excluded.file, line = excluded.line, cves = excluded.cves, cwes = excluded.cwes, exploit = excluded.exploit,
          risk_score = excluded.risk_score, url = excluded.url, last_seen_at = excluded.last_seen_at, gone = 0`);
      for (const i of input.issues) {
        upsertIssue.run(
          i.id, i.key, i.projectId, i.title, i.severity, i.kind, i.snykType, i.state, i.createdAt, i.updatedAt, i.resolvedAt,
          i.fixable ? 1 : 0, i.packageName, i.packageVersion, i.file, i.line, JSON.stringify(i.cves), JSON.stringify(i.cwes),
          i.exploit, i.riskScore, i.url, at, at,
        );
      }
      const markGone = this.#db.prepare('UPDATE issues SET gone = 1 WHERE id = ?');
      const insertEvent = this.#db.prepare(
        'INSERT INTO issue_events (snapshot_id, at, type, issue_id, project_id, from_value, to_value) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      for (const e of input.events) {
        if (e.type === 'gone') markGone.run(e.issueId);
        insertEvent.run(snapshotId, at, e.type, e.issueId, e.projectId, e.from, e.to);
      }

      const insertCount = this.#db.prepare(
        'INSERT INTO snapshot_counts (snapshot_id, project_id, kind, severity, state, fixable, count) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      const counts = new Map<string, { projectId: string; kind: string; severity: string; state: string; fixable: number; count: number }>();
      for (const i of input.issues) {
        const fixable = i.fixable ? 1 : 0;
        const key = [i.projectId, i.kind, i.severity, i.state, fixable].join('|');
        const entry = counts.get(key) ?? { projectId: i.projectId, kind: i.kind, severity: i.severity, state: i.state, fixable, count: 0 };
        entry.count += 1;
        counts.set(key, entry);
      }
      for (const c of counts.values()) insertCount.run(snapshotId, c.projectId, c.kind, c.severity, c.state, c.fixable, c.count);

      this.#db
        .prepare(`UPDATE snapshots SET status = 'ok', finished_at = ?, projects = ?, issues = ?, events = ?, baseline = ?,
          duration_ms = CAST((julianday(?) - julianday(started_at)) * 86400000 AS INTEGER) WHERE id = ?`)
        .run(at, input.projects.length, input.issues.length, input.events.length, input.baseline ? 1 : 0, at, snapshotId);
    });
  }

  /** Supprime snapshots (et par cascade leurs compteurs et evenements) plus vieux que la retention. */
  prune(now: string, retentionDays: number): number {
    const limit = new Date(Date.parse(now) - retentionDays * 86_400_000).toISOString();
    const result = this.#db.prepare('DELETE FROM snapshots WHERE started_at < ?').run(limit);
    return Number(result.changes);
  }

  // -------------------------------------------------------------------------
  // Lecture
  // -------------------------------------------------------------------------

  #snapshot(row: Row): SnapshotRow {
    return {
      id: Number(row.id),
      startedAt: text(row, 'started_at'),
      finishedAt: textOrNull(row, 'finished_at'),
      trigger: text(row, 'trigger') as SnapshotTrigger,
      status: text(row, 'status') as SnapshotStatus,
      error: textOrNull(row, 'error'),
      durationMs: intOrNull(row, 'duration_ms'),
      projects: intOrNull(row, 'projects'),
      issues: intOrNull(row, 'issues'),
      events: intOrNull(row, 'events'),
      baseline: bool(row, 'baseline'),
    };
  }

  lastSnapshot(status?: SnapshotStatus): SnapshotRow | null {
    const row = (status
      ? this.#db.prepare('SELECT * FROM snapshots WHERE status = ? ORDER BY id DESC LIMIT 1').get(status)
      : this.#db.prepare('SELECT * FROM snapshots ORDER BY id DESC LIMIT 1').get()) as Row | undefined;
    return row ? this.#snapshot(row) : null;
  }

  snapshots(limit = 50): SnapshotRow[] {
    return (this.#db.prepare('SELECT * FROM snapshots ORDER BY id DESC LIMIT ?').all(limit) as Row[]).map((row) => this.#snapshot(row));
  }

  projects(options: { includeGone?: boolean } = {}): StoredProject[] {
    const rows = this.#db.prepare(`SELECT * FROM projects ${options.includeGone ? '' : 'WHERE gone = 0'} ORDER BY name`).all() as Row[];
    return rows.map((row) => ({
      id: text(row, 'id'),
      name: text(row, 'name'),
      orgId: text(row, 'org_id'),
      orgSlug: text(row, 'org_slug'),
      orgName: text(row, 'org_name'),
      repo: text(row, 'repo'),
      azureProject: text(row, 'azure_project'),
      targetFile: text(row, 'target_file'),
      branch: textOrNull(row, 'branch'),
      type: text(row, 'type'),
      kind: text(row, 'kind') as ProjectKind,
      category: text(row, 'category') as ProjectCategory,
      status: text(row, 'status'),
      url: text(row, 'url'),
      firstSeenAt: text(row, 'first_seen_at'),
      lastSeenAt: text(row, 'last_seen_at'),
      gone: bool(row, 'gone'),
    }));
  }

  issues(options: { includeGone?: boolean } = {}): StoredIssue[] {
    const rows = this.#db.prepare(`SELECT * FROM issues ${options.includeGone ? '' : 'WHERE gone = 0'}`).all() as Row[];
    return rows.map((row) => ({
      id: text(row, 'id'),
      key: text(row, 'key'),
      projectId: text(row, 'project_id'),
      title: text(row, 'title'),
      severity: text(row, 'severity') as Severity,
      kind: text(row, 'kind') as IssueKind,
      snykType: text(row, 'snyk_type'),
      state: text(row, 'state') as IssueState,
      createdAt: text(row, 'created_at'),
      updatedAt: text(row, 'updated_at'),
      resolvedAt: textOrNull(row, 'resolved_at'),
      fixable: bool(row, 'fixable'),
      packageName: textOrNull(row, 'package_name'),
      packageVersion: textOrNull(row, 'package_version'),
      file: textOrNull(row, 'file'),
      line: intOrNull(row, 'line'),
      cves: jsonList(row, 'cves'),
      cwes: jsonList(row, 'cwes'),
      exploit: textOrNull(row, 'exploit'),
      riskScore: intOrNull(row, 'risk_score'),
      url: text(row, 'url'),
      firstSeenAt: text(row, 'first_seen_at'),
      lastSeenAt: text(row, 'last_seen_at'),
      gone: bool(row, 'gone'),
    }));
  }

  events(options: { since?: string; limit?: number } = {}): StoredEvent[] {
    const rows = this.#db
      .prepare('SELECT * FROM issue_events WHERE at >= ? ORDER BY id DESC LIMIT ?')
      .all(options.since ?? '', options.limit ?? 500) as Row[];
    return rows.map((row) => ({
      id: Number(row.id),
      snapshotId: Number(row.snapshot_id),
      at: text(row, 'at'),
      type: text(row, 'type') as IssueEvent['type'],
      issueId: text(row, 'issue_id'),
      projectId: text(row, 'project_id'),
      from: textOrNull(row, 'from_value'),
      to: textOrNull(row, 'to_value'),
    }));
  }

  // -------------------------------------------------------------------------
  // Masquage local
  // -------------------------------------------------------------------------

  #mask(row: Row): MaskRow {
    return {
      id: Number(row.id),
      issueId: text(row, 'issue_id'),
      kind: (text(row, 'kind') || 'accepted') as MaskKind,
      reason: text(row, 'reason'),
      author: text(row, 'author'),
      createdAt: text(row, 'created_at'),
      expiresAt: textOrNull(row, 'expires_at'),
      removedAt: textOrNull(row, 'removed_at'),
      removedBy: textOrNull(row, 'removed_by'),
    };
  }

  hasIssue(issueId: string): boolean {
    return Boolean(this.#db.prepare('SELECT 1 FROM issues WHERE id = ?').get(issueId));
  }

  /** Masques en vigueur a `now` (non leves, non expires), indexes par issue. */
  activeMasks(now: string): Map<string, MaskRow> {
    const rows = this.#db
      .prepare('SELECT * FROM masks WHERE removed_at IS NULL AND (expires_at IS NULL OR expires_at > ?) ORDER BY id')
      .all(now) as Row[];
    return new Map(rows.map((row) => [text(row, 'issue_id'), this.#mask(row)]));
  }

  /** Historique complet (y compris leves et expires), plus recent en premier. */
  maskHistory(issueId?: string): MaskRow[] {
    const rows = (issueId
      ? this.#db.prepare('SELECT * FROM masks WHERE issue_id = ? ORDER BY id DESC').all(issueId)
      : this.#db.prepare('SELECT * FROM masks ORDER BY id DESC').all()) as Row[];
    return rows.map((row) => this.#mask(row));
  }

  /** Remplace le masque en vigueur de l'issue s'il y en a un (une seule ligne active par issue). */
  addMask(input: { issueId: string; reason: string; author: string; createdAt: string; expiresAt: string | null; kind?: MaskKind }): MaskRow {
    return this.#transaction(() => {
      this.#db
        .prepare('UPDATE masks SET removed_at = ?, removed_by = ? WHERE issue_id = ? AND removed_at IS NULL')
        .run(input.createdAt, input.author, input.issueId);
      const result = this.#db
        .prepare('INSERT INTO masks (issue_id, kind, reason, author, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(input.issueId, input.kind ?? 'accepted', input.reason, input.author, input.createdAt, input.expiresAt);
      return this.#mask(this.#db.prepare('SELECT * FROM masks WHERE id = ?').get(Number(result.lastInsertRowid)) as Row);
    });
  }

  /**
   * Leve les masques "en attente d'un correctif" des issues devenues corrigeables (ou d'une liste
   * d'issues donnee) et renvoie les issues concernees.
   */
  releaseAwaitingFix(fixableIssueIds: Set<string>, at: string): string[] {
    const released: string[] = [];
    this.#transaction(() => {
      const rows = this.#db.prepare("SELECT issue_id FROM masks WHERE removed_at IS NULL AND kind = 'awaiting_fix'").all() as Row[];
      const release = this.#db.prepare('UPDATE masks SET removed_at = ?, removed_by = ? WHERE issue_id = ? AND removed_at IS NULL');
      for (const row of rows) {
        const id = text(row, 'issue_id');
        if (!fixableIssueIds.has(id)) continue;
        release.run(at, AUTO_UNMASK_AUTHOR, id);
        released.push(id);
      }
    });
    return released;
  }

  /** Leve le masque de l'issue. Faux s'il n'y en avait pas. */
  removeMask(issueId: string, removedBy: string, removedAt: string): boolean {
    const result = this.#db
      .prepare('UPDATE masks SET removed_at = ?, removed_by = ? WHERE issue_id = ? AND removed_at IS NULL')
      .run(removedAt, removedBy, issueId);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // File d'alertes
  // -------------------------------------------------------------------------

  #alert(row: Row): AlertRow {
    return {
      id: Number(row.id),
      issueId: text(row, 'issue_id'),
      kind: (text(row, 'kind') || 'new') as AlertKind,
      snapshotId: intOrNull(row, 'snapshot_id'),
      createdAt: text(row, 'created_at'),
      status: text(row, 'status') as AlertStatus,
      attempts: Number(row.attempts),
      sentAt: textOrNull(row, 'sent_at'),
      error: textOrNull(row, 'error'),
    };
  }

  /**
   * Ajoute les issues a signaler. Une issue deja dans la file (en attente, en cours d'envoi, ou en
   * echec avec des essais restants) n'est pas dupliquee ; une alerte epuisee (3 echecs) n'empeche
   * pas une nouvelle alerte plus tard (issue reintroduite).
   */
  enqueueAlerts(issueIds: string[], snapshotId: number | null, at: string, maxAttempts = 3, kind: AlertKind = 'new'): number {
    let added = 0;
    this.#transaction(() => {
      const exists = this.#db.prepare(
        "SELECT 1 FROM alerts WHERE issue_id = ? AND kind = ? AND (status IN ('pending', 'sending') OR (status = 'failed' AND attempts < ?))",
      );
      const insert = this.#db.prepare("INSERT INTO alerts (issue_id, kind, snapshot_id, created_at, status) VALUES (?, ?, ?, ?, 'pending')");
      for (const id of issueIds) {
        if (exists.get(id, kind, maxAttempts)) continue;
        insert.run(id, kind, snapshotId, at);
        added += 1;
      }
    });
    return added;
  }

  /** Alertes a envoyer : en attente, ou en echec avec moins de `maxAttempts` essais. */
  dueAlerts(maxAttempts: number): AlertRow[] {
    return (this.#db
      .prepare("SELECT * FROM alerts WHERE status = 'pending' OR (status = 'failed' AND attempts < ?) ORDER BY id")
      .all(maxAttempts) as Row[]).map((row) => this.#alert(row));
  }

  /**
   * Reserve atomiquement les alertes a envoyer (statut "sending") et les renvoie : deux envois
   * simultanes (collectes rapprochees, serveur + CLI) ne postent jamais la meme alerte. Une
   * reservation plus vieille que `staleMs` (processus arrete en plein envoi) est reprise.
   */
  claimAlerts(maxAttempts: number, now: string, staleMs = 10 * 60_000): AlertRow[] {
    const staleBefore = new Date(Date.parse(now) - staleMs).toISOString();
    return this.#transaction(() => {
      const rows = (this.#db
        .prepare(
          `SELECT * FROM alerts WHERE status = 'pending' OR (status = 'failed' AND attempts < ?)
             OR (status = 'sending' AND (claimed_at IS NULL OR claimed_at < ?)) ORDER BY id`,
        )
        .all(maxAttempts, staleBefore) as Row[]).map((row) => this.#alert(row));
      const claim = this.#db.prepare("UPDATE alerts SET status = 'sending', claimed_at = ? WHERE id = ?");
      for (const row of rows) claim.run(now, row.id);
      return rows.map((row) => ({ ...row, status: 'sending' as const }));
    });
  }

  markAlerts(ids: number[], outcome: { status: AlertStatus; at: string; error?: string }): void {
    if (!ids.length) return;
    const stmt = this.#db.prepare(
      `UPDATE alerts SET status = ?, attempts = attempts + ?, sent_at = CASE WHEN ? = 'sent' THEN ? ELSE sent_at END, error = ? WHERE id = ?`,
    );
    this.#transaction(() => {
      for (const id of ids) stmt.run(outcome.status, outcome.status === 'dropped' ? 0 : 1, outcome.status, outcome.at, outcome.error ?? null, id);
    });
  }

  alerts(limit = 50): AlertRow[] {
    return (this.#db.prepare('SELECT * FROM alerts ORDER BY id DESC LIMIT ?').all(limit) as Row[]).map((row) => this.#alert(row));
  }

  issue(id: string): StoredIssue | null {
    return this.issues({ includeGone: true }).find((i) => i.id === id) ?? null;
  }

  /** Compteurs des collectes reussies depuis `since` (tendances). */
  counts(options: { since?: string } = {}): (CountRow & { at: string })[] {
    const rows = this.#db
      .prepare(`SELECT c.*, s.finished_at AS at FROM snapshot_counts c JOIN snapshots s ON s.id = c.snapshot_id
        WHERE s.status = 'ok' AND s.finished_at >= ? ORDER BY c.snapshot_id`)
      .all(options.since ?? '') as Row[];
    return rows.map((row) => ({
      snapshotId: Number(row.snapshot_id),
      at: text(row, 'at'),
      projectId: text(row, 'project_id'),
      kind: text(row, 'kind') as IssueKind,
      severity: text(row, 'severity') as Severity,
      state: text(row, 'state') as IssueState,
      fixable: bool(row, 'fixable'),
      count: Number(row.count),
    }));
  }
}
