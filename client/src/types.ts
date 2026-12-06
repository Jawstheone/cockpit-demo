export type BrandStatus =
  | 'pending'
  | 'triggering'
  | 'queued'
  | 'deploying'
  | 'deployed'
  | 'checking'
  | 'up'
  | 'failed'
  | 'skipped';

export interface CatalogBrand {
  key: string;
  name: string;
  pipeline: string | null;
  url: string | null;
  /** URL du site de production, pour valider apres le swap. */
  prodUrl: string | null;
  color: string | null;
  definitionId: number;
  definitionUrl: string | null;
  prodVersion: string | null;
  preprodVersion: string | null;
  candidateCount: number;
  error: string | null;
}

export interface VersionCandidate {
  version: string;
  releaseId: number;
  releaseName: string;
  createdOn: string;
  environmentId: number;
  environmentStatus: string;
  webUrl: string;
  /** Nombre de releases de cette CD portant ce meme numero de build.
   *  > 1 signifie qu'on a choisi la plus recente. */
  releaseCount: number;
}

export interface VersionEntry {
  version: string;
  createdOn: string;
  availableIn: string[];
  missingIn: string[];
  complete: boolean;
  isPreprod: boolean;
  byBrand: Record<string, VersionCandidate>;
}

export interface Catalog {
  generatedAt: string;
  mock: boolean;
  brands: CatalogBrand[];
  versions: VersionEntry[];
  defaultVersion: string | null;
  /** Version en prod : information seule, jamais livrable. */
  prod: { version: string | null; uniform: boolean; versions: string[] };
  /** Pourquoi la liste est vide, quand elle l'est. */
  emptyReason: 'connection' | 'no-prod' | 'up-to-date' | null;
  /** Anomalies non bloquantes à afficher (prod introuvable, prod hétérogène…). */
  warnings: string[];
}

export interface RunBrand {
  key: string;
  name: string;
  color: string | null;
  url: string | null;
  definitionId: number;
  status: BrandStatus;
  message: string | null;
  releaseId: number | null;
  releaseName: string | null;
  environmentId: number | null;
  webUrl: string | null;
  healthAttempts: number;
  healthStatus: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
}

export interface Run {
  id: string;
  version: string;
  state: 'idle' | 'running' | 'finished';
  outcome: 'success' | 'partial' | 'failure' | null;
  mock: boolean;
  startedAt: string;
  finishedAt: string | null;
  error?: string;
  /** Livraison relue depuis le disque au demarrage du serveur. */
  restored?: boolean;
  /** Le suivi a ete coupe en cours de route par un arret du serveur. */
  interrupted?: boolean;
  approvalWarning: {
    count: number;
    message: string;
    items: { releaseName: string | null; stage: string | null }[];
  } | null;
  brands: RunBrand[];
}

export interface HealthResult {
  key: string;
  ok: boolean;
  status: number | null;
  error: string | null;
}

/** Etat d'une brand quand aucune livraison n'est en cours : deduit de ce
 *  qu'Azure dit reellement, pas de ce que cette session a fait. */
export type DerivedState = 'up-to-date' | 'to-deploy' | 'absent' | 'error';

export interface BrandRow {
  brand: CatalogBrand;
  candidate: VersionCandidate | null;
  target: string | null;
  derived: DerivedState;
  /** La prod porte-t-elle deja la version selectionnee ? (= swap effectue) */
  swapped: boolean;
  run: RunBrand | null;
  health: HealthResult | null;
  prodHealth: HealthResult | null;
}

export interface ConfigIssue {
  level: 'warn' | 'error';
  message: string;
}

export interface ServerStatus {
  ok: boolean;
  /** Instance de demonstration publique : donnees fictives, aucun appel externe. */
  demo?: boolean;
  mock: boolean;
  org: string;
  project: string;
  configFile: string;
  issues: ConfigIssue[];
  browser: { path: string | null; family: string | null; exists: boolean };
  stages: { preprod: string; prod: string };
  healthCheck: { enabled: boolean; path: string; timeoutMs: number };
}
