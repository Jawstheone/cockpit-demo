/**
 * Point d'entree du module Snyk pour le serveur Express (server/index.js) et le script CLI.
 * Assemble client + store + reglages, planifie les collectes et expose l'etat.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { OAUTH_REFUSED, type AuthMode } from './auth.ts';
import { SnykClient, isSnykConfigured, snykConfigFromEnv, snykConfigProblem, type SnykEnv } from './client.ts';
import { AlertNotifier, type NotifyOutcome } from './alerts.ts';
import { CollectInProgressError, collect, isCollecting, type CollectResult } from './collect.ts';
import { WebhookReceiver, debounce, type WebhookRequest, type WebhookResponse } from './webhook.ts';
import { SnykError } from './errors.ts';
import { isInScope } from './normalize.ts';
import { parseSnykSettings, type SnykSettings } from './settings.ts';
import { buildRemediationPrompt, type RemediationPrompt } from './prompt.ts';
import type { IssueEventType } from './diff.ts';
import {
  QueryError,
  buildScope,
  buildSummary,
  buildTrend,
  listEvents,
  listIssues,
  parseFilters,
  parseMaskInput,
  topIssues,
  type Dataset,
  type EventView,
  type IssuePage,
  type IssueView,
  type OrgScope,
  type Summary,
  type Trend,
} from './queries.ts';
import { SnykStore, type AlertRow, type MaskRow, type SnapshotRow, type SnapshotTrigger } from './store.ts';
import { demoClient, seedDemoStoreFromTemplate } from './demo-data.ts';

export interface SnykServiceEnv extends SnykEnv {
  /** Secret attendu par POST /api/snyk/collect (cron externe). Absent = route desactivee. */
  SNYK_COLLECT_SECRET?: string | undefined;
  /** Surcharge du chemin de la base (sinon settings.dbPath). */
  SNYK_DB_PATH?: string | undefined;
  /** Lien du workflow Teams "Send webhook alerts to a channel" (secret). Absent = pas d'alerte. */
  TEAMS_WEBHOOK_URL?: string | undefined;
  /** Secret partage avec le webhook Snyk (HMAC X-Hub-Signature). Absent = route desactivee. */
  SNYK_WEBHOOK_SECRET?: string | undefined;
  /** URL publique de l'appli, pour le lien "Ouvrir l'onglet Snyk" des alertes. */
  APP_PUBLIC_URL?: string | undefined;
  /** Date d'expiration du token du service account (AAAA-MM-JJ) : l'API ne la donne pas a un Org Collaborator.
   *  Sans objet en OAuth (jeton renouvele seul, secret sans expiration). */
  SNYK_TOKEN_EXPIRES_AT?: string | undefined;
}

export interface TokenStatus {
  /** oauth : service account OAuth (jeton renouvele automatiquement) ; token : token a duree fixe. */
  mode: AuthMode | null;
  /** group : toutes les orgs du groupe ; org : une seule org. */
  scope: 'group' | 'org' | null;
  /** Date d'expiration declaree (AAAA-MM-JJ), null si non renseignee ou invalide. */
  expiresAt: string | null;
  /** Probleme de saisie de SNYK_TOKEN_EXPIRES_AT. */
  problem: string | null;
  /** Vrai si la derniere collecte a echoue sur un 401 (token expire ou revoque, identifiants OAuth refuses). */
  rejected: boolean;
}

/** Mode d'authentification et perimetre configures, sans jamais exposer de secret. */
function authSummary(env: SnykEnv): { mode: AuthMode | null; scope: 'group' | 'org' | null } {
  try {
    const config = snykConfigFromEnv(env);
    return { mode: config.credentials.mode, scope: config.groupId ? 'group' : 'org' };
  } catch {
    return { mode: null, scope: null };
  }
}

/** Valide SNYK_TOKEN_EXPIRES_AT (AAAA-MM-JJ ou date ISO). */
export function parseTokenExpiry(raw: string | undefined): { expiresAt: string | null; problem: string | null } {
  const value = raw?.trim();
  if (!value) return { expiresAt: null, problem: null };
  const day = /^\d{4}-\d{2}-\d{2}/.exec(value)?.[0];
  if (!day || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
    return { expiresAt: null, problem: `SNYK_TOKEN_EXPIRES_AT illisible (« ${value.slice(0, 30)} ») : format attendu AAAA-MM-JJ` };
  }
  return { expiresAt: day, problem: null };
}

