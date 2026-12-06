/**
 * Librairies (variable groups) des 7 CD.
 *
 * Principe, repris des scripts PowerShell :
 *  - on ne devine jamais un nom de groupe : on lit les groupes REELLEMENT lies
 *    au stage de chaque environnement dans la definition de chaque CD ;
 *  - toute ecriture passe par un recapitulatif (plan) que l'utilisateur
 *    confirme ; au moment d'appliquer, le plan est recalcule sur des donnees
 *    fraiches et doit etre identique, sinon on s'arrete ;
 *  - un PUT remplace le groupe ENTIER : on relit juste avant, on ecrit, on
 *    relit, et on verifie que rien d'autre n'a bouge. Arret au premier probleme.
 *
 * Conventions de nommage :
 *  - VAR-Sites-Front-<Env>-Global : variables communes, sans prefixe ;
 *  - VAR-Sites-Front-<Env>-<Brand> : variables "<prefix>:<cle>" d'une brand ;
 *  - VAR-Sites-Front-<Env> : ancien groupe unique (avant decoupage).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config, ROOT } from './config.js';
import {
  listVariableGroups,
  getVariableGroup,
  addVariableGroup,
  updateVariableGroup,
  deleteVariableGroup,
  listReleaseDefinitions,
  getReleaseDefinition,
  updateReleaseDefinition,
  listReleases,
  createRelease,
  deployStage,
  findStage,
  releaseVersion,
  releaseWebUrl,
} from './client.js';
import { invalidateCatalog } from './versions.js';
import { sessionState } from './session.js';

const ENVS = config.library.environments;
const PREFIX = config.library.groupPrefix;
const AUDIT_FILE = path.join(ROOT, 'config-audit.log');
const BACKUP_DIR = path.join(ROOT, 'backups');
const CACHE_TTL_MS = 30_000;

/** Champs qu'Azure met a jour tout seul a chaque sauvegarde d'une definition. */
const IGNORED_ON_COMPARE = new Set([
  'revision', 'modifiedOn', 'modifiedBy', 'lastRelease', '_links', 'url',
  'currentRelease', 'badgeUrl', 'imageUrl',
]);

export class LibraryError extends Error {
  constructor(message, status = 400, steps = []) {
    super(message);
    this.status = status;
    this.steps = steps;
  }
}

/* ------------------------------------------------------------------ */
/* Modele                                                              */
/* ------------------------------------------------------------------ */

/** Modele en cache et ecriture en cours : par session en demo (server/session.js). */
const S = sessionState(() => ({ cache: { at: 0, data: null, promise: null }, writing: false }));

export function invalidateLibrary() {
  S().cache = { at: 0, data: null, promise: null };
}

async function loadModel({ force = false } = {}) {
  if (!force && S().cache.data && Date.now() - S().cache.at < CACHE_TTL_MS) return S().cache.data;
  if (!force && S().cache.promise) return S().cache.promise;
  const promise = buildModel().then(
    (data) => {
      S().cache = { at: Date.now(), data, promise: null };
      return data;
    },
    (error) => {
      S().cache.promise = null;
      throw error;
    },
  );
  S().cache.promise = promise;
  return promise;
}

function substitutionPrefixes(stage) {
  return (stage.deployPhases ?? [])
    .flatMap((phase) => phase.workflowTasks ?? [])
    .filter((task) => task.enabled !== false && /substitution/i.test(task.name ?? ''))
    .map((task) => String(task.inputs?.variablesPrefix ?? ''));
}

async function buildModel() {
  const [rawGroups, brands] = await Promise.all([
    listVariableGroups(),
    Promise.all(
      config.brands.map(async (brand) => {
        try {
          const definition = await getReleaseDefinition(brand.definitionId);
          if (!definition) throw new Error(`definition ${brand.definitionId} introuvable`);
          const stages = {};
          for (const env of ENVS) {
            const stage = findStage(definition.environments ?? [], env.stage);
            if (!stage) {
              stages[env.key] = { error: `stage « ${env.stage} » introuvable` };
              continue;
            }
            const prefixes = substitutionPrefixes(stage);
            const g = prefixes.indexOf('');
            const b = prefixes.lastIndexOf(brand.library.prefix);
            stages[env.key] = {
              stageId: stage.id,
              stageName: stage.name,
              groupIds: [...(stage.variableGroups ?? [])],
              definitionGroupIds: [...(definition.variableGroups ?? [])],
              prefixes,
              // L'etape de substitution qui passe en dernier gagne.
              precedence: g >= 0 && b >= 0 ? (b > g ? 'brand' : 'global') : 'unknown',
            };
          }
          return { brand, definition, stages, error: null };
        } catch (error) {
          return { brand, definition: null, stages: {}, error: error.message };
        }
      }),
    ),
  ]);
  const groups = rawGroups.filter((g) => g.name?.startsWith(PREFIX));
  return {
    loadedAt: new Date().toISOString(),
    groups,
    groupsById: new Map(groups.map((g) => [g.id, g])),
    brands,
  };
}

function envOf(key) {
  const env = ENVS.find((e) => e.key === key);
  if (!env) throw new LibraryError(`Environnement inconnu : ${key}`);
  return env;
}

function entryOf(model, brandKey) {
  const entry = model.brands.find((b) => b.brand.key === brandKey);
  if (!entry) throw new LibraryError(`Brand inconnue : ${brandKey}`);
  return entry;
}

/** Groupes geres lus par un stage (stage + niveau definition). */
function linkedGroups(model, stage) {
  if (!stage?.groupIds) return [];
  return [...stage.groupIds, ...stage.definitionGroupIds]
    .map((id) => model.groupsById.get(id))
    .filter(Boolean);
}

function has(group, name) {
  return !!group.variables && Object.prototype.hasOwnProperty.call(group.variables, name);
}

/** "brand1:a.b" -> { key: "a.b", brandKey: "brand-1" } ; "a.b" -> { key, brandKey: null } */
function splitName(name) {
  const match = /^([^:.]+):(.+)$/.exec(name);
  if (match) {
    const brand = config.brands.find((b) => b.library.prefix === match[1]);
    if (brand) return { key: match[2], brandKey: brand.key };
  }
  return { key: name, brandKey: null };
}

function variableNameFor(key, brandKey) {
  if (!brandKey) return key;
  return `${config.brands.find((b) => b.key === brandKey).library.prefix}:${key}`;
}

