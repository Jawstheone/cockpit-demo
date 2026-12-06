/**
 * Authentification a l'API REST Snyk, cote serveur uniquement.
 *
 * - TokenAuth : token d'API ou de service account classique, `Authorization: token <token>`.
 * - OAuthClientCredentials : service account OAuth (client id + secret), recommande au niveau du
 *   groupe avec le role Group Viewer (seul moyen d'avoir un acces en lecture seule).
 *   Le secret est echange contre un jeton d'acces de courte duree (1 h par defaut) :
 *     POST https://api.eu.snyk.io/oauth2/token, corps form-urlencoded
 *     grant_type=client_credentials&client_id=...&client_secret=...
 *   puis `Authorization: bearer <access_token>`. Pas de refresh token : on redemande un jeton.
 *   (https://docs.snyk.io/platform-administration/service-accounts/service-accounts-using-oauth-2.0,
 *   https://docs.snyk.io/platform-administration/service-accounts/manage-service-accounts-using-the-snyk-api ;
 *   point d'entree EU verifie : 401 invalid_client sur des identifiants factices.)
 *
 * Secret et jetons ne sont gardes que dans des champs prives : ni log, ni JSON, ni message d'erreur.
 */
import { SnykError, kindForStatus } from './errors.ts';
import type { FetchLike } from './client.ts';

export type AuthMode = 'token' | 'oauth';

export interface SnykAuth {
  readonly mode: AuthMode;
  /** Valeur de l'en-tete Authorization. */
  header(): Promise<string>;
  /** Oublie le jeton en cache (refuse par l'API avant son expiration annoncee). */
  invalidate(): void;
}

export class TokenAuth implements SnykAuth {
  readonly mode = 'token' as const;
  readonly #token: string;

  constructor(token: string) {
    if (!token) throw new SnykError('config', 'SNYK_TOKEN manquant');
    this.#token = token;
  }

  header(): Promise<string> {
    return Promise.resolve(`token ${this.#token}`);
  }

  invalidate(): void {
    /* token statique : rien a oublier */
  }

  toJSON(): { mode: AuthMode } {
    return { mode: this.mode };
  }
}

export interface OAuthOptions {
  clientId: string;
  clientSecret: string;
  /** Hote de l'API (sans chemin). Defaut : region EU. */
  baseUrl: string;
  /** Delai max de la demande de jeton. Defaut : 30 s. */
  timeoutMs?: number;
  /** Marge avant expiration a partir de laquelle on redemande un jeton. Defaut : 5 min. */
  refreshMarginMs?: number;
  fetch?: FetchLike;
  now?: () => number;
}

export const OAUTH_REFUSED = 'Identifiants OAuth Snyk refuses';

export class OAuthClientCredentials implements SnykAuth {
  readonly mode = 'oauth' as const;
  readonly #clientId: string;
  readonly #clientSecret: string;
  readonly #tokenUrl: string;
  readonly #timeoutMs: number;
  readonly #marginMs: number;
  readonly #fetch: FetchLike;
  readonly #now: () => number;
  #cached: { value: string; refreshAt: number } | null = null;
  #pending: Promise<string> | null = null;

  constructor(options: OAuthOptions) {
    if (!options.clientId || !options.clientSecret) throw new SnykError('config', 'SNYK_CLIENT_ID et SNYK_CLIENT_SECRET sont requis ensemble');
    this.#clientId = options.clientId;
    this.#clientSecret = options.clientSecret;
    this.#tokenUrl = `${new URL(options.baseUrl).origin}/oauth2/token`;
    this.#timeoutMs = options.timeoutMs ?? 30_000;
    this.#marginMs = options.refreshMarginMs ?? 5 * 60_000;
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#now = options.now ?? Date.now;
  }

  async header(): Promise<string> {
    return `bearer ${await this.#accessToken()}`;
  }

  invalidate(): void {
    this.#cached = null;
  }

  /** Jeton en cache s'il reste valable, sinon une seule demande partagee par les appels simultanes. */
  #accessToken(): Promise<string> {
    if (this.#cached && this.#now() < this.#cached.refreshAt) return Promise.resolve(this.#cached.value);
    this.#pending ??= this.#request().finally(() => {
      this.#pending = null;
    });
    return this.#pending;
  }

  async #request(): Promise<string> {
    const path = '/oauth2/token';
    let res: Response;
    try {
      res = await this.#fetch(this.#tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.#clientId, client_secret: this.#clientSecret }).toString(),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (cause) {
      const timeout = cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError');
      throw timeout
        ? new SnykError('timeout', `Snyk n'a pas delivre de jeton OAuth en ${Math.round(this.#timeoutMs / 1000)} s`, { path, cause })
        : new SnykError('network', 'Connexion a Snyk impossible pour obtenir un jeton OAuth', { path, cause });
    }
    const body: unknown = await res.json().catch(() => null);
    const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    if (!res.ok) {
      // error_description est un texte generique de Snyk ("Client authentication failed...") : sans secret.
      const detail = typeof record.error_description === 'string' ? record.error_description : typeof record.error === 'string' ? record.error : '';
      const apiErrors = detail ? [{ status: String(res.status), detail }] : [];
      if (res.status === 400 || res.status === 401) {
        throw new SnykError(
          'auth',
          `${OAUTH_REFUSED} : SNYK_CLIENT_ID / SNYK_CLIENT_SECRET invalides, secret revoque, ou compte d'une autre region que EU`,
          { status: res.status, path, apiErrors },
        );
      }
      throw new SnykError(kindForStatus(res.status), `Snyk a refuse de delivrer un jeton OAuth (HTTP ${res.status})`, { status: res.status, path, apiErrors });
    }
    const token = record.access_token;
    if (typeof token !== 'string' || !token) throw new SnykError('invalid_response', 'Reponse OAuth Snyk sans access_token', { status: res.status, path });
    const expiresIn = typeof record.expires_in === 'number' && record.expires_in > 0 ? record.expires_in : 3600;
    // Renouvele `marginMs` avant l'expiration, ou a mi-vie pour un jeton tres court.
    const lifeMs = expiresIn * 1000;
    this.#cached = { value: token, refreshAt: this.#now() + Math.max(lifeMs - this.#marginMs, lifeMs / 2) };
    return token;
  }

  toJSON(): { mode: AuthMode; tokenUrl: string } {
    return { mode: this.mode, tokenUrl: this.#tokenUrl };
  }
}
