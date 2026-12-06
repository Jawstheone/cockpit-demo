/**
 * Lecture seule des API Build et Test d'Azure DevOps, pour l'onglet TNR.
 *
 * Ce client ne fait que des requetes GET : il ne peut ni relancer un pipeline ni modifier un resultat,
 * quels que soient les droits du PAT. Scopes necessaires : Build (Read) et Test Management (Read).
 *
 * Routes utilisees (api-version 7.1) :
 * - https://learn.microsoft.com/en-us/rest/api/azure/devops/build/definitions/list?view=azure-devops-rest-7.1
 * - https://learn.microsoft.com/en-us/rest/api/azure/devops/build/definitions/get?view=azure-devops-rest-7.1
 * - https://learn.microsoft.com/en-us/rest/api/azure/devops/build/builds/list?view=azure-devops-rest-7.1
 * - https://learn.microsoft.com/en-us/rest/api/azure/devops/build/builds/get-build-changes?view=azure-devops-rest-7.1
 * - https://learn.microsoft.com/en-us/rest/api/azure/devops/build/timeline/get?view=azure-devops-rest-7.1
 * - https://learn.microsoft.com/en-us/rest/api/azure/devops/build/builds/get-build-logs?view=azure-devops-rest-7.1
 * - https://learn.microsoft.com/en-us/rest/api/azure/devops/build/builds/get-build-log?view=azure-devops-rest-7.1
 * - https://learn.microsoft.com/en-us/rest/api/azure/devops/build/artifacts/list?view=azure-devops-rest-7.1
 * - https://learn.microsoft.com/en-us/rest/api/azure/devops/build/artifacts/get-artifact?view=azure-devops-rest-7.1
 *   (contenu en application/zip : Azure redirige vers son stockage d'artefacts, *.artifacts.visualstudio.com,
 *   qui exige aussi le PAT ; aucun autre hote n'est suivi)
 * - https://learn.microsoft.com/en-us/rest/api/azure/devops/test/runs/list?view=azure-devops-rest-7.1
 * - https://learn.microsoft.com/en-us/rest/api/azure/devops/test/runs/query?view=azure-devops-rest-7.1
 *   (fenetre de 7 jours au plus, 100 runs par page, suite via l'en-tete x-ms-continuationtoken)
 * - https://learn.microsoft.com/en-us/rest/api/azure/devops/test/results/list?view=azure-devops-rest-7.1
 *
 * Le PAT ne passe que dans l'en-tete Authorization : jamais dans une URL, un message ou un log,
 * et il n'est envoye qu'a dev.azure.com et au stockage d'artefacts d'Azure DevOps.
 */

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export class AzdoError extends Error {
  readonly status: number | undefined;
  readonly path: string;
  /** Message redige par l'appli, sans secret : affichable meme en production (server/public-error.js). */
  readonly expose = true;

  constructor(message: string, path: string, status?: number, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'AzdoError';
    this.status = status;
    this.path = path;
  }
}

export interface AzdoReaderOptions {
  org: string;
  project: string;
  pat: string;
  fetch?: FetchLike;
  timeoutMs?: number;
}

type Query = Record<string, string | number | boolean | undefined>;

export interface AzdoReader {
  get<T>(path: string, query?: Query): Promise<T>;
  /** Page d'une liste paginee par jeton (en-tete x-ms-continuationtoken). */
  page<T>(path: string, query?: Query): Promise<{ data: T; continuationToken: string | null }>;
  /** Contenu texte (logs). */
  text(path: string, query?: Query): Promise<string>;
  /** Contenu zip (artefacts), refuse au-dela de `maxBytes`. */
  zip(path: string, query: Query, maxBytes: number): Promise<Buffer>;
}

/** Stockage des artefacts de pipeline vers lequel Azure DevOps redirige (ex. artprodxyz1.artifacts.visualstudio.com). */
const ARTIFACT_HOST = /^[a-z0-9-]+\.artifacts\.visualstudio\.com$/i;

const SCOPES_HINT = 'Le PAT doit avoir les scopes Build (Read) et Test Management (Read).';

export class AzdoHttpReader implements AzdoReader {
  readonly #base: string;
  readonly #auth: string;
  readonly #fetch: FetchLike;
  readonly #timeoutMs: number;

  constructor(options: AzdoReaderOptions) {
    if (!options.org || !options.project || !options.pat) throw new AzdoError('AZDO_ORG, AZDO_PROJECT et AZDO_PAT sont requis pour lire les TNR.', '');
    this.#base = `https://dev.azure.com/${encodeURIComponent(options.org)}/${encodeURIComponent(options.project)}/_apis`;
    this.#auth = `Basic ${Buffer.from(`:${options.pat}`).toString('base64')}`;
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#timeoutMs = options.timeoutMs ?? 30_000;
  }

