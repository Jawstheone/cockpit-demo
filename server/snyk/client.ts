/**
 * Client REST Snyk, cote serveur uniquement.
 *
 * - Region EU : https://api.eu.snyk.io/rest. Un token est lie a sa region, un token US renvoie 401.
 *   (https://docs.snyk.io/working-with-snyk/regional-hosting-and-data-residency)
 * - Authentification (auth.ts) : service account OAuth du groupe (SNYK_CLIENT_ID / SNYK_CLIENT_SECRET,
 *   jeton bearer renouvele seul), ou token classique `Authorization: token <SNYK_TOKEN>`.
 * - Perimetre : toutes les orgs du groupe (SNYK_GROUP_ID), ou une seule org (SNYK_ORG_ID).
 * - Chaque requete porte `?version=2024-10-15`.
 * - Pagination par curseur : on suit `links.next` (chemin relatif) jusqu'a son absence.
 *   `limit` doit etre un multiple de 10 entre 10 et 100 (constate : "must be multiple of 10").
 * - Rate limit : 1620 req/min par cle. Sur 429 on attend `Retry-After` (ou `x-ratelimit-reset`),
 *   sinon un backoff exponentiel ; meme traitement sur 5xx, timeout et coupure reseau.
 *   (https://docs.snyk.io/snyk-api/rest-api/about-the-rest-api#rate-limiting)
 *
 * Les secrets ne sont stockes que dans des champs prives (auth.ts) : ils n'apparaissent ni dans un
 * console.log/JSON.stringify du client, ni dans les messages d'erreur.
 */
import { OAuthClientCredentials, TokenAuth, type AuthMode, type SnykAuth } from './auth.ts';
import { SnykError, kindForStatus, messageForStatus } from './errors.ts';
import type {
  Issue,
  JsonApiErrorObject,
  JsonApiListDocument,
  ListIssuesQuery,
  ListProjectsQuery,
  Org,
  Project,
} from './types.ts';