export interface SnykStatus {
  configured: boolean;
  /** Raison lisible si non configure (variable manquante...). */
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
  token: TokenStatus;
}

export class CooldownError extends Error {
  readonly retryInMs: number;
  constructor(retryInMs: number) {
    super(`Collecte deja faite il y a peu, nouvel essai possible dans ${Math.ceil(retryInMs / 1000)} s`);
    this.name = 'CooldownError';
    this.retryInMs = retryInMs;
  }
}

type Listener = (result: CollectResult) => void | Promise<void>;
type Logger = Pick<Console, 'log' | 'error'>;

export class SnykService {
  readonly settings: SnykSettings;
  readonly #env: SnykServiceEnv;
  readonly #dbFile: string;
  readonly #localUrl: string;
  readonly #logger: Logger;
  readonly #listeners: Listener[] = [];
  #client: SnykClient | null = null;
  #store: SnykStore | null = null;
  #timer: NodeJS.Timeout | null = null;
  #nextRunAt: Date | null = null;
  #notifier: AlertNotifier | null = null;
  #receiver: WebhookReceiver | null = null;
  #lastNotify: NotifyOutcome | null = null;
  /** Demo : base remplie par seedDemoStore, faux client Snyk (aucun appel reseau). */
  readonly #demo: boolean;

  /** `localUrl` : adresse du serveur sur le poste (prompts de remediation sans APP_PUBLIC_URL). */
  constructor(options: { rawSettings: unknown; env: SnykServiceEnv; root: string; logger?: Logger; client?: SnykClient; localUrl?: string; demo?: boolean }) {
    this.settings = parseSnykSettings(options.rawSettings);
    this.#env = options.env;
    const dbPath = options.env.SNYK_DB_PATH?.trim() || this.settings.dbPath;
    this.#dbFile = dbPath === ':memory:' ? dbPath : path.resolve(options.root, dbPath);
    this.#localUrl = options.localUrl ?? 'http://localhost:5174';
    this.#logger = options.logger ?? console;
    this.#demo = options.demo ?? false;
    this.#client = options.client ?? (this.#demo ? (demoClient() as unknown as SnykClient) : null);
    // Alertes Teams apres chaque collecte (file en base, retentee si Teams est injoignable).
    this.onCollected(async (result) => {
      this.#lastNotify = await this.notifier.handle(result);
    });
  }

