/**
 * Types des reponses JSON:API de l'API REST Snyk (version 2024-10-15).
 *
 * Derives de la reference officielle et verifies sur les reponses reelles de l'org "front" (region EU) :
 * - Projects : https://docs.snyk.io/snyk-api/reference/projects
 * - Issues   : https://docs.snyk.io/snyk-api/reference/issues
 * - Format   : https://docs.snyk.io/snyk-api/rest-api/about-the-rest-api (JSON:API, pagination par curseur)
 *
 * Les champs facultatifs dans la doc ou absents de certains types d'issues sont marques optionnels.
 * Pour les listes de valeurs que Snyk peut etendre (type d'issue, type de projet...), le type accepte
 * les valeurs connues et aussi une chaine quelconque, pour ne pas casser a l'ajout d'une valeur.
 */

/** Chaine quelconque, en gardant l'autocompletion sur les valeurs connues. */
type Open<T extends string> = T | (string & {});

// ---------------------------------------------------------------------------
// Enveloppe JSON:API
// ---------------------------------------------------------------------------

export interface JsonApiLinks {
  self?: string;
  first?: string;
  last?: string;
  prev?: string;
  /** Chemin relatif (ex. "/rest/orgs/.../issues?...&starting_after=...") ou absent sur la derniere page. */
  next?: string;
}

export interface JsonApiRelationship<TType extends string = string> {
  data: { id: string; type: TType };
  links?: { related?: string };
}

export interface JsonApiResource<TType extends string, TAttributes, TRelationships = undefined, TMeta = undefined> {
  id: string;
  type: TType;
  attributes: TAttributes;
  relationships?: TRelationships;
  meta?: TMeta;
}

export interface JsonApiListDocument<TResource> {
  jsonapi?: { version: string };
  data: TResource[];
  links?: JsonApiLinks;
}

/** Element de `errors[]` d'une reponse en erreur (catalogue : https://docs.snyk.io/scan-with-snyk/error-catalog). */
export interface JsonApiErrorObject {
  id?: string;
  status: string;
  code?: string;
  title?: string;
  detail?: string;
  source?: { pointer?: string; parameter?: string };
  links?: { about?: string };
}

export interface JsonApiErrorDocument {
  jsonapi?: { version: string };
  errors: JsonApiErrorObject[];
}

// ---------------------------------------------------------------------------
// Projects : GET /orgs/{org_id}/projects
// ---------------------------------------------------------------------------

export type ProjectType = Open<
  'sast' | 'npm' | 'yarn' | 'composer' | 'dockerfile' | 'nuget' | 'maven' | 'gradle' | 'pip' | 'poetry' | 'gomodules' | 'apk' | 'deb' | 'rpm'
>;
export type ProjectStatus = Open<'active' | 'inactive'>;

export interface ProjectAttributes {
  name: string;
  type: ProjectType;
  /** Fichier de manifeste ("site/package.json"), vide pour un projet Code (sast). */
  target_file: string;
  /** Branche analysee ("master", "main"). */
  target_reference: string | null;
  origin: Open<'azure-repos' | 'github' | 'gitlab' | 'bitbucket-cloud' | 'cli' | 'api'>;
  created: string;
  status: ProjectStatus;
  business_criticality?: string[];
  environment?: string[];
  lifecycle?: string[];
  tags?: { key: string; value: string }[];
  read_only?: boolean;
  settings?: {
    recurring_tests?: { frequency?: Open<'daily' | 'weekly' | 'never'> };
    pull_requests?: Record<string, unknown>;
  };
}

export interface ProjectRelationships {
  organization: JsonApiRelationship<'org'>;
  target: JsonApiRelationship<'target'>;
  importer?: JsonApiRelationship<'user'>;
  owner?: JsonApiRelationship<'user'>;
}

/** Present seulement avec `meta.latest_issue_counts=true`. */
export interface ProjectMeta {
  latest_issue_counts?: {
    critical: number;
    high: number;
    medium: number;
    low: number;
    updated_at: string;
  };
}

export type Project = JsonApiResource<'project', ProjectAttributes, ProjectRelationships, ProjectMeta>;

export interface ListProjectsQuery {
  /** Ajoute `meta.latest_issue_counts` a chaque projet. */
  latestIssueCounts?: boolean;
  /** Filtre `names` : correspondance exacte (plusieurs noms separes par des virgules cote API). */
  names?: string[];
  /** Filtre `types` (ex. ['sast', 'npm']). */
  types?: ProjectType[];
}