  async get<T>(path: string, query: Query = {}): Promise<T> {
    return (await this.page<T>(path, query)).data;
  }

  async page<T>(path: string, query: Query = {}): Promise<{ data: T; continuationToken: string | null }> {
    const { body, continuationToken } = await this.#call(path, query, 'application/json');
    try {
      return { data: JSON.parse(body) as T, continuationToken };
    } catch (cause) {
      throw new AzdoError(`Reponse illisible d'Azure DevOps sur ${path}`, path, undefined, cause);
    }
  }

  async text(path: string, query: Query = {}): Promise<string> {
    return (await this.#call(path, query, 'text/plain')).body;
  }

  async zip(path: string, query: Query, maxBytes: number): Promise<Buffer> {
    let res = await this.#send(this.#url(path, query), path, 'application/zip');
    if (res.status >= 300 && res.status < 400) {
      const target = this.#artifactLocation(res, path);
      res = await this.#send(target, path, 'application/zip');
      if (res.status >= 300 && res.status < 400) throw new AzdoError(`Redirection inattendue du stockage d'artefacts (${path})`, path, res.status);
    }
    if (!(res.headers.get('content-type') ?? '').includes('zip')) {
      await res.body?.cancel();
      if (res.ok && res.status !== 203) throw new AzdoError(`Azure DevOps n'a pas renvoye d'archive zip (${path})`, path, res.status);
    }
    this.#check(res, path, '');
    return readCapped(res, maxBytes, path);
  }

  #url(path: string, query: Query): string {
    const url = new URL(`${this.#base}${path}`);
    for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
    url.searchParams.set('api-version', '7.1');
    return url.toString();
  }

  /** Cible de la redirection d'un telechargement d'artefact, seulement vers le stockage d'Azure DevOps. */
  #artifactLocation(res: Response, path: string): string {
    const location = res.headers.get('location');
    let target: URL | null = null;
    try {
      target = location ? new URL(location, this.#base) : null;
    } catch {
      target = null;
    }
    if (!target || target.protocol !== 'https:' || !ARTIFACT_HOST.test(target.hostname)) {
      throw new AzdoError(`Redirection refusee vers ${target ? target.hostname : 'une adresse invalide'} (${path}) : le PAT n'est envoye qu'a Azure DevOps.`, path, res.status);
    }
    return target.toString();
  }

  async #send(url: string, path: string, accept: string): Promise<Response> {
    try {
      return await this.#fetch(url, {
        method: 'GET',
        headers: { Authorization: this.#auth, Accept: accept },
        // Les redirections sont suivies a la main : le PAT ne doit pas partir vers un hote non verifie.
        redirect: 'manual',
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (cause) {
      const timeout = cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError');
      throw new AzdoError(timeout ? `Azure DevOps n'a pas repondu en ${Math.round(this.#timeoutMs / 1000)} s (${path})` : `Connexion a Azure DevOps impossible (${path})`, path, undefined, cause);
    }
  }

  #check(res: Response, path: string, body: string, json = false): void {
    // PAT invalide ou expire : Azure renvoie sa page de connexion (203 ou HTML).
    if (res.status === 203 || (json && body.trimStart().startsWith('<'))) {
      throw new AzdoError(`Azure DevOps a renvoye une page de connexion : PAT invalide ou expire. ${SCOPES_HINT}`, path, res.status);
    }
    if (res.status >= 300 && res.status < 400) throw new AzdoError(`Redirection inattendue d'Azure DevOps (HTTP ${res.status}) sur ${path} : PAT invalide ou expire ? ${SCOPES_HINT}`, path, res.status);
    if (res.status === 401 || res.status === 403) throw new AzdoError(`Acces refuse par Azure DevOps (HTTP ${res.status}) sur ${path}. ${SCOPES_HINT}`, path, res.status);
    if (res.status === 404) throw new AzdoError(`Introuvable dans Azure DevOps : ${path}`, path, 404);
    if (!res.ok) throw new AzdoError(`Azure DevOps HTTP ${res.status} sur ${path}`, path, res.status);
  }

  async #call(path: string, query: Query, accept: string): Promise<{ body: string; continuationToken: string | null }> {
    const res = await this.#send(this.#url(path, query), path, accept);
    const body = await res.text();
    this.#check(res, path, body, accept === 'application/json');
    return { body, continuationToken: res.headers.get('x-ms-continuationtoken') || null };
  }
}

/** Corps de la reponse, en s'arretant des que `maxBytes` est depasse. */
async function readCapped(res: Response, maxBytes: number, path: string): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel();
    throw new AzdoError(`Artefact trop volumineux (${Math.round(declared / 1e6)} Mo) : ${path}`, path, res.status);
  }
  if (!res.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.length;
    if (total > maxBytes) throw new AzdoError(`Artefact trop volumineux (plus de ${Math.round(maxBytes / 1e6)} Mo) : ${path}`, path, res.status);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
