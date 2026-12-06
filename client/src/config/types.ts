export type EnvLayout = 'split' | 'legacy' | 'mixed' | 'other' | 'unknown';

export interface LibEnv {
  key: string;
  stage: string;
  /** split = Global + groupe par brand ; legacy = ancien groupe unique. */
  layout: EnvLayout;
}

export interface LibBrand {
  key: string;
  name: string;
  color: string | null;
  prefix: string;
  label: string;
  pipeline: string | null;
  error: string | null;
}

export interface LibKey {
  key: string;
  /** Environnements où la clé existe en commun (sans préfixe). */
  globalEnvs: string[];
  /** Brands qui ont une valeur spécifique, sur au moins un environnement. */
  brandKeys: string[];
  envs: string[];
}

export interface LibGroup {
  id: number;
  name: string;
  description: string;
  variableCount: number;
  modifiedOn: string | null;
  modifiedBy: string | null;
  hasSecrets: boolean;
  /** Stages des 7 CD qui lisent ce groupe. */
  usedBy: { brandKey: string; env: string }[];
}

export interface Overview {
  loadedAt: string;
  mock: boolean;
  groupPrefix: string;
  environments: LibEnv[];
  brands: LibBrand[];
  keys: LibKey[];
  groups: LibGroup[];
}

export interface Holder {
  origin: 'global' | 'brand';
  groupId: number;
  groupName: string;
  variableName: string;
  isSecret: boolean;
  value: string | null;
}

export type Precedence = 'brand' | 'global' | 'unknown';

export type Cell =
  | { state: 'absent'; precedence: Precedence }
  | { state: 'error'; error: string }
  | ({ state: 'present'; precedence: Precedence; shadowed: Holder[]; duplicate: boolean } & Holder);

export type PresentCell = Extract<Cell, { state: 'present' }>;

export interface Matrix {
  key: string;
  loadedAt: string;
  environments: string[];
  rows: { brandKey: string; cells: Record<string, Cell> }[];
}

export type Scope = 'global' | 'brand';

export type Intent =
  | { op: 'set'; groupId: number; variableName: string; value: string }
  | { op: 'add'; key: string; scope: Scope; brandKeys?: string[]; values: Record<string, string> }
  | { op: 'delete'; key: string; scope: Scope; brandKeys?: string[]; envs: string[] }
  | { op: 'copy'; items: CopyItem[] }
  | { op: 'deleteGroup'; groupId: number }
  | {
      op: 'editGroup';
      groupId: number;
      set?: Record<string, string>;
      remove?: string[];
      add?: Record<string, string>;
    };

/** Une case a ecrire par duplication. brandKey null = commune. */
export interface CopyItem {
  key: string;
  brandKey: string | null;
  env: string;
  value: string;
}

/** D'ou part une duplication. Sans env, la premiere valeur existante sert de source. */
export interface DuplicateSource {
  key: string;
  brandKey?: string | null;
  env?: string;
}

/** Valeurs brutes d'une cle dans les groupes cibles (value null = absente). */
export interface KeyGrid {
  key: string;
  rows: { brandKey: string | null; cells: Record<string, { groupName: string | null; value: string | null; error: string | null }> }[];
}

export interface GroupDetail {
  id: number;
  name: string;
  description: string;
  modifiedOn: string | null;
  modifiedBy: string | null;
  hasSecrets: boolean;
  /** Préfixe attendu si c'est le groupe d'une brand ("brand1"). */
  brandPrefix: string | null;
  variables: { name: string; value: string | null; isSecret: boolean }[];
}

export interface Change {
  groupId: number;
  groupName: string;
  variableName: string;
  action: 'update' | 'add' | 'delete';
  before: string | null;
  after: string | null;
}

export interface Impact {
  env: string;
  brandKeys: string[];
}

export interface Plan {
  intent: Intent;
  title: string;
  changes: Change[];
  groupDelete: { groupId: number; groupName: string; variableCount: number } | null;
  expected: Record<string, string | null>;
  impact: Impact[];
  warnings: string[];
}

export interface ApplyResult {
  ok: boolean;
  steps: string[];
  impact: Impact[];
}

export interface SplitPlan {
  env: string;
  stage: string;
  sourceName: string;
  source: { id: number; name: string; count: number } | null;
  groups: { label: string; name: string; exists: boolean; count: number }[];
  pipelines: { brandKey: string; name: string; label: string; linked: boolean }[];
  errors: string[];
  done: boolean;
}

export interface ReleaseOptions {
  env: string;
  stage: string;
  brands: { brandKey: string; latest: string | null; error: string | null }[];
  versions: { version: string; createdOn: string; availableIn: string[] }[];
  defaultVersion: string | null;
}

export interface ReleaseResults {
  env: string;
  version: string;
  results: {
    brandKey: string;
    ok: boolean;
    releaseId: number | null;
    releaseName: string | null;
    webUrl: string | null;
    deployed: boolean;
    error: string | null;
  }[];
}