  get notifier(): AlertNotifier {
    const base = this.#env.APP_PUBLIC_URL?.trim().replace(/\/+$/, '');
    this.#notifier ??= new AlertNotifier({
      store: this.store,
      teamsUrl: this.#env.TEAMS_WEBHOOK_URL ?? null,
      dashboardUrl: base ? `${base}/#snyk` : null,
      logger: this.#logger,
    });
    return this.#notifier;
  }

  get lastNotify(): NotifyOutcome | null {
    return this.#lastNotify;
  }

  testTeams(): Promise<{ ok: true }> {
    return this.notifier.test(new Date().toISOString());
  }

  alerts(): AlertRow[] {
    return this.store.alerts(50);
  }

  // -------------------------------------------------------------------------
  // Webhook Snyk
  // -------------------------------------------------------------------------

  get webhookEnabled(): boolean {
    return Boolean(this.#env.SNYK_WEBHOOK_SECRET?.trim());
  }

  handleWebhook(req: WebhookRequest): WebhookResponse {
    if (!this.webhookEnabled) return { status: 404, body: { error: 'Route desactivee : SNYK_WEBHOOK_SECRET non defini' } };
    if (!this.#receiver) {
      // Les snapshots arrivent en rafale (un par projet teste) : une seule collecte 60 s apres le premier.
      const schedule: (reason: string) => void = debounce((reasons) => {
        this.collect('webhook').catch((error: unknown) => {
          if (error instanceof CollectInProgressError) schedule(reasons.join(', '));
          else this.#logger.error(`  [snyk] collecte webhook en echec : ${describe(error)}`);
        });
      }, 60_000);
      this.#receiver = new WebhookReceiver({
        secret: this.#env.SNYK_WEBHOOK_SECRET?.trim() ?? '',
        isTrackedProject: (id, name) => this.store.projects().some((p) => p.id === id) || (name !== null && isInScope(name, this.settings)),
        requestCollect: schedule,
        logger: this.#logger,
      });
    }
    return this.#receiver.handle(req);
  }

  get configured(): boolean {
    return this.#client !== null || isSnykConfigured(this.#env);
  }

  /** Base ouverte a la demande (pas de fichier cree si le module n'est jamais utilise). */
  get store(): SnykStore {
    if (!this.#store) {
      this.#store = new SnykStore(this.#dbFile);
      if (this.#demo && this.#store.isBaseline()) seedDemoStoreFromTemplate(this.#store, this.settings, () => new SnykStore(':memory:'));
    }
    return this.#store;
  }

  #getClient(): SnykClient {
    this.#client ??= SnykClient.fromEnv(this.#env);
    return this.#client;
  }

  onCollected(listener: Listener): void {
    this.#listeners.push(listener);
  }

  // -------------------------------------------------------------------------
  // Collecte
  // -------------------------------------------------------------------------

  async collect(trigger: SnapshotTrigger): Promise<CollectResult> {
    if (trigger === 'manual') {
      const last = this.store.lastSnapshot();
      const elapsed = last ? Date.now() - Date.parse(last.startedAt) : Infinity;
      if (elapsed < this.settings.manualCooldownMs) throw new CooldownError(this.settings.manualCooldownMs - elapsed);
    }
    const result = await collect({ client: this.#getClient(), store: this.store, settings: this.settings }, trigger);
    this.#logger.log(`  [snyk] collecte ${trigger} : ${summary(result)}`);
    for (const listener of this.#listeners) {
      try {
        await listener(result);
      } catch (error) {
        this.#logger.error(`  [snyk] apres collecte : ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return result;
  }

  /** Collecte au demarrage (apres startupDelayMs) puis toutes les intervalMinutes. */
  start(): void {
    if (!this.configured) {
      this.#logger.log(`  [snyk] collecte automatique desactivee : ${this.status().problem}`);
      return;
    }
    if (this.settings.intervalMinutes <= 0) return;
    this.#schedule(this.settings.startupDelayMs, 'startup');
  }

  stop(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#nextRunAt = null;
  }

  close(): void {
    this.stop();
    this.#store?.close();
    this.#store = null;
  }

  #schedule(delayMs: number, trigger: SnapshotTrigger): void {
    this.#nextRunAt = new Date(Date.now() + delayMs);
    this.#timer = setTimeout(() => {
      void this.#tick(trigger);
    }, delayMs);
    // Le planificateur ne doit pas empecher le processus de s'arreter.
    this.#timer.unref();
  }

  async #tick(trigger: SnapshotTrigger): Promise<void> {
    try {
      if (!isCollecting()) await this.collect(trigger);
    } catch (error) {
      this.#logger.error(`  [snyk] collecte ${trigger} en echec : ${describe(error)}`);
    } finally {
      this.#schedule(this.settings.intervalMinutes * 60_000, 'schedule');
    }
  }

  // -------------------------------------------------------------------------
  // Cron externe
  // -------------------------------------------------------------------------

  get cronEnabled(): boolean {
    return Boolean(this.#env.SNYK_COLLECT_SECRET?.trim());
  }

  /** Comparaison en temps constant du secret recu avec SNYK_COLLECT_SECRET. */
  verifyCollectSecret(provided: string | undefined): boolean {
    const expected = this.#env.SNYK_COLLECT_SECRET?.trim();
    if (!expected || !provided) return false;
    const a = crypto.createHash('sha256').update(expected).digest();
    const b = crypto.createHash('sha256').update(provided.trim()).digest();
    return crypto.timingSafeEqual(a, b);
  }

  // -------------------------------------------------------------------------
  // Donnees pour le front (query = req.query d'Express)
  // -------------------------------------------------------------------------

  #dataset(now: string): Dataset {
    const store = this.store;
    return { projects: store.projects(), issues: store.issues(), masks: store.activeMasks(now), lastSuccess: store.lastSnapshot('ok') };
  }

  /** Poles > projets Azure > repos, avec le nombre d'issues ouvertes (selecteurs de l'onglet). */
  scope(query: Record<string, unknown>): OrgScope[] {
    return buildScope(this.#dataset(new Date().toISOString()), parseFilters(query));
  }

  /**
   * Prompt de remediation autonome d'un repo (`repo` = "Projet Azure/Repo"). Les curl de masquage ne
   * sont proposes que pour un Cockpit local : l'API d'ecriture n'a pas d'authentification.
   */
  prompt(query: Record<string, unknown>): RemediationPrompt {
    const repo = typeof query.repo === 'string' ? query.repo.trim() : '';
    if (!repo) throw new QueryError('"repo" est obligatoire (ex. Brand Sites/Web.App)');
    const now = new Date().toISOString();
    const store = this.store;
    const projects = store.projects();
    if (!projects.some((p) => p.repo === repo)) throw new NotFoundError(`Repo inconnu de Cockpit : ${repo}`);
    const publicUrl = this.#env.APP_PUBLIC_URL?.trim().replace(/\/+$/, '');
    const cockpitUrl = publicUrl || this.#localUrl;
    let local = false;
    try {
      local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(cockpitUrl).hostname);
    } catch {
      local = false;
    }
    return buildRemediationPrompt({
      repo,
      projects,
      issues: store.issues(),
      masks: store.activeMasks(now),
      generatedAt: now,
      collectedAt: store.lastSnapshot('ok')?.finishedAt ?? null,
      cockpitUrl,
      local,
      snykAppUrl: this.settings.appUrl,
    });
  }

  summary(query: Record<string, unknown>): Summary {
    return buildSummary(this.#dataset(new Date().toISOString()), parseFilters(query));
  }

  issues(query: Record<string, unknown>): IssuePage {
    return listIssues(this.#dataset(new Date().toISOString()), parseFilters(query));
  }

  top(query: Record<string, unknown>): IssueView[] {
    const filters = parseFilters({ ...query, limit: query.limit ?? '10' });
    return topIssues(this.#dataset(new Date().toISOString()), filters, filters.limit);
  }

  /** `days` : profondeur de la courbe (defaut 90, max 2 ans ; avant la 1re collecte, l'historique est reconstitue). */
  trend(query: Record<string, unknown>): Trend {
    const days = intParam(query.days, 90, 1, 730, 'days');
    const now = new Date().toISOString();
    const from = new Date(Date.now() - (days - 1) * 86_400_000).toISOString();
    // Lecture a partir de la veille du premier jour : buildTrend ne garde que les jours >= parisDay(from),
    // et la derniere collecte de ce premier jour peut etre anterieure a l'heure courante.
    const since = new Date(Date.parse(from) - 86_400_000).toISOString();
    const store = this.store;
    return buildTrend(
      store.counts({ since }),
      store.events({ since, limit: 100_000 }),
      store.projects({ includeGone: true }),
      store.issues(),
      parseFilters(query),
      { from, days, now, firstCollectedAt: store.firstSuccessAt() },
    );
  }

  /** Journal des changements recents. `days` (defaut 7), `type` (liste). */
  events(query: Record<string, unknown>): EventView[] {
    const days = intParam(query.days, 7, 1, this.settings.retentionDays, 'days');
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const allowed: IssueEventType[] = ['new', 'reopened', 'resolved', 'ignored', 'unignored', 'severity_changed', 'gone'];
    const raw = typeof query.type === 'string' && query.type ? query.type.split(',') : null;
    if (raw?.some((t) => !allowed.includes(t as IssueEventType))) throw new QueryError(`"type" attendu parmi : ${allowed.join(', ')}`);
    const data = this.#dataset(new Date().toISOString());
    data.projects = this.store.projects({ includeGone: true });
    data.issues = this.store.issues({ includeGone: true });
    return listEvents(this.store.events({ since, limit: 2_000 }), data, { ...parseFilters(query), types: raw as IssueEventType[] | null });
  }

  // -------------------------------------------------------------------------
  // Masquage local
  // -------------------------------------------------------------------------

  mask(issueId: string, body: unknown): MaskRow {
    const now = new Date().toISOString();
    const input = parseMaskInput(body, now);
    const issue = this.store.issue(issueId);
    if (!issue) throw new NotFoundError(`Issue inconnue : ${issueId}`);
    if (input.kind === 'awaiting_fix' && issue.fixable) {
      throw new QueryError('Snyk propose déjà un correctif pour cette issue : la corriger plutôt que l’attendre');
    }
    return this.store.addMask({ issueId, ...input, createdAt: now });
  }

  unmask(issueId: string, body: unknown): { removed: boolean } {
    const by = typeof body === 'object' && body !== null && typeof (body as { author?: unknown }).author === 'string' ? (body as { author: string }).author.trim() : '';
    if (!by) throw new QueryError("L'auteur est obligatoire pour lever un masque");
    const removed = this.store.removeMask(issueId, by.slice(0, 80), new Date().toISOString());
    if (!removed) throw new NotFoundError("Aucun masque en vigueur sur cette issue");
    return { removed };
  }

  masks(query: Record<string, unknown>): MaskRow[] {
    return this.store.maskHistory(typeof query.issue === 'string' && query.issue ? query.issue : undefined);
  }

  // -------------------------------------------------------------------------
  // Etat
  // -------------------------------------------------------------------------

  status(): SnykStatus {
    const problem = this.configured ? null : snykConfigProblem(this.#env);
    // Demo : presentee comme le service account OAuth du groupe (toutes les orgs), sans aucun secret.
    const auth = this.#demo ? { mode: 'oauth' as const, scope: 'group' as const } : authSummary(this.#env);
    const lastError = this.configured && this.store.lastSnapshot()?.status === 'error' ? (this.store.lastSnapshot()?.error ?? '') : '';
    return {
      configured: this.configured,
      problem,
      collecting: isCollecting(),
      intervalMinutes: this.settings.intervalMinutes,
      nextRunAt: this.#nextRunAt?.toISOString() ?? null,
      lastSnapshot: this.configured ? this.store.lastSnapshot() : null,
      lastSuccess: this.configured ? this.store.lastSnapshot('ok') : null,
      cronEnabled: this.cronEnabled,
      teamsEnabled: Boolean(this.#env.TEAMS_WEBHOOK_URL?.trim()),
      webhookEnabled: this.webhookEnabled,
      lastAlert: this.configured ? (this.store.alerts(1)[0] ?? null) : null,
      token: {
        ...auth,
        // En OAuth, le jeton se renouvelle seul et le secret n'expire pas : pas de compte a rebours.
        ...(auth.mode === 'oauth' ? { expiresAt: null, problem: null } : parseTokenExpiry(this.#env.SNYK_TOKEN_EXPIRES_AT)),
        rejected: lastError.includes('Token Snyk refuse') || lastError.includes(OAUTH_REFUSED),
      },
    };
  }
}

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

function intParam(raw: unknown, fallback: number, min: number, max: number, name: string): number {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new QueryError(`"${name}" doit etre un entier entre ${min} et ${max}`);
  return n;
}

export function summary(result: CollectResult): string {
  const e = result.events;
  const parts = [`${result.orgs.length} org(s)`, `${result.projects} projets`, `${result.issues} issues`, `${(result.durationMs / 1000).toFixed(1)} s`];
  if (result.newRepos.length) parts.push(`${result.newRepos.length} repo(s) entre(s) dans le perimetre (reference, sans alerte)`);
  if (result.baseline) parts.push('premiere collecte (reference)');
  else parts.push(`+${e.new} nouvelles, ${e.reopened} reintroduites, ${e.resolved} resolues`);
  if (result.alerts.length) parts.push(`${result.alerts.length} alerte(s) critique/haute`);
  return parts.join(', ');
}

export function describe(error: unknown): string {
  if (error instanceof SnykError) return `${error.message} [${error.kind}]`;
  return error instanceof Error ? error.message : String(error);
}