function hasSecret(group) {
  return Object.values(group.variables ?? {}).some((v) => v?.isSecret);
}

function assertWritable(group) {
  if (!group.name?.startsWith(PREFIX)) throw new LibraryError(`${group.name} n'est pas un groupe géré (${PREFIX}*).`);
  if (hasSecret(group)) {
    throw new LibraryError(
      `${group.name} contient une variable secrète : Azure ne renvoie pas sa valeur, une écriture l'effacerait. Modifie ce groupe dans le portail.`,
    );
  }
}

function layoutOf(model, env) {
  const kinds = model.brands.map((entry) => {
    const stage = entry.stages[env.key];
    if (!stage?.groupIds) return 'unknown';
    const names = stage.groupIds.map((id) => model.groupsById.get(id)?.name ?? `#${id}`).sort();
    const split = [`${PREFIX}${env.key}-Global`, `${PREFIX}${env.key}-${entry.brand.library.label}`].sort();
    if (names.join('|') === split.join('|')) return 'split';
    if (names.length === 1 && names[0] === `${PREFIX}${env.key}`) return 'legacy';
    return 'other';
  });
  if (kinds.includes('unknown')) return 'unknown';
  return kinds.every((k) => k === kinds[0]) ? kinds[0] : 'mixed';
}

/* ------------------------------------------------------------------ */
/* Lecture                                                             */
/* ------------------------------------------------------------------ */

