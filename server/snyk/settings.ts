/**
 * Reglages du module Snyk : section "snyk" de server/config.js (DEFAULTS), surchargeable
 * dans config/brands.json. Valides ici pour que le reste du code manipule un objet sur.
 */

export type ProjectCategory = 'runtime' | 'tooling' | 'excluded';
export const PROJECT_CATEGORIES: readonly ProjectCategory[] = ['runtime', 'tooling', 'excluded'];

export interface SnykSettings {
  /** Interface web Snyk de la region (liens vers les projets et issues). */
  appUrl: string;
  /** Slug de l'org (URL de l'interface) quand l'API ne le donne pas, distinct de SNYK_ORG_ID. */
  orgSlug: string;
  /**
   * Orgs suivies (nom ou slug, sans casse) parmi celles du groupe. Null : toutes.
   * Un "pole" de l'onglet Snyk = une org (Front, Api, Devops).
   */
  orgs: string[] | null;
  /** Repos ecartes, nom Snyk exact ("Brand Sites/Web.Testing"). Tous les autres sont suivis. */
  excludeRepos: string[];
  /** Categorie par projet (nom Snyk complet "repo:fichier", ou nom du repo). Defaut : runtime. */
  categories: Record<string, ProjectCategory>;
  /** Collecte automatique : intervalle, et delai apres le demarrage du serveur. 0 = desactive. */
  intervalMinutes: number;
  startupDelayMs: number;
  /** Fichier SQLite, relatif a la racine du projet. */
  dbPath: string;
  /** Duree de conservation des snapshots et evenements. */
  retentionDays: number;
  /** Delai minimal entre deux collectes declenchees depuis l'interface. */
  manualCooldownMs: number;
}

export class SnykSettingsError extends Error {
  constructor(message: string) {
    super(`config snyk : ${message}`);
    this.name = 'SnykSettingsError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(raw: Record<string, unknown>, key: string): string {
  const value = raw[key];
  if (typeof value !== 'string' || !value.trim()) throw new SnykSettingsError(`"${key}" doit etre une chaine non vide`);
  return value.trim();
}

function num(raw: Record<string, unknown>, key: string, min: number): number {
  const value = raw[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) {
    throw new SnykSettingsError(`"${key}" doit etre un nombre >= ${min}`);
  }
  return value;
}

function stringList(raw: Record<string, unknown>, key: string): string[] | null {
  const value = raw[key];
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || !value.every((v): v is string => typeof v === 'string' && v.trim().length > 0)) {
    throw new SnykSettingsError(`"${key}" doit etre une liste de chaines non vides`);
  }
  return value.map((v) => v.trim());
}

export function parseSnykSettings(raw: unknown): SnykSettings {
  if (!isRecord(raw)) throw new SnykSettingsError('section absente');
  const excludeRepos = stringList(raw, 'excludeRepos') ?? [];
  const orgs = stringList(raw, 'orgs');
  if (orgs && !orgs.length) throw new SnykSettingsError('"orgs" vide : retirer la cle pour suivre toutes les orgs du groupe');
  if ('repos' in raw) {
    throw new SnykSettingsError('"repos" n\'existe plus : tous les repos des orgs suivies le sont, sauf "excludeRepos"');
  }
  const categoriesRaw = raw.categories ?? {};
  if (!isRecord(categoriesRaw)) throw new SnykSettingsError('"categories" doit etre un objet { nom: categorie }');
  const categories: Record<string, ProjectCategory> = {};
  for (const [name, category] of Object.entries(categoriesRaw)) {
    if (!PROJECT_CATEGORIES.includes(category as ProjectCategory)) {
      throw new SnykSettingsError(`categorie inconnue pour "${name}" : ${String(category)} (attendu : ${PROJECT_CATEGORIES.join(', ')})`);
    }
    categories[name] = category as ProjectCategory;
  }
  return {
    appUrl: new URL(str(raw, 'appUrl')).origin,
    orgSlug: str(raw, 'orgSlug'),
    orgs,
    excludeRepos,
    categories,
    intervalMinutes: num(raw, 'intervalMinutes', 0),
    startupDelayMs: num(raw, 'startupDelayMs', 0),
    dbPath: str(raw, 'dbPath'),
    retentionDays: num(raw, 'retentionDays', 1),
    manualCooldownMs: num(raw, 'manualCooldownMs', 0),
  };
}
