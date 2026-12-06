import type { JsonApiErrorObject } from './types.ts';

/**
 * Categorie d'erreur, pour que l'appelant (route API, job, UI) reagisse sans parser de message.
 * - config       : SNYK_TOKEN / SNYK_ORG_ID absents ou invalides
 * - auth         : 401, token invalide, expire, ou d'une autre region (US vs EU)
 * - forbidden    : 403, le service account n'a pas les droits sur l'org
 * - not_found    : 404, org_id inconnu (ou le slug "front" a ete mis a la place de l'UUID)
 * - bad_request  : 400/422, parametre refuse par l'API (details dans `apiErrors`)
 * - rate_limited : 429 encore apres tous les essais
 * - server       : 5xx encore apres tous les essais
 * - timeout      : pas de reponse dans le delai, apres tous les essais
 * - network      : connexion impossible (DNS, VPN, proxy...)
 * - invalid_response : reponse qui n'est pas un document JSON:API attendu
 */
export type SnykErrorKind =
  | 'config'
  | 'auth'
  | 'forbidden'
  | 'not_found'
  | 'bad_request'
  | 'rate_limited'
  | 'server'
  | 'timeout'
  | 'network'
  | 'invalid_response';

export interface SnykErrorDetails {
  status?: number;
  /** Chemin appele, sans l'hote. Ne contient jamais le token (il ne passe que dans l'en-tete). */
  path?: string;
  attempts?: number;
  apiErrors?: JsonApiErrorObject[];
  cause?: unknown;
}

export class SnykError extends Error {
  readonly kind: SnykErrorKind;
  readonly status: number | undefined;
  readonly path: string | undefined;
  readonly attempts: number | undefined;
  readonly apiErrors: JsonApiErrorObject[];
  /** Message redige par l'appli, sans secret : affichable meme en production (server/public-error.js). */
  readonly expose = true;

  constructor(kind: SnykErrorKind, message: string, details: SnykErrorDetails = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = 'SnykError';
    this.kind = kind;
    this.status = details.status;
    this.path = details.path;
    this.attempts = details.attempts;
    this.apiErrors = details.apiErrors ?? [];
  }

  /** Vrai pour les erreurs qu'un nouvel essai peut resoudre. */
  get retryable(): boolean {
    return this.kind === 'rate_limited' || this.kind === 'server' || this.kind === 'timeout' || this.kind === 'network';
  }

  /** Forme serialisable pour une reponse d'API interne (pas de stack, pas de cause brute). */
  toJSON(): { kind: SnykErrorKind; message: string; status?: number; apiErrors?: JsonApiErrorObject[] } {
    return {
      kind: this.kind,
      message: this.message,
      ...(this.status === undefined ? {} : { status: this.status }),
      ...(this.apiErrors.length ? { apiErrors: this.apiErrors } : {}),
    };
  }
}

/** Categorie d'erreur correspondant a un statut HTTP en echec. */
export function kindForStatus(status: number): SnykErrorKind {
  if (status === 401) return 'auth';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server';
  return 'bad_request';
}

/** Message lisible pour un statut HTTP en echec, avec la piste de diagnostic la plus probable. */
export function messageForStatus(status: number, apiErrors: JsonApiErrorObject[]): string {
  const detail = apiErrors
    .map((e) => [e.title, e.detail].filter(Boolean).join(' : '))
    .filter(Boolean)
    .join(' ; ');
  const hint: Record<number, string> = {
    401: 'Token Snyk refuse : expire (90 jours), revoque, ou cree dans une autre region que EU',
    403: "Le service account n'a pas acces a cette organisation",
    404: "Organisation introuvable : SNYK_ORG_ID doit etre l'UUID de l'org, pas le slug",
    429: 'Limite de requetes Snyk atteinte',
  };
  const base = hint[status] ?? (status >= 500 ? `Snyk indisponible (HTTP ${status})` : `Requete refusee par Snyk (HTTP ${status})`);
  return detail ? `${base}. ${detail}` : base;
}