export async function getOverview({ force = false } = {}) {
  const model = await loadModel({ force });
  const keys = new Map();
  const usage = new Map();

  for (const entry of model.brands) {
    for (const env of ENVS) {
      const stage = entry.stages[env.key];
      if (!stage?.groupIds) continue;
      for (const id of [...stage.groupIds, ...stage.definitionGroupIds]) {
        if (!usage.has(id)) usage.set(id, []);
        usage.get(id).push({ brandKey: entry.brand.key, env: env.key });
      }
      for (const group of linkedGroups(model, stage)) {
        for (const name of Object.keys(group.variables ?? {})) {
          const { key, brandKey } = splitName(name);
          if (brandKey && brandKey !== entry.brand.key) continue;
          if (!keys.has(key)) keys.set(key, { key, global: new Set(), brands: new Set(), envs: new Set() });
          const k = keys.get(key);
          k.envs.add(env.key);
          if (brandKey) k.brands.add(brandKey);
          else k.global.add(env.key);
        }
      }
    }
  }

  return {
    loadedAt: model.loadedAt,
    mock: config.mock,
    groupPrefix: PREFIX,
    environments: ENVS.map((env) => ({ key: env.key, stage: env.stage, layout: layoutOf(model, env) })),
    brands: model.brands.map((entry) => ({
      key: entry.brand.key,
      name: entry.brand.name,
      color: entry.brand.color ?? null,
      prefix: entry.brand.library.prefix,
      label: entry.brand.library.label,
      pipeline: entry.definition?.name ?? entry.brand.pipeline ?? null,
      error: entry.error,
    })),
    keys: [...keys.values()]
      .map((k) => ({
        key: k.key,
        globalEnvs: ENVS.map((e) => e.key).filter((e) => k.global.has(e)),
        brandKeys: [...k.brands],
        envs: ENVS.map((e) => e.key).filter((e) => k.envs.has(e)),
      }))
      .sort((a, b) => a.key.localeCompare(b.key)),
    groups: model.groups
      .map((g) => ({
        id: g.id,
        name: g.name,
        description: g.description ?? '',
        variableCount: Object.keys(g.variables ?? {}).length,
        modifiedOn: g.modifiedOn ?? null,
        modifiedBy: g.modifiedBy?.displayName ?? null,
        hasSecrets: hasSecret(g),
        usedBy: usage.get(g.id) ?? [],
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Une librairie et toutes ses variables, pour l'editer sans passer par la recherche. */
export async function getGroup(groupId, { force = false } = {}) {
  const model = await loadModel({ force });
  const group = model.groupsById.get(Number(groupId));
  if (!group) throw new LibraryError('Groupe introuvable.', 404);
  const owner = config.brands.find((b) => ENVS.some((e) => group.name === `${PREFIX}${e.key}-${b.library.label}`));
  return {
    id: group.id,
    name: group.name,
    description: group.description ?? '',
    modifiedOn: group.modifiedOn ?? null,
    modifiedBy: group.modifiedBy?.displayName ?? null,
    hasSecrets: hasSecret(group),
    brandPrefix: owner?.library.prefix ?? null,
    variables: Object.entries(group.variables ?? {})
      .map(([name, v]) => ({ name, value: v.isSecret ? null : String(v.value ?? ''), isSecret: !!v.isSecret }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

function resolveCell(model, entry, envKey, key) {
  if (entry.error) return { state: 'error', error: entry.error };
  const stage = entry.stages[envKey];
  if (!stage || stage.error) return { state: 'error', error: stage?.error ?? 'stage inconnu' };
  const groups = linkedGroups(model, stage);
  const holders = (name, origin) =>
    groups.filter((g) => has(g, name)).map((g) => ({
      origin,
      groupId: g.id,
      groupName: g.name,
      variableName: name,
      isSecret: !!g.variables[name].isSecret,
      value: g.variables[name].isSecret ? null : String(g.variables[name].value ?? ''),
    }));
  const common = holders(key, 'global');
  const specific = holders(variableNameFor(key, entry.brand.key), 'brand');
  if (!common.length && !specific.length) return { state: 'absent', precedence: stage.precedence };
  const brandWins = stage.precedence !== 'global';
  const ordered = specific.length && (brandWins || !common.length) ? [...specific, ...common] : [...common, ...specific];
  const [effective, ...shadowed] = ordered;
  return {
    state: 'present',
    ...effective,
    precedence: stage.precedence,
    shadowed,
    duplicate: common.length > 1 || specific.length > 1,
  };
}

export async function getKeyMatrix(key, { force = false } = {}) {
  if (!key) throw new LibraryError('clé manquante');
  const model = await loadModel({ force });
  return {
    key,
    loadedAt: model.loadedAt,
    environments: ENVS.map((e) => e.key),
    rows: model.brands.map((entry) => ({
      brandKey: entry.brand.key,
      cells: Object.fromEntries(ENVS.map((env) => [env.key, resolveCell(model, entry, env.key, key)])),
    })),
  };
}

/* ------------------------------------------------------------------ */
/* Plans                                                               */
/* ------------------------------------------------------------------ */

function normalizeValue(value) {
  const text = String(value ?? '');
  // La substitution ne lit un booleen qu'en minuscules.
  return /^(true|false)$/i.test(text.trim()) ? text.trim().toLowerCase() : text;
}

function validateKey(key) {
  const k = String(key ?? '').trim();
  if (!k) throw new LibraryError('Nom de clé vide.');
  if (/\s/.test(k)) throw new LibraryError('Le nom de clé ne doit pas contenir d’espace.');
  if (splitName(k).brandKey) {
    throw new LibraryError('N’écris pas le préfixe de brand dans le nom : choisis « spécifique » et la brand.');
  }
  return k;
}

/** Le groupe lu par les 7 brands sur cet environnement (Global, ou l'ancien groupe unique). */
function commonTarget(model, envKey) {
  const broken = model.brands.filter((e) => e.error || e.stages[envKey]?.error);
  if (broken.length) {
    throw new LibraryError(`Pipeline illisible en ${envKey} : ${broken.map((e) => e.brand.name).join(', ')}.`);
  }
  const lists = model.brands.map((e) => e.stages[envKey].groupIds);
  const common = lists[0].filter((id) => lists.every((l) => l.includes(id)) && model.groupsById.has(id));
  if (common.length !== 1) {
    throw new LibraryError(`${envKey} : ${common.length} groupe(s) commun(s) aux 7 brands, impossible de choisir où écrire.`);
  }
  return model.groupsById.get(common[0]);
}

/** Le groupe propre a la brand, ou l'ancien groupe unique si l'environnement n'est pas decoupe. */
function brandTarget(model, entry, envKey) {
  if (entry.error || entry.stages[envKey]?.error) {
    throw new LibraryError(`${entry.brand.name} : pipeline illisible en ${envKey}.`);
  }
  const shared = commonTarget(model, envKey);
  const own = entry.stages[envKey].groupIds.filter((id) => id !== shared.id && model.groupsById.has(id));
  if (own.length === 1) return model.groupsById.get(own[0]);
  if (own.length === 0) return shared;
  throw new LibraryError(`${entry.brand.name} ${envKey} : ${own.length} groupes propres, impossible de choisir.`);
}

/** Ou ecrire une cle (commune si brandKey est null) sur un environnement. */
function copyTarget(model, key, brandKey, envKey) {
  envOf(envKey);
  const entry = brandKey ? entryOf(model, brandKey) : null;
  const group = entry ? brandTarget(model, entry, envKey) : commonTarget(model, envKey);
  const variableName = variableNameFor(key, brandKey);
  assertWritable(group);
  if (!has(group, variableName)) {
    // Ne pas creer un doublon d'une variable deja lue depuis un autre groupe.
    const readers = entry ? [entry] : model.brands;
    const other = linkedGroups(model, readers[0].stages[envKey]).find(
      (g) => g.id !== group.id && has(g, variableName) && readers.every((r) => linkedGroups(model, r.stages[envKey]).includes(g)),
    );
    if (other) throw new LibraryError(`${variableName} existe déjà dans ${other.name} (${envKey}).`);
  }
  return { group, variableName };
}

/** Valeurs brutes d'une cle dans chaque groupe cible : ligne commune, puis une ligne par brand. */
export async function getKeyGrid(rawKey, { force = false } = {}) {
  const key = validateKey(rawKey);
  const model = await loadModel({ force });
  const cell = (brandKey, envKey) => {
    try {
      const { group, variableName } = copyTarget(model, key, brandKey, envKey);
      return { groupName: group.name, value: has(group, variableName) ? String(group.variables[variableName].value ?? '') : null, error: null };
    } catch (error) {
      return { groupName: null, value: null, error: error.message };
    }
  };
  return {
    key,
    rows: [null, ...model.brands.map((e) => e.brand.key)].map((brandKey) => ({
      brandKey,
      cells: Object.fromEntries(ENVS.map((e) => [e.key, cell(brandKey, e.key)])),
    })),
  };
}

/** Qui lit cette variable de ce groupe : { env: [brandKey] }. */
function impactOf(model, groupId, variableName) {
  const { brandKey } = splitName(variableName);
  const impact = {};
  for (const entry of model.brands) {
    if (brandKey && entry.brand.key !== brandKey) continue;
    for (const env of ENVS) {
      const stage = entry.stages[env.key];
      if (!stage?.groupIds) continue;
      if ([...stage.groupIds, ...stage.definitionGroupIds].includes(groupId)) {
        (impact[env.key] ??= new Set()).add(entry.brand.key);
      }
    }
  }
  return impact;
}

function mergeImpact(target, impact) {
  for (const [env, keys] of Object.entries(impact)) {
    for (const key of keys) (target[env] ??= new Set()).add(key);
  }
}

/** Pour une ecriture sur une cle commune : les brands ou une valeur specifique l'emporte. */
function shadowWarnings(model, changes) {
  const warnings = [];
  for (const change of changes) {
    const { key, brandKey } = splitName(change.variableName);
    if (brandKey || change.action === 'delete') continue;
    const impact = impactOf(model, change.groupId, change.variableName);
    for (const [envKey, brandKeys] of Object.entries(impact)) {
      const hidden = [...brandKeys].filter((bk) => {
        const entry = entryOf(model, bk);
        const stage = entry.stages[envKey];
        const specific = variableNameFor(key, bk);
        return stage.precedence !== 'global' && linkedGroups(model, stage).some((g) => has(g, specific));
      });
      if (hidden.length) {
        warnings.push(
          `${envKey} : sans effet pour ${hidden.map((bk) => entryOf(model, bk).brand.name).join(', ')} (une valeur spécifique est prioritaire).`,
        );
      }
    }
  }
  return warnings;
}

function planFromChanges(model, intent, title, changes, warnings = []) {
  if (!changes.length) throw new LibraryError('Rien à changer.');
  const impact = {};
  const expected = {};
  for (const change of changes) {
    const group = model.groupsById.get(change.groupId);
    assertWritable(group);
    expected[group.id] = group.modifiedOn ?? null;
    mergeImpact(impact, impactOf(model, change.groupId, change.variableName));
  }
  return {
    intent,
    title,
    changes,
    groupDelete: null,
    expected,
    impact: ENVS.filter((e) => impact[e.key]).map((e) => ({ env: e.key, brandKeys: [...impact[e.key]] })),
    warnings: [...warnings, ...shadowWarnings(model, changes)],
  };
}

async function buildPlan(model, intent) {
  switch (intent?.op) {
    case 'set': {
      const group = model.groupsById.get(Number(intent.groupId));
      if (!group) throw new LibraryError('Groupe introuvable.', 404);
      if (!has(group, intent.variableName)) throw new LibraryError(`${intent.variableName} absente de ${group.name}.`);
      const before = String(group.variables[intent.variableName].value ?? '');
      const after = normalizeValue(intent.value);
      if (before === after) throw new LibraryError('La valeur est identique : rien à changer.');
      return planFromChanges(model, intent, `Modifier ${intent.variableName}`, [
        { groupId: group.id, groupName: group.name, variableName: intent.variableName, action: 'update', before, after },
      ]);
    }

    case 'add': {
      const key = validateKey(intent.key);
      const values = Object.entries(intent.values ?? {}).filter(([, v]) => v !== null && v !== undefined);
      if (!values.length) throw new LibraryError('Aucun environnement choisi.');
      const brandKeys = intent.scope === 'brand' ? [...new Set(intent.brandKeys ?? [])] : [null];
      if (intent.scope === 'brand' && !brandKeys.length) throw new LibraryError('Aucune brand choisie.');
      const changes = [];
      const warnings = [];
      for (const [envKey, value] of values) {
        envOf(envKey);
        for (const brandKey of brandKeys) {
          const group = brandKey ? brandTarget(model, entryOf(model, brandKey), envKey) : commonTarget(model, envKey);
          const variableName = variableNameFor(key, brandKey);
          if (has(group, variableName)) {
            throw new LibraryError(`${variableName} existe déjà dans ${group.name} : modifie-la depuis la matrice.`);
          }
          changes.push({ groupId: group.id, groupName: group.name, variableName, action: 'add', before: null, after: normalizeValue(value) });
        }
        if (brandKeys[0] === null) {
          const withSpecific = model.brands.filter((e) =>
            linkedGroups(model, e.stages[envKey]).some((g) => has(g, variableNameFor(key, e.brand.key))),
          );
          if (withSpecific.length) {
            warnings.push(`${envKey} : valeur spécifique déjà présente pour ${withSpecific.map((e) => e.brand.name).join(', ')} (prioritaire sur la valeur commune).`);
          }
        } else if (linkedGroups(model, entryOf(model, brandKeys[0]).stages[envKey]).some((g) => has(g, key))) {
          warnings.push(`${envKey} : cette clé existe aussi en commun ; la valeur spécifique sera prioritaire.`);
        }
      }
      const where = intent.scope === 'brand' ? `${brandKeys.length} brand(s)` : 'commun';
      return planFromChanges(model, intent, `Ajouter ${key} (${where})`, changes, warnings);
    }

    case 'copy': {
      const items = Array.isArray(intent.items) ? intent.items : [];
      if (!items.length) throw new LibraryError('Aucune case choisie.');
      const order = (item) => ENVS.indexOf(envOf(item.env));
      const seen = new Set();
      const changes = [];
      const warnings = new Set();
      // Dev d'abord, Production en dernier : un echec s'arrete au plus tot.
      for (const item of [...items].sort((a, b) => order(a) - order(b))) {
        const key = validateKey(item.key);
        const brandKey = item.brandKey || null;
        const { group, variableName } = copyTarget(model, key, brandKey, item.env);
        const id = `${group.id}|${variableName}`;
        if (seen.has(id)) throw new LibraryError(`${variableName} est demandée deux fois dans ${group.name}.`);
        seen.add(id);
        const before = has(group, variableName) ? String(group.variables[variableName].value ?? '') : null;
        const after = normalizeValue(item.value);
        if (before === after) continue;
        changes.push({ groupId: group.id, groupName: group.name, variableName, action: before === null ? 'add' : 'update', before, after });
        if (brandKey) {
          const entry = entryOf(model, brandKey);
          const stage = entry.stages[item.env];
          if (linkedGroups(model, stage).some((g) => has(g, key))) {
            warnings.add(
              stage.precedence === 'global'
                ? `${item.env} · ${entry.brand.name} : ${key} existe aussi en commun, et c'est la valeur commune qui est prioritaire.`
                : `${item.env} · ${entry.brand.name} : ${key} existe aussi en commun ; la valeur spécifique est prioritaire.`,
            );
          }
        }
      }
      const keys = [...new Set(items.map((i) => i.key))];
      return planFromChanges(model, intent, `Dupliquer ${keys.length > 1 ? `${keys.length} clés` : keys[0]}`, changes, [...warnings]);
    }

    case 'delete': {
      const key = validateKey(intent.key);
      const envKeys = (intent.envs ?? []).map((e) => envOf(e).key);
      if (!envKeys.length) throw new LibraryError('Aucun environnement choisi.');
      const brandKeys = intent.scope === 'brand' ? [...new Set(intent.brandKeys ?? [])] : null;
      if (brandKeys && !brandKeys.length) throw new LibraryError('Aucune brand choisie.');
      const seen = new Set();
      const changes = [];
      for (const envKey of envKeys) {
        const entries = brandKeys ? brandKeys.map((bk) => entryOf(model, bk)) : model.brands;
        for (const entry of entries) {
          const variableName = brandKeys ? variableNameFor(key, entry.brand.key) : key;
          for (const group of linkedGroups(model, entry.stages[envKey])) {
            const id = `${group.id}|${variableName}`;
            if (!has(group, variableName) || seen.has(id)) continue;
            seen.add(id);
            changes.push({
              groupId: group.id, groupName: group.name, variableName, action: 'delete',
              before: String(group.variables[variableName].value ?? ''), after: null,
            });
          }
        }
      }
      const warnings = [];
      if (brandKeys) {
        for (const envKey of envKeys) {
          const fallback = model.brands.filter(
            (e) => brandKeys.includes(e.brand.key) && linkedGroups(model, e.stages[envKey]).some((g) => has(g, key)),
          );
          if (fallback.length) warnings.push(`${envKey} : ${fallback.map((e) => e.brand.name).join(', ')} ${fallback.length > 1 ? 'reprendront' : 'reprendra'} la valeur commune.`);
        }
      }
      return planFromChanges(model, intent, `Supprimer ${key}`, changes, warnings);
    }

    case 'editGroup': {
      const group = model.groupsById.get(Number(intent.groupId));
      if (!group) throw new LibraryError('Groupe introuvable.', 404);
      const changes = [];
      for (const [name, value] of Object.entries(intent.set ?? {})) {
        if (!has(group, name)) throw new LibraryError(`${name} absente de ${group.name}.`);
        const before = String(group.variables[name].value ?? '');
        const after = normalizeValue(value);
        if (before !== after) changes.push({ groupId: group.id, groupName: group.name, variableName: name, action: 'update', before, after });
      }
      for (const name of intent.remove ?? []) {
        if (!has(group, name)) throw new LibraryError(`${name} absente de ${group.name}.`);
        changes.push({ groupId: group.id, groupName: group.name, variableName: name, action: 'delete', before: String(group.variables[name].value ?? ''), after: null });
      }
      const warnings = [];
      const owner = config.brands.find((b) => ENVS.some((e) => group.name === `${PREFIX}${e.key}-${b.library.label}`));
      const isGlobal = ENVS.some((e) => group.name === `${PREFIX}${e.key}-Global`);
      for (const [rawName, value] of Object.entries(intent.add ?? {})) {
        const name = rawName.trim();
        if (!name) throw new LibraryError('Nom de variable vide.');
        if (/\s/.test(name)) throw new LibraryError(`« ${name} » : pas d'espace dans un nom de variable.`);
        if (has(group, name)) throw new LibraryError(`${name} existe déjà dans ${group.name}.`);
        if (owner && !name.startsWith(`${owner.library.prefix}:`)) {
          warnings.push(`${name} : sans le préfixe « ${owner.library.prefix}: », elle ne sera pas substituée pour ${owner.name}.`);
        }
        if (isGlobal && splitName(name).brandKey) warnings.push(`${name} : variable préfixée dans le groupe commun.`);
        changes.push({ groupId: group.id, groupName: group.name, variableName: name, action: 'add', before: null, after: normalizeValue(value) });
      }
      return planFromChanges(model, intent, `Modifier ${group.name}`, changes, warnings);
    }

    case 'deleteGroup': {
      const group = model.groupsById.get(Number(intent.groupId));
      if (!group) throw new LibraryError('Groupe introuvable.', 404);
      if (!group.name.startsWith(PREFIX)) throw new LibraryError(`${group.name} n'est pas un groupe géré.`);
      const usedBy = await findGroupUsage(group.id);
      if (usedBy.length) {
        throw new LibraryError(`${group.name} est encore lié à : ${usedBy.join(', ')}. Délie-le avant de le supprimer.`, 409);
      }
      const warnings = ['Seules les release pipelines sont vérifiées : un pipeline YAML qui utiliserait ce groupe ne serait pas détecté.'];
      if (hasSecret(group)) warnings.push('Ce groupe contient des secrets : leur valeur ne sera pas dans la sauvegarde.');
      return {
        intent,
        title: `Supprimer le groupe ${group.name}`,
        changes: [],
        groupDelete: { groupId: group.id, groupName: group.name, variableCount: Object.keys(group.variables ?? {}).length },
        expected: { [group.id]: group.modifiedOn ?? null },
        impact: [],
        warnings,
      };
    }

    default:
      throw new LibraryError(`Opération inconnue : ${intent?.op}`);
  }
}

/** Toutes les release definitions du projet (pas seulement les 7) qui lisent ce groupe. */
async function findGroupUsage(groupId) {
  const list = await listReleaseDefinitions();
  const found = [];
  const queue = [...list];
  const workers = Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const item = queue.shift();
      const definition = await getReleaseDefinition(item.id);
      if (!definition) continue;
      if ((definition.variableGroups ?? []).includes(groupId)) found.push(`${definition.name} (toute la pipeline)`);
      for (const env of definition.environments ?? []) {
        if ((env.variableGroups ?? []).includes(groupId)) found.push(`${definition.name} [${env.name}]`);
      }
    }
  });
  await Promise.all(workers);
  return found.sort();
}

export async function planChange(intent) {
  return buildPlan(await loadModel({ force: true }), intent);
}

/* ------------------------------------------------------------------ */
/* Application                                                         */
/* ------------------------------------------------------------------ */

function fingerprint(plan) {
  return JSON.stringify({
    changes: plan.changes
      .map((c) => [c.groupId, c.variableName, c.action, c.before, c.after])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    groupDelete: plan.groupDelete?.groupId ?? null,
    expected: Object.entries(plan.expected).sort(),
  });
}

function audit(action, details) {
  // Demo : rien n'est ecrit sur le disque de l'instance publique.
  if (config.demo) return;
  try {
    const line = { at: new Date().toISOString(), user: os.userInfo().username, mock: config.mock, action, ...details };
    fs.appendFileSync(AUDIT_FILE, `${JSON.stringify(line)}\n`, 'utf8');
  } catch {
    /* le journal est un confort : ne doit pas casser une ecriture reussie */
  }
}

function backup(name, content) {
  // Demo : la sauvegarde est simulee (aucun fichier), son nom reste affiche.
  if (config.demo) return `backups/${name}-demo.json (simulé)`;
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(BACKUP_DIR, `${name}-${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify(content, null, 2), 'utf8');
  return path.relative(ROOT, file);
}

function groupBody(group, variables) {
  if (!group.variableGroupProjectReferences?.length) {
    throw new LibraryError(`${group.name} : Azure n'a pas renvoyé ses références de projet, écriture annulée.`);
  }
  return {
    name: group.name,
    description: group.description ?? '',
    type: group.type ?? 'Vsts',
    variables,
    variableGroupProjectReferences: group.variableGroupProjectReferences,
    ...(group.providerData ? { providerData: group.providerData } : {}),
  };
}

/** Tout ce qui a change entre deux lectures d'un groupe, hors variables autorisees. */
function otherChanges(before, after, allowed) {
  const found = [];
  if (before.name !== after.name) found.push('nom du groupe');
  if (String(before.description ?? '') !== String(after.description ?? '')) found.push('description du groupe');
  const names = new Set([...Object.keys(before.variables ?? {}), ...Object.keys(after.variables ?? {})]);
  for (const name of names) {
    if (allowed.has(name)) continue;
    const l = before.variables?.[name];
    const r = after.variables?.[name];
    if (!l || !r) found.push(`variable ajoutée ou supprimée : ${name}`);
    else if (String(l.value ?? '') !== String(r.value ?? '') || !!l.isSecret !== !!r.isSecret) found.push(`valeur modifiée : ${name}`);
  }
  return found;
}

async function withWriteLock(fn) {
  if (S().writing) throw new LibraryError('Une écriture est déjà en cours.', 409);
  S().writing = true;
  try {
    return await fn();
  } finally {
    S().writing = false;
    invalidateLibrary();
  }
}

export async function applyChange(confirmed) {
  return withWriteLock(async () => {
    const plan = await buildPlan(await loadModel({ force: true }), confirmed?.intent);
    if (fingerprint(plan) !== fingerprint(confirmed)) {
      throw new LibraryError('Les librairies ont changé depuis le récapitulatif. Revois-le et confirme à nouveau.', 409);
    }

    const steps = [];
    try {
      if (plan.groupDelete) {
        const { groupId, groupName } = plan.groupDelete;
        const group = await getVariableGroup(groupId);
        if (!group) throw new LibraryError(`${groupName} n'existe plus.`, 409);
        if (String(group.modifiedOn ?? null) !== String(plan.expected[groupId])) {
          throw new LibraryError(`${groupName} a été modifié entre-temps.`, 409);
        }
        const file = backup(groupName, group);
        steps.push(`Sauvegarde : ${file}`);
        const projectIds = (group.variableGroupProjectReferences ?? []).map((r) => r.projectReference?.id).filter(Boolean);
        if (!projectIds.length) throw new LibraryError(`${groupName} : projet introuvable, suppression annulée.`);
        await deleteVariableGroup(groupId, groupName, projectIds);
        if (await getVariableGroup(groupId)) throw new LibraryError(`${groupName} existe encore après la suppression.`);
        audit('deleteGroup', { groupId, groupName, backup: file });
        steps.push(`${groupName} supprimé.`);
        return { ok: true, steps, impact: [] };
      }

      const byGroup = new Map();
      for (const change of plan.changes) {
        if (!byGroup.has(change.groupId)) byGroup.set(change.groupId, []);
        byGroup.get(change.groupId).push(change);
      }
      for (const [groupId, changes] of byGroup) {
        const before = await getVariableGroup(groupId);
        if (!before) throw new LibraryError(`${changes[0].groupName} n'existe plus.`, 409);
        if (String(before.modifiedOn ?? null) !== String(plan.expected[groupId])) {
          throw new LibraryError(`${before.name} a été modifié entre-temps. Arrêt.`, 409);
        }
        assertWritable(before);

        const variables = structuredClone(before.variables ?? {});
        for (const c of changes) {
          if (c.action === 'delete') delete variables[c.variableName];
          else variables[c.variableName] = { ...(variables[c.variableName] ?? {}), value: c.after, isSecret: false };
        }
        await updateVariableGroup(groupId, groupBody(before, variables));

        const after = await getVariableGroup(groupId);
        if (!after) throw new LibraryError(`${before.name} introuvable après l'écriture.`);
        const problems = [];
        for (const c of changes) {
          const now = after.variables?.[c.variableName];
          if (c.action === 'delete' ? now : String(now?.value ?? '\u0000') !== c.after) {
            problems.push(`${c.variableName} n'a pas la valeur attendue`);
          }
        }
        problems.push(...otherChanges(before, after, new Set(changes.map((c) => c.variableName))));
        if (problems.length) throw new LibraryError(`${before.name} : vérification échouée après l'écriture :\n${problems.join('\n')}`);

        audit('variables', {
          groupId,
          groupName: before.name,
          changes: changes.map(({ variableName, action, before: b, after: a }) => ({ variableName, action, before: b, after: a })),
        });
        steps.push(`${before.name} : ${changes.length} variable(s) écrite(s), rien d'autre n'a bougé.`);
      }
      return { ok: true, steps, impact: plan.impact };
    } catch (error) {
      throw new LibraryError(error.message, error.status ?? 502, steps);
    }
  });
}

/* ------------------------------------------------------------------ */
/* Decoupage d'un environnement (portage de Split-VariableGroups.ps1)   */
/* ------------------------------------------------------------------ */

function sameIds(left, right) {
  return (left ?? []).join(',') === (right ?? []).join(',');
}

function groupDifferences(expected, group) {
  const actual = Object.fromEntries(Object.entries(group.variables ?? {}).map(([k, v]) => [k, String(v.value ?? '')]));
  const out = [];
  for (const [name, value] of Object.entries(expected)) {
    if (!(name in actual)) out.push(`manquante : ${name}`);
    else if (actual[name] !== value) out.push(`valeur différente : ${name}`);
  }
  for (const name of Object.keys(actual)) if (!(name in expected)) out.push(`en trop : ${name}`);
  return out;
}

function buildSplitPlan(model, envKey) {
  const env = envOf(envKey);
  const sourceName = `${PREFIX}${env.key}`;
  const plan = { env: env.key, stage: env.stage, sourceName, source: null, groups: [], pipelines: [], errors: [], done: false };
  const source = model.groups.find((g) => g.name === sourceName);

  const linkedEverywhere = model.brands.every((e) => {
    const st = e.stages[env.key];
    const g = model.groups.find((x) => x.name === `${sourceName}-Global`);
    const b = model.groups.find((x) => x.name === `${sourceName}-${e.brand.library.label}`);
    return st?.groupIds && g && b && sameIds(st.groupIds, [g.id, b.id]);
  });
  if (!source) {
    if (linkedEverywhere) plan.done = true;
    else plan.errors.push(`Groupe ${sourceName} introuvable.`);
    return plan;
  }

  const expected = { Global: {} };
  for (const brand of config.brands) expected[brand.library.label] = {};
  const secrets = [];
  const empty = [];
  const unknown = [];
  let count = 0;
  for (const [name, variable] of Object.entries(source.variables ?? {})) {
    count++;
    if (variable.isSecret) { secrets.push(name); continue; }
    if (variable.value === null || variable.value === undefined) { empty.push(name); continue; }
    let label = 'Global';
    const match = /^([^:.]+):/.exec(name);
    if (match) {
      const brand = config.brands.find((b) => b.library.prefix === match[1]);
      if (!brand) { unknown.push(name); continue; }
      label = brand.library.label;
    }
    expected[label][name] = String(variable.value);
  }
  if (secrets.length) plan.errors.push(`Variables secrètes, non copiables : ${secrets.join(', ')}`);
  if (empty.length) plan.errors.push(`Variables sans valeur : ${empty.join(', ')}`);
  if (unknown.length) plan.errors.push(`Préfixe de brand inconnu : ${unknown.join(', ')}`);
  for (const [label, vars] of Object.entries(expected)) {
    if (!Object.keys(vars).length) plan.errors.push(`Aucune variable pour « ${label} ».`);
  }
  plan.source = { id: source.id, name: source.name, count, modifiedOn: source.modifiedOn ?? null };

  for (const entry of model.brands) {
    const name = entry.definition?.name ?? entry.brand.pipeline ?? entry.brand.name;
    const stage = entry.stages[env.key];
    if (entry.error || !stage || stage.error) {
      plan.errors.push(`${name} : ${entry.error ?? stage?.error ?? 'stage inconnu'}`);
      continue;
    }
    if (!stage.prefixes.includes('') || !stage.prefixes.includes(entry.brand.library.prefix)) {
      plan.errors.push(`${name} [${stage.stageName}] : étapes de substitution attendues '' et '${entry.brand.library.prefix}', trouvées '${stage.prefixes.join("', '")}'.`);
    }
    const g = model.groups.find((x) => x.name === `${sourceName}-Global`);
    const b = model.groups.find((x) => x.name === `${sourceName}-${entry.brand.library.label}`);
    const linked = !!(g && b && sameIds(stage.groupIds, [g.id, b.id]));
    if (!linked && !sameIds(stage.groupIds, [source.id])) {
      plan.errors.push(`${name} [${stage.stageName}] : groupes liés inattendus [${stage.groupIds.join(',')}], attendu le groupe source seul (${source.id}).`);
    }
    plan.pipelines.push({ brandKey: entry.brand.key, definitionId: entry.brand.definitionId, name, label: entry.brand.library.label, linked });
  }

  const toLink = plan.pipelines.filter((p) => !p.linked);
  if (!toLink.length && !plan.errors.length) {
    plan.done = true;
    return plan;
  }
  for (const label of ['Global', ...toLink.map((p) => p.label)]) {
    const name = `${sourceName}-${label}`;
    const existing = model.groups.find((x) => x.name === name);
    const differences = existing ? groupDifferences(expected[label], existing) : [];
    if (differences.length) plan.errors.push(`${name} existe mais diffère de ${sourceName} : ${differences.join(', ')}`);
    plan.groups.push({ label, name, exists: !!existing, count: Object.keys(expected[label]).length });
  }
  Object.defineProperty(plan, 'expected', { value: expected, enumerable: false });
  return plan;
}

export async function getSplitPlan(envKey) {
  return buildSplitPlan(await loadModel({ force: true }), envKey);
}

function isEmptyish(value) {
  return value === null || value === undefined || value === '' ||
    (Array.isArray(value) && !value.length) ||
    (typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length);
}

function compareJson(left, right, at, found) {
  if (isEmptyish(left) && isEmptyish(right)) return;
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) { found.push(`${at} (longueur)`); return; }
    left.forEach((item, i) => compareJson(item, right[i], `${at}[${i}]`, found));
    return;
  }
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (isObj(left) && isObj(right)) {
    for (const name of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (IGNORED_ON_COMPARE.has(name)) continue;
      compareJson(left[name], right[name], `${at}.${name}`, found);
    }
    return;
  }
  if (String(left) !== String(right)) found.push(at);
}

export async function applySplit(envKey, { createOnly = false } = {}) {
  return withWriteLock(async () => {
    const steps = [];
    try {
      const plan = await getSplitPlan(envKey);
      if (plan.errors.length) throw new LibraryError(`Découpage impossible :\n${plan.errors.join('\n')}`);
      if (plan.done) return { ok: true, steps: ['Rien à faire : les 7 pipelines lisent déjà les groupes découpés.'] };

      const source = await getVariableGroup(plan.source.id);
      const projectRef =
        source.variableGroupProjectReferences?.find((r) => r.projectReference?.name === config.azure.project)?.projectReference ??
        source.variableGroupProjectReferences?.[0]?.projectReference;
      if (!projectRef) throw new LibraryError(`${source.name} : projet introuvable.`);

      for (const group of plan.groups.filter((g) => !g.exists)) {
        const brand = config.brands.find((b) => b.library.label === group.label);
        const note = brand
          ? `${group.label} only (prefix "${brand.library.prefix}:", applied to config/${brand.library.prefix}/*.json)`
          : 'shared by all brands (unprefixed, applied to config/**/*.json)';
        const description = `${source.description ?? ''} - ${note}`;
        const variables = Object.fromEntries(
          Object.entries(plan.expected[group.label]).map(([k, v]) => [k, { value: v, isSecret: false }]),
        );
        const created = await addVariableGroup({
          name: group.name,
          description,
          type: 'Vsts',
          variables,
          variableGroupProjectReferences: [{ name: group.name, description, projectReference: projectRef }],
        });
        audit('createGroup', { groupId: created?.id, groupName: group.name, variableCount: group.count });
        steps.push(`${group.name} créé (id ${created?.id}).`);
      }

      const groups = await listVariableGroups();
      const freshSource = groups.find((g) => g.name === plan.sourceName);
      if (String(freshSource?.modifiedOn ?? null) !== String(plan.source.modifiedOn)) {
        throw new LibraryError(`${plan.sourceName} a été modifié pendant l'opération. Aucune pipeline n'a été liée ; relance.`);
      }
      const ids = {};
      for (const group of plan.groups) {
        const found = groups.find((g) => g.name === group.name);
        if (!found) throw new LibraryError(`${group.name} introuvable après création.`);
        const differences = groupDifferences(plan.expected[group.label], found);
        if (differences.length) throw new LibraryError(`${group.name} diffère de la source, aucune pipeline liée :\n${differences.join('\n')}`);
        ids[group.label] = found.id;
        steps.push(`${group.name} : ${group.count} variables identiques à la source.`);
      }
      if (createOnly) {
        steps.push('Groupes créés et vérifiés. Aucune pipeline liée (option « créer seulement »).');
        return { ok: true, steps };
      }

      const env = envOf(envKey);
      for (const pipeline of plan.pipelines.filter((p) => !p.linked)) {
        const before = await getReleaseDefinition(pipeline.definitionId);
        const file = backup(`${pipeline.name}-${env.key}`, before);
        const stage = findStage(before.environments ?? [], env.stage);
        if (!stage || !sameIds(stage.variableGroups, [plan.source.id])) {
          throw new LibraryError(`${pipeline.name} a changé pendant l'opération. Arrêt.`);
        }
        const wanted = structuredClone(before);
        wanted.environments.find((e) => e.id === stage.id).variableGroups = [ids.Global, ids[pipeline.label]];
        await updateReleaseDefinition(wanted);

        const after = await getReleaseDefinition(pipeline.definitionId);
        const problems = [];
        compareJson(wanted, after, 'definition', problems);
        if (Number(after.revision) !== Number(before.revision) + 1) problems.push(`révision ${before.revision} -> ${after.revision}`);
        if (problems.length) {
          throw new LibraryError(`${pipeline.name} : vérification échouée. Ancienne definition : ${file}. Différences :\n${problems.join('\n')}`);
        }
        audit('linkPipeline', { definitionId: pipeline.definitionId, name: pipeline.name, env: env.key, groups: [ids.Global, ids[pipeline.label]], backup: file });
        steps.push(`${pipeline.name} lié, révision ${before.revision} -> ${after.revision}, rien d'autre n'a changé (sauvegarde ${file}).`);
      }
      steps.push(`${plan.sourceName} n'a pas été modifié : c'est le chemin de retour. Supprime-le une fois les tests validés.`);
      return { ok: true, steps };
    } catch (error) {
      throw new LibraryError(error.message, error.status ?? 502, steps);
    }
  });
}

/* ------------------------------------------------------------------ */
/* Nouvelles releases (les valeurs ne s'appliquent qu'a une release creee apres) */
/* ------------------------------------------------------------------ */

function sortReleases(releases) {
  return [...releases].sort(
    (a, b) => new Date(b.createdOn) - new Date(a.createdOn) || (b.id ?? 0) - (a.id ?? 0),
  );
}

export async function getReleaseOptions(envKey) {
  const env = envOf(envKey);
  const brands = await Promise.all(
    config.brands.map(async (brand) => {
      try {
        const releases = sortReleases(await listReleases(brand.definitionId));
        const versions = [];
        for (const release of releases) {
          const version = releaseVersion(release);
          if (version && !versions.some((v) => v.version === version)) {
            versions.push({ version, createdOn: release.createdOn, releaseName: release.name });
          }
        }
        return { brandKey: brand.key, latest: releases[0] ? releaseVersion(releases[0]) : null, versions, error: null };
      } catch (error) {
        return { brandKey: brand.key, latest: null, versions: [], error: error.message };
      }
    }),
  );
  const all = new Map();
  for (const b of brands) {
    for (const v of b.versions) {
      const entry = all.get(v.version) ?? { version: v.version, createdOn: v.createdOn, availableIn: [] };
      if (new Date(v.createdOn) > new Date(entry.createdOn)) entry.createdOn = v.createdOn;
      entry.availableIn.push(b.brandKey);
      all.set(v.version, entry);
    }
  }
  const latestCounts = new Map();
  for (const b of brands) if (b.latest) latestCounts.set(b.latest, (latestCounts.get(b.latest) ?? 0) + 1);
  const defaultVersion = [...latestCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return {
    env: env.key,
    stage: env.stage,
    brands: brands.map(({ versions, ...rest }) => rest),
    versions: [...all.values()].sort((a, b) => new Date(b.createdOn) - new Date(a.createdOn)),
    defaultVersion,
  };
}

export async function createReleases({ env: envKey, version, brandKeys, deploy }) {
  const env = envOf(envKey);
  if (!version) throw new LibraryError('Version manquante.');
  const brands = config.brands.filter((b) => (brandKeys ?? []).includes(b.key));
  if (!brands.length) throw new LibraryError('Aucune brand choisie.');

  const results = [];
  for (const brand of brands) {
    const result = { brandKey: brand.key, ok: false, releaseId: null, releaseName: null, webUrl: null, deployed: false, error: null };
    try {
      const source = sortReleases(await listReleases(brand.definitionId)).find((r) => releaseVersion(r) === version);
      if (!source) throw new Error(`aucune release existante en ${version}`);
      const definition = await getReleaseDefinition(brand.definitionId);
      const stageNames = (definition?.environments ?? []).map((e) => e.name);
      const artifacts = (source.artifacts ?? [])
        .map((a) => ({
          alias: a.alias,
          instanceReference: {
            id: String(a.definitionReference?.version?.id ?? ''),
            name: a.definitionReference?.version?.name ?? null,
          },
        }))
        .filter((a) => a.alias && a.instanceReference.id);
      if (!artifacts.length) throw new Error(`artefacts introuvables sur ${source.name}`);

      const created = await createRelease(
        {
          definitionId: brand.definitionId,
          description: `Cockpit - configuration ${env.key} - ${version}`,
          artifacts,
          manualEnvironments: stageNames,
          isDraft: false,
          reason: 'manual',
        },
        stageNames,
      );
      result.releaseId = created.id;
      result.releaseName = created.name;
      const stage = findStage(created.environments ?? [], env.stage);
      result.webUrl = releaseWebUrl(created, stage?.id);

      if (deploy) {
        if (!stage) throw new Error(`stage « ${env.stage} » absent de la release créée`);
        const prodStage = findStage(created.environments ?? [], brand.stages.prod);
        if (prodStage && prodStage.id === stage.id) throw new Error('refus : ce stage est le swap de production');
        await deployStage(created.id, stage.id, `Cockpit - configuration ${env.key}`);
        result.deployed = true;
      }
      result.ok = true;
      audit('createRelease', { brandKey: brand.key, env: env.key, version, releaseId: created.id, deployed: result.deployed });
    } catch (error) {
      result.error = error.message;
    }
    results.push(result);
  }
  invalidateCatalog();
  return { env: env.key, version, results };
}
