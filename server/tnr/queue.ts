/**
 * Relance d'un pipeline TNR : la seule ecriture de l'onglet TNR, isolee du lecteur (azdo.ts, GET seulement).
 *
 * Une seule requete possible : POST /build/builds (Builds - Queue), qui met en file un nouveau run
 * d'une definition, comme « Run pipeline » dans Azure. Elle marche pour les pipelines YAML et classiques.
 * https://learn.microsoft.com/en-us/rest/api/azure/devops/build/builds/queue?view=azure-devops-rest-7.1
 * Scope necessaire : Build (Read & execute), vso.build_execute.
 *
 * Le service (service.ts) ne l'appelle que pour une definition suivie dans config.tnr, sans run en cours.
 * Le PAT ne passe que dans l'en-tete Authorization : jamais dans une URL, un message ou un log.
 */
import { AzdoError, type FetchLike } from './azdo.ts';
import type { AzBuild } from './types.ts';

export interface BuildQueue {
  queue(definitionId: number, sourceBranch: string | null): Promise<AzBuild>;
}

const EXECUTE_HINT = 'Le PAT doit avoir le scope Build (Read & execute) pour relancer un pipeline.';

export class AzdoBuildQueue implements BuildQueue {
  readonly #url: string;
  readonly #auth: string;
  readonly #fetch: FetchLike;

  constructor(options: { org: string; project: string; pat: string; fetch?: FetchLike }) {
    if (!options.org || !options.project || !options.pat) throw new AzdoError('AZDO_ORG, AZDO_PROJECT et AZDO_PAT sont requis pour relancer un TNR.', '');
    this.#url = `https://dev.azure.com/${encodeURIComponent(options.org)}/${encodeURIComponent(options.project)}/_apis/build/builds?api-version=7.1`;
    this.#auth = `Basic ${Buffer.from(`:${options.pat}`).toString('base64')}`;
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
  }

  async queue(definitionId: number, sourceBranch: string | null): Promise<AzBuild> {
    const path = '/build/builds';
    if (!Number.isSafeInteger(definitionId) || definitionId <= 0) throw new AzdoError('Definition invalide', path);
    let res: Response;
    try {
      res = await this.#fetch(this.#url, {
        method: 'POST',
        headers: { Authorization: this.#auth, Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ definition: { id: definitionId }, ...(sourceBranch ? { sourceBranch } : {}) }),
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
      });
    } catch (cause) {
      throw new AzdoError(`Connexion a Azure DevOps impossible (${path})`, path, undefined, cause);
    }
    const body = await res.text();
    if (res.status === 203 || (res.status >= 300 && res.status < 400) || body.trimStart().startsWith('<')) {
      throw new AzdoError(`Azure DevOps a renvoye une page de connexion : PAT invalide ou expire. ${EXECUTE_HINT}`, path, res.status);
    }
    if (res.status === 401 || res.status === 403) throw new AzdoError(`Relance refusee par Azure DevOps (HTTP ${res.status}). ${EXECUTE_HINT}`, path, res.status);
    if (!res.ok) {
      // Message d'Azure (ex. pipeline desactive), sans le PAT qui n'y figure jamais ; tronque par prudence.
      let detail = '';
      try {
        detail = String((JSON.parse(body) as { message?: unknown }).message ?? '').slice(0, 300);
      } catch {
        detail = '';
      }
      throw new AzdoError(`Azure DevOps a refuse la relance (HTTP ${res.status})${detail ? ` : ${detail}` : ''}`, path, res.status);
    }
    try {
      return JSON.parse(body) as AzBuild;
    } catch (cause) {
      throw new AzdoError('Reponse illisible d\'Azure DevOps apres la relance', path, res.status, cause);
    }
  }
}