export const SNYK_EU_BASE_URL = 'https://api.eu.snyk.io';
export const SNYK_API_VERSION = '2024-10-15';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface SnykClientOptions {
  /** Authentification ; a defaut, `token` (token classique). */
  auth?: SnykAuth;
  token?: string;
  /** Org par defaut des appels /orgs/{org_id}/... (mode mono-org). */
  orgId?: string;
  /** Groupe dont on liste les orgs (mode groupe). */
  groupId?: string;
  /** Hote de l'API (sans /rest). Defaut : region EU. */
  baseUrl?: string;
  version?: string;
  /** Taille de page, multiple de 10 entre 10 et 100. Defaut : 100. */
  pageSize?: number;
  /** Delai max d'une tentative. Defaut : 30 s. */
  timeoutMs?: number;
  /** Nombre de nouveaux essais apres le premier echec retryable. Defaut : 4. */
  maxRetries?: number;
  /** Base du backoff exponentiel. Defaut : 1 s (1, 2, 4, 8 s + alea). */
  backoffBaseMs?: number;
  /** Attente max entre deux essais. Defaut : 60 s. */
  maxBackoffMs?: number;
  /** Garde-fou contre une pagination qui ne termine pas. Defaut : 500 pages. */
  maxPages?: number;
  /** Injectables pour les tests. */
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export interface SnykEnv {
  SNYK_TOKEN?: string | undefined;
  SNYK_ORG_ID?: string | undefined;
  SNYK_CLIENT_ID?: string | undefined;
  SNYK_CLIENT_SECRET?: string | undefined;
  SNYK_GROUP_ID?: string | undefined;
}

export type SnykCredentials = { mode: 'oauth'; clientId: string; clientSecret: string } | { mode: 'token'; token: string };

export interface SnykEnvConfig {
  credentials: SnykCredentials;
  /** Groupe suivi (toutes ses orgs), prioritaire sur orgId. */
  groupId: string | null;
  orgId: string | null;
}

/**
 * Lit la configuration depuis l'environnement (process.env), sans jamais renvoyer un secret dans une erreur.
 * - Identifiants : SNYK_CLIENT_ID + SNYK_CLIENT_SECRET (OAuth, prioritaire), sinon SNYK_TOKEN.
 * - Perimetre : SNYK_GROUP_ID (toutes les orgs du groupe, prioritaire), sinon SNYK_ORG_ID.
 */
export function snykConfigFromEnv(env: SnykEnv): SnykEnvConfig {
  const clientId = env.SNYK_CLIENT_ID?.trim() ?? '';
  const clientSecret = env.SNYK_CLIENT_SECRET?.trim() ?? '';
  const token = env.SNYK_TOKEN?.trim() ?? '';
  const groupId = env.SNYK_GROUP_ID?.trim() ?? '';
  const orgId = env.SNYK_ORG_ID?.trim() ?? '';
  const oauth = Boolean(clientId || clientSecret);
  const missing: string[] = [];
  if (oauth) {
    if (!clientId) missing.push('SNYK_CLIENT_ID');
    if (!clientSecret) missing.push('SNYK_CLIENT_SECRET');
  } else if (!token) {
    missing.push('SNYK_CLIENT_ID + SNYK_CLIENT_SECRET (ou SNYK_TOKEN)');
  }
  if (!groupId && !orgId) missing.push(oauth ? 'SNYK_GROUP_ID' : 'SNYK_ORG_ID (ou SNYK_GROUP_ID)');
  if (missing.length) {
    throw new SnykError('config', `Variable(s) manquante(s) dans .env : ${missing.join(', ')}`);
  }
  if (groupId && !UUID_RE.test(groupId)) {
    throw new SnykError('config', "SNYK_GROUP_ID doit etre l'UUID du groupe (Group settings > General)");
  }
  if (!groupId && !UUID_RE.test(orgId)) {
    throw new SnykError('config', "SNYK_ORG_ID doit etre l'UUID de l'organisation (Settings > General), pas le slug");
  }
  return {
    credentials: oauth ? { mode: 'oauth', clientId, clientSecret } : { mode: 'token', token },
    groupId: groupId || null,
    orgId: groupId ? null : orgId,
  };
}

/** Raison lisible si la configuration est incomplete, null sinon. */
export function snykConfigProblem(env: SnykEnv): string | null {
  try {
    snykConfigFromEnv(env);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function isSnykConfigured(env: SnykEnv): boolean {
  return snykConfigProblem(env) === null;
}

type QueryValue = string | number | boolean | undefined;

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class SnykClient {
  readonly orgId: string | null;
  readonly groupId: string | null;
  readonly baseUrl: string;
  readonly version: string;
  readonly pageSize: number;
  readonly #auth: SnykAuth;
  readonly #timeoutMs: number;
  readonly #maxRetries: number;
  readonly #backoffBaseMs: number;
  readonly #maxBackoffMs: number;
  readonly #maxPages: number;
  readonly #fetch: FetchLike;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #random: () => number;

  constructor(options: SnykClientOptions) {
    if (options.orgId !== undefined && !UUID_RE.test(options.orgId)) throw new SnykError('config', "SNYK_ORG_ID doit etre l'UUID de l'organisation");
    if (options.groupId !== undefined && !UUID_RE.test(options.groupId)) throw new SnykError('config', "SNYK_GROUP_ID doit etre l'UUID du groupe");
    if (!options.orgId && !options.groupId) throw new SnykError('config', 'SNYK_GROUP_ID ou SNYK_ORG_ID manquant');
    const pageSize = options.pageSize ?? 100;
    if (pageSize < 10 || pageSize > 100 || pageSize % 10 !== 0) {
      throw new SnykError('config', 'pageSize doit etre un multiple de 10 entre 10 et 100');
    }
    this.#auth = options.auth ?? new TokenAuth(options.token ?? '');
    this.orgId = options.orgId ?? null;
    this.groupId = options.groupId ?? null;
    this.baseUrl = new URL(options.baseUrl ?? SNYK_EU_BASE_URL).origin;
    this.version = options.version ?? SNYK_API_VERSION;
    this.pageSize = pageSize;
    this.#timeoutMs = options.timeoutMs ?? 30_000;
    this.#maxRetries = options.maxRetries ?? 4;
    this.#backoffBaseMs = options.backoffBaseMs ?? 1_000;
    this.#maxBackoffMs = options.maxBackoffMs ?? 60_000;
    this.#maxPages = options.maxPages ?? 500;
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#sleep = options.sleep ?? defaultSleep;
    this.#random = options.random ?? Math.random;
  }

  static fromEnv(env: SnykEnv, options: Omit<SnykClientOptions, 'auth' | 'token' | 'orgId' | 'groupId'> = {}): SnykClient {
    const config = snykConfigFromEnv(env);
    const baseUrl = options.baseUrl ?? SNYK_EU_BASE_URL;
    const auth =
      config.credentials.mode === 'oauth'
        ? new OAuthClientCredentials({
            clientId: config.credentials.clientId,
            clientSecret: config.credentials.clientSecret,
            baseUrl,
            ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
            ...(options.fetch ? { fetch: options.fetch } : {}),
          })
        : new TokenAuth(config.credentials.token);
    return new SnykClient({
      ...options,
      auth,
      ...(config.groupId ? { groupId: config.groupId } : {}),
      ...(config.orgId ? { orgId: config.orgId } : {}),
    });
  }

  get authMode(): AuthMode {
    return this.#auth.mode;
  }

  // -------------------------------------------------------------------------
  // Endpoints
  // -------------------------------------------------------------------------

  /**
   * Orgs suivies : toutes celles du groupe (mode groupe), sinon la seule org configuree.
   * GET /groups/{group_id}/orgs, GET /orgs (orgs dont le compte est membre).
   */
  async listOrgs(): Promise<Org[]> {
    if (this.groupId) return this.collect<Org>(`/groups/${this.groupId}/orgs`);
    const orgs = await this.collect<Org>('/orgs');
    const own = orgs.filter((o) => o.id === this.orgId);
    if (!own.length) throw new SnykError('not_found', "Organisation SNYK_ORG_ID introuvable parmi celles du compte Snyk");
    return own;
  }

  #org(orgId: string | undefined): string {
    const id = orgId || this.orgId;
    if (!id || !UUID_RE.test(id)) throw new SnykError('config', "Identifiant d'organisation Snyk manquant ou invalide");
    return id;
  }

  listProjects(query: ListProjectsQuery = {}, orgId?: string): Promise<Project[]> {
    return this.collect<Project>(`/orgs/${this.#org(orgId)}/projects`, {
      'meta.latest_issue_counts': query.latestIssueCounts || undefined,
      names: query.names?.join(','),
      types: query.types?.join(','),
    });
  }

  listIssues(query: ListIssuesQuery = {}, orgId?: string): Promise<Issue[]> {
    return this.collect<Issue>(`/orgs/${this.#org(orgId)}/issues`, {
      type: query.type,
      status: query.status,
      ignored: query.ignored,
      effective_severity_level: query.severities?.join(','),
      'scan_item.id': query.projectId,
      'scan_item.type': query.projectId ? 'project' : undefined,
      created_after: query.createdAfter,
      created_before: query.createdBefore,
      updated_after: query.updatedAfter,
      updated_before: query.updatedBefore,
    });
  }

  // -------------------------------------------------------------------------
  // Pagination
  // -------------------------------------------------------------------------

  /** Parcourt toutes les pages d'une liste, en suivant `links.next`. */
  async *paginate<T>(path: string, query: Record<string, QueryValue> = {}): AsyncGenerator<T, void, undefined> {
    let url: string | null = this.#firstPageUrl(path, query);
    const seen = new Set<string>();
    let pages = 0;
    while (url) {
      if (seen.has(url)) throw new SnykError('invalid_response', 'Pagination Snyk en boucle (meme lien next)', { path });
      if (++pages > this.#maxPages) {
        throw new SnykError('invalid_response', `Pagination Snyk interrompue apres ${this.#maxPages} pages`, { path });
      }
      seen.add(url);
      const doc = await this.#getJson(url);
      const list = asListDocument<T>(doc, path);
      yield* list.data;
      url = list.links?.next ? this.#nextPageUrl(list.links.next, path) : null;
    }
  }

  async collect<T>(path: string, query: Record<string, QueryValue> = {}): Promise<T[]> {
    const out: T[] = [];
    for await (const item of this.paginate<T>(path, query)) out.push(item);
    return out;
  }

  /**
   * Query string construite a la main : URLSearchParams encode l'espace en "+", que Snyk refuse
   * ("must be url encoded. Its value may not contain reserved characters"). Ici l'espace devient
   * %20, le "/" %2F, et les listes gardent des virgules litterales (format attendu par l'API).
   */
  #firstPageUrl(path: string, query: Record<string, QueryValue>): string {
    const params: [string, QueryValue][] = [['version', this.version], ['limit', this.pageSize], ...Object.entries(query)];
    const search = params
      .filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined && entry[1] !== '')
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeList(String(value))}`)
      .join('&');
    return `${this.baseUrl}/rest${path}?${search}`;
  }

  /**
   * `links.next` est relatif ("/rest/orgs/...") ; on le resout sur l'hote Snyk configure.
   * Un lien vers un autre hote est refuse : le token ne doit jamais partir ailleurs.
   */
  #nextPageUrl(next: string, path: string): string {
    const url = new URL(next, this.baseUrl);
    if (url.origin !== this.baseUrl) {
      throw new SnykError('invalid_response', `Lien de pagination vers un hote inattendu (${url.host})`, { path });
    }
    // Lien rendu tel quel (deja encode par Snyk) ; on n'ajoute que la version si elle manque.
    if (url.searchParams.has('version')) return url.href;
    return `${url.href}${url.search ? '&' : '?'}version=${encodeURIComponent(this.version)}`;
  }

  // -------------------------------------------------------------------------
  // HTTP : timeout, retry, erreurs typees
  // -------------------------------------------------------------------------

  async #getJson(url: string): Promise<unknown> {
    const path = new URL(url).pathname;
    let attempt = 0;
    let reauthenticated = false;
    for (;;) {
      attempt += 1;
      let waitMs: number | null = null;
      let failure: SnykError;
      try {
        const authorization = await this.#auth.header();
        const res = await this.#fetch(url, {
          method: 'GET',
          headers: {
            Authorization: authorization,
            Accept: 'application/vnd.api+json',
          },
          signal: AbortSignal.timeout(this.#timeoutMs),
        });
        if (res.ok) {
          try {
            return await res.json();
          } catch (cause) {
            throw new SnykError('invalid_response', 'Reponse Snyk illisible (JSON invalide)', { status: res.status, path, cause });
          }
        }
        // Jeton OAuth refuse avant son expiration annoncee (revoque, horloge) : un nouveau, une fois.
        if (res.status === 401 && this.#auth.mode === 'oauth' && !reauthenticated) {
          reauthenticated = true;
          this.#auth.invalidate();
          attempt -= 1;
          continue;
        }
        const apiErrors = await readApiErrors(res);
        failure = new SnykError(kindForStatus(res.status), messageForStatus(res.status, apiErrors), {
          status: res.status,
          path,
          attempts: attempt,
          apiErrors,
        });
        if (res.status === 429) waitMs = retryAfterMs(res.headers);
      } catch (cause) {
        // Erreur deja typee (jeton OAuth, JSON illisible) : retentee seulement si elle est retryable.
        failure = cause instanceof SnykError ? cause : isTimeout(cause)
          ? new SnykError('timeout', `Snyk n'a pas repondu en ${Math.round(this.#timeoutMs / 1000)} s`, { path, attempts: attempt, cause })
          : new SnykError('network', `Connexion a Snyk impossible (${describeCause(cause)})`, { path, attempts: attempt, cause });
      }

      if (!failure.retryable || attempt > this.#maxRetries) {
        throw attempt > 1 ? withAttempts(failure, attempt) : failure;
      }
      // Attente annoncee par Snyk (429) plafonnee comme le backoff : un Retry-After aberrant ou un
      // x-ratelimit-reset en timestamp ne doit ni bloquer la collecte, ni depasser setTimeout.
      await this.#sleep(Math.min(waitMs ?? this.#backoff(attempt), this.#maxBackoffMs));
    }
  }

  /** Backoff exponentiel avec alea (full jitter sur la moitie haute) : base * 2^(n-1), plafonne. */
  #backoff(attempt: number): number {
    const exp = Math.min(this.#maxBackoffMs, this.#backoffBaseMs * 2 ** (attempt - 1));
    return Math.round(exp / 2 + this.#random() * (exp / 2));
  }

  /** Evite qu'un console.log du client n'affiche quoi que ce soit de sensible. */
  toJSON(): { baseUrl: string; orgId: string | null; groupId: string | null; auth: AuthMode; version: string } {
    return { baseUrl: this.baseUrl, orgId: this.orgId, groupId: this.groupId, auth: this.#auth.mode, version: this.version };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Encode chaque element d'une liste separee par des virgules, en gardant les virgules. */
function encodeList(value: string): string {
  return value.split(',').map(encodeURIComponent).join(',');
}

function asListDocument<T>(doc: unknown, path: string): JsonApiListDocument<T> {
  if (!isRecord(doc) || !Array.isArray(doc.data)) {
    throw new SnykError('invalid_response', 'Reponse Snyk inattendue (pas de liste data[])', { path });
  }
  const links = doc.links;
  if (links !== undefined && !isRecord(links)) {
    throw new SnykError('invalid_response', 'Reponse Snyk inattendue (links invalide)', { path });
  }
  const next = links?.next;
  if (next !== undefined && next !== null && typeof next !== 'string') {
    throw new SnykError('invalid_response', 'Reponse Snyk inattendue (links.next invalide)', { path });
  }
  return {
    data: doc.data as T[],
    ...(typeof next === 'string' && next ? { links: { next } } : {}),
  };
}

async function readApiErrors(res: Response): Promise<JsonApiErrorObject[]> {
  try {
    const body: unknown = await res.json();
    if (isRecord(body) && Array.isArray(body.errors)) {
      return body.errors.filter(isRecord).map((e) => ({
        status: String(e.status ?? res.status),
        ...(typeof e.id === 'string' ? { id: e.id } : {}),
        ...(typeof e.code === 'string' ? { code: e.code } : {}),
        ...(typeof e.title === 'string' ? { title: e.title } : {}),
        ...(typeof e.detail === 'string' ? { detail: e.detail } : {}),
      }));
    }
  } catch {
    // corps vide ou non JSON : on garde le seul statut
  }
  return [];
}

/** `Retry-After` (secondes ou date HTTP), sinon `x-ratelimit-reset` (secondes). Null si absent. */
export function retryAfterMs(headers: Headers, now: number = Date.now()): number | null {
  const retryAfter = headers.get('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const date = Date.parse(retryAfter);
    if (!Number.isNaN(date)) return Math.max(0, date - now);
  }
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (headers.has('x-ratelimit-reset') && Number.isFinite(reset)) return Math.max(0, reset * 1000);
  return null;
}

function withAttempts(error: SnykError, attempts: number): SnykError {
  return new SnykError(error.kind, `${error.message} (apres ${attempts} essais)`, {
    ...(error.status === undefined ? {} : { status: error.status }),
    ...(error.path === undefined ? {} : { path: error.path }),
    attempts,
    apiErrors: error.apiErrors,
    cause: error.cause,
  });
}

function isTimeout(cause: unknown): boolean {
  return cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError');
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) {
    const inner = cause.cause;
    if (isRecord(inner) && typeof inner.code === 'string') return inner.code;
    return cause.message;
  }
  return String(cause);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
