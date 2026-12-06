/**
 * Recepteur des webhooks Snyk (API Webhooks v1, en beta), region EU.
 * https://docs.snyk.io/developer-tools/snyk-api/using-specific-snyk-apis/webhooks-apis/webhooks
 * https://docs.snyk.io/developer-tools/snyk-api/using-specific-snyk-apis/webhooks-apis/validation-and-versioning-of-payloads
 *
 * - Signature : en-tete `X-Hub-Signature: sha256=<hex>`, HMAC-SHA256 du corps avec le secret du webhook.
 *   On la calcule sur le corps BRUT recu (l'exemple Snyk re-serialise le JSON, ce qui peut differer
 *   octet pour octet) et on compare en temps constant.
 * - Evenements (`X-Snyk-Event`) : `ping/v0` a la creation, `project_snapshot/v0` a chaque test d'un
 *   projet Open Source ou container (pas Snyk Code), qu'il y ait de nouvelles issues ou non.
 * - Le format est en beta et peut changer : on n'exploite pas le detail des issues du payload.
 *   Un `project_snapshot` d'un projet suivi declenche une collecte (regroupee sur 60 s), qui fait
 *   le diff et les alertes par le meme chemin que la collecte planifiee.
 */
import crypto from 'node:crypto';

export const SIGNATURE_RE = /^sha256=([0-9a-f]{64})$/i;

/** Vrai si `header` est la signature HMAC-SHA256 de `rawBody` avec `secret`. */
export function verifySignature(rawBody: Buffer | string, header: string | undefined, secret: string): boolean {
  if (!secret || !header) return false;
  const match = SIGNATURE_RE.exec(header.trim());
  if (!match?.[1]) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const received = Buffer.from(match[1], 'hex');
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

export function sign(rawBody: Buffer | string, secret: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}

export interface WebhookRequest {
  rawBody: Buffer | undefined;
  headers: Record<string, string | undefined>;
}

export interface WebhookResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface WebhookDeps {
  secret: string;
  /** Projet suivi (id deja connu, ou nom d'un repo suivi : projet importe depuis la derniere collecte). */
  isTrackedProject: (projectId: string, projectName: string | null) => boolean;
  /** Demande une collecte (regroupee). */
  requestCollect: (reason: string) => void;
  logger?: Pick<Console, 'log'>;
}

const SEEN_LIMIT = 500;

export class WebhookReceiver {
  readonly #deps: WebhookDeps;
  /** Livraisons deja traitees (X-Snyk-Transport-ID) : un renvoi ne declenche rien de plus. */
  readonly #seen = new Set<string>();

  constructor(deps: WebhookDeps) {
    this.#deps = deps;
  }

  handle(req: WebhookRequest): WebhookResponse {
    const header = (name: string) => req.headers[name.toLowerCase()];
    if (!req.rawBody?.length) return { status: 400, body: { error: 'Corps vide' } };
    if (!verifySignature(req.rawBody, header('x-hub-signature'), this.#deps.secret)) {
      return { status: 401, body: { error: 'Signature invalide' } };
    }

    const transport = header('x-snyk-transport-id');
    if (transport) {
      if (this.#seen.has(transport)) return { status: 200, body: { ok: true, duplicate: true } };
      this.#seen.add(transport);
      if (this.#seen.size > SEEN_LIMIT) this.#seen.delete(this.#seen.values().next().value as string);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(req.rawBody.toString('utf8'));
    } catch {
      return { status: 400, body: { error: 'JSON invalide' } };
    }

    const event = header('x-snyk-event') ?? '';
    if (event.startsWith('ping/')) {
      this.#deps.logger?.log('  [snyk] webhook : ping recu');
      return { status: 200, body: { ok: true, event } };
    }
    if (event === 'project_snapshot/v0') {
      const project = isRecord(payload) && isRecord(payload.project) ? payload.project : null;
      const projectId = typeof project?.id === 'string' ? project.id : null;
      if (!projectId) return { status: 400, body: { error: 'project.id manquant' } };
      const projectName = typeof project?.name === 'string' ? project.name : null;
      if (!this.#deps.isTrackedProject(projectId, projectName)) return { status: 202, body: { ok: true, ignored: 'projet non suivi' } };
      this.#deps.requestCollect(`snapshot ${projectName ?? projectId}`);
      return { status: 202, body: { ok: true, collect: 'planifiee' } };
    }
    // Version inconnue (format beta qui evolue) : accuse reception sans traiter.
    this.#deps.logger?.log(`  [snyk] webhook : evenement non gere ${event || '(sans X-Snyk-Event)'}`);
    return { status: 202, body: { ok: true, ignored: event || 'evenement absent' } };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Regroupe plusieurs demandes en une seule execution apres `delayMs` de calme relatif. */
export function debounce(fn: (reasons: string[]) => void, delayMs: number): (reason: string) => void {
  let timer: NodeJS.Timeout | null = null;
  let reasons: string[] = [];
  return (reason: string) => {
    reasons.push(reason);
    if (timer) return;
    timer = setTimeout(() => {
      const batch = reasons;
      reasons = [];
      timer = null;
      fn(batch);
    }, delayMs);
    timer.unref();
  };
}