// ---------------------------------------------------------------------------
// Issues : GET /orgs/{org_id}/issues
// ---------------------------------------------------------------------------

export type IssueType = Open<'package_vulnerability' | 'license' | 'code' | 'cloud' | 'config' | 'custom'>;
export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type IssueStatus = Open<'open' | 'resolved'>;

export interface IssueClass {
  id: string;
  source: Open<'CWE'>;
  type: Open<'weakness' | 'compliance' | 'rule-category'>;
}

export interface IssueProblem {
  id: string;
  source: Open<'NVD' | 'SNYK' | 'GHSA'>;
  type: Open<'vulnerability' | 'rule'>;
  url?: string;
  updated_at?: string;
}

export interface IssueSeverity {
  level: Severity;
  source: string;
  score?: number | null;
  vector?: string | null;
  version?: string;
  modification_time?: string;
}

export interface DependencyRepresentation {
  dependency: { package_name: string; package_version: string };
}

export interface SourceLocationRepresentation {
  sourceLocation: {
    file: string;
    commit_id?: string;
    region?: { start: { line: number; column: number }; end: { line: number; column: number } };
  };
}

export interface ResourcePathRepresentation {
  resourcePath: string;
}

export type IssueRepresentation = DependencyRepresentation | SourceLocationRepresentation | ResourcePathRepresentation;

export interface IssueCoordinate {
  created_at?: string;
  updated_at?: string;
  last_introduced_at?: string;
  last_resolved_at?: string;
  /** Ex. "DISAPPEARED" : l'issue n'apparait plus au dernier scan. */
  last_resolved_details?: string;
  state?: Open<'open' | 'resolved'>;
  is_fixable_manually?: boolean;
  is_fixable_snyk?: boolean;
  is_fixable_upstream?: boolean;
  is_patchable?: boolean;
  is_pinnable?: boolean;
  is_upgradeable?: boolean;
  reachability?: Open<'function' | 'package' | 'no-info' | 'not-applicable'>;
  remedies?: { type: string; description?: string }[];
  representations?: IssueRepresentation[];
}

export interface IssueAttributes {
  key: string;
  title: string;
  type: IssueType;
  status: IssueStatus;
  ignored: boolean;
  effective_severity_level: Severity;
  created_at: string;
  updated_at: string;
  description?: string;
  /** Snyk Code : identifiant stable de l'issue a travers les scans. */
  key_asset?: string;
  project_status?: string;
  source_type?: string;
  classes?: IssueClass[];
  coordinates?: IssueCoordinate[];
  problems?: IssueProblem[];
  severities?: IssueSeverity[];
  risk?: { factors: unknown[]; score?: { model: string; value: number } };
  exploit_details?: { maturity_levels?: { format: string; level: string }[]; sources?: string[] };
  /** Present quand status === 'resolved' (type constate : "disappeared"). */
  resolution?: { type: Open<'disappeared'>; resolved_at?: string; details?: string };
}

export interface IssueRelationships {
  organization: JsonApiRelationship<'organization'>;
  /** Le projet Snyk qui porte l'issue (scan_item.data.type === 'project'). */
  scan_item: JsonApiRelationship<Open<'project' | 'environment'>>;
}

export type Issue = JsonApiResource<'issue', IssueAttributes, IssueRelationships>;

export interface ListIssuesQuery {
  type?: IssueType;
  status?: IssueStatus;
  ignored?: boolean;
  /** Filtre `effective_severity_level`, plusieurs valeurs possibles. */
  severities?: Severity[];
  /** Filtre `scan_item.id` (+ `scan_item.type=project`) : issues d'un seul projet. */
  projectId?: string;
  createdAfter?: string;
  createdBefore?: string;
  updatedAfter?: string;
  updatedBefore?: string;
}

// ---------------------------------------------------------------------------
// Orgs : GET /groups/{group_id}/orgs, GET /orgs
// ---------------------------------------------------------------------------

export interface OrgAttributes {
  name: string;
  /** Slug des URL de l'interface ("front", "api-a1B2c3D4e5F6g7H8i9J0"). */
  slug: string;
  group_id?: string;
  is_personal?: boolean;
}

export type Org = JsonApiResource<'org', OrgAttributes>;
