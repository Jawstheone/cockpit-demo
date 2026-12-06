import { config } from './config.js';
import { listReleases, findStage, releaseVersion, releaseWebUrl } from './client.js';
import { sessionState } from './session.js';

const CACHE_TTL_MS = 30_000;
/** Catalogue en cache : par session en demo (il reflete les releases simulees du visiteur). */
const S = sessionState(() => ({ cache: { at: 0, data: null, promise: null } }));

/** Etat d'une brand : ce qui est en prod, ce qui est en pre-prod,
 *  et toutes les releases candidates (>= la version de prod). */
async function inspectBrand(brand) {
  const result = {
    key: brand.key,
    name: brand.name,
    pipeline: brand.pipeline ?? null,
    url: brand.url ?? null,
    prodUrl: brand.prodUrl ?? null,
    color: brand.color ?? null,
    definitionId: brand.definitionId,
    definitionUrl: buildDefinitionUrl(brand.definitionId),
    prodVersion: null,
    preprodVersion: null,
    candidates: [],
    error: null,
  };

  try {
    const releases = await listReleases(brand.definitionId);
    // Azure renvoie deja en ordre descendant, on le refait par securite.
    // Tri secondaire sur l'id : deux releases creees la meme seconde restent
    // dans un ordre deterministe, la plus recente d'abord.
    releases.sort(
      (a, b) => new Date(b.createdOn) - new Date(a.createdOn) || (b.id ?? 0) - (a.id ?? 0),
    );

    const prodRelease = releases.find(
      (r) => findStage(r.environments, brand.stages.prod)?.status === 'succeeded',
    );
    const preprodRelease = releases.find(
      (r) => findStage(r.environments, brand.stages.preprod)?.status === 'succeeded',
    );

    result.prodVersion = prodRelease ? releaseVersion(prodRelease) : null;
    result.preprodVersion = preprodRelease ? releaseVersion(preprodRelease) : null;

    const floor = prodRelease ? new Date(prodRelease.createdOn).getTime() : 0;

    for (const release of releases) {
      const version = releaseVersion(release);
      if (!version) continue;
      // La version qui est en prod n'est JAMAIS livrable : on ne doit pas
      // pouvoir la re-pousser en pre-prod par inadvertance. Elle est affichee
      // a part, en information.
      if (result.prodVersion && version === result.prodVersion) continue;
      if (new Date(release.createdOn).getTime() <= floor) continue; // anterieur ou egal a la prod
      const preprodStage = findStage(release.environments, brand.stages.preprod);
      if (!preprodStage) continue; // cette release n'a pas de stage pre-prod
      result.candidates.push({
        version,
        releaseId: release.id,
        releaseName: release.name,
        createdOn: release.createdOn,
        environmentId: preprodStage.id,
        environmentStatus: preprodStage.status,
        webUrl: releaseWebUrl(release, preprodStage.id),
      });
    }
  } catch (error) {
    result.error = error.message;
  }

  return result;
}

function buildDefinitionUrl(definitionId) {
  if (!config.azure.org || !config.azure.project) return null;
  const org = encodeURIComponent(config.azure.org);
  const project = encodeURIComponent(config.azure.project);
  return `https://dev.azure.com/${org}/${project}/_release?_a=releases&view=mine&definitionId=${definitionId}`;
}

export async function getCatalog({ force = false } = {}) {
  if (!force && S().cache.data && Date.now() - S().cache.at < CACHE_TTL_MS) return S().cache.data;
  if (S().cache.promise) return S().cache.promise;

  S().cache.promise = (async () => {
    const brands = await Promise.all(config.brands.map(inspectBrand));

    /** version -> { version, createdOn, byBrand: { key: candidate } }
     *
     *  ATTENTION : un meme numero de build peut correspondre a PLUSIEURS
     *  releases de la meme CD (re-run du pipeline sur le meme artefact).
     *  On garde toujours la plus recente, et on compte les autres pour
     *  pouvoir l'afficher — sinon on livrerait silencieusement une vieille
     *  release portant le bon numero de version. */
    const byVersion = new Map();
    for (const brand of brands) {
      for (const candidate of brand.candidates) {
        let entry = byVersion.get(candidate.version);
        if (!entry) {
          entry = { version: candidate.version, createdOn: candidate.createdOn, byBrand: {} };
          byVersion.set(candidate.version, entry);
        }
        if (new Date(candidate.createdOn) > new Date(entry.createdOn)) {
          entry.createdOn = candidate.createdOn;
        }

        const kept = entry.byBrand[brand.key];
        if (!kept) {
          entry.byBrand[brand.key] = { ...candidate, releaseCount: 1 };
        } else {
          const isNewer =
            new Date(candidate.createdOn) - new Date(kept.createdOn) > 0 ||
            (new Date(candidate.createdOn).getTime() === new Date(kept.createdOn).getTime() &&
              candidate.releaseId > kept.releaseId);
          entry.byBrand[brand.key] = isNewer
            ? { ...candidate, releaseCount: kept.releaseCount + 1 }
            : { ...kept, releaseCount: kept.releaseCount + 1 };
        }
      }
    }

    const healthyBrands = brands.filter((b) => !b.error);
    const versions = [...byVersion.values()]
      .map((entry) => {
        const availableIn = Object.keys(entry.byBrand);
        const missingIn = healthyBrands.map((b) => b.key).filter((k) => !availableIn.includes(k));
        return {
          version: entry.version,
          createdOn: entry.createdOn,
          availableIn,
          missingIn,
          complete: missingIn.length === 0,
          isPreprod: healthyBrands.some((b) => b.preprodVersion === entry.version),
          byBrand: entry.byBrand,
        };
      })
      .sort((a, b) => new Date(b.createdOn) - new Date(a.createdOn));

    const defaultVersion =
      versions.find((v) => v.complete)?.version ?? versions[0]?.version ?? null;

    // Version actuellement en prod : affichee en information, jamais livrable.
    const prodVersions = [...new Set(healthyBrands.map((b) => b.prodVersion).filter(Boolean))];
    const prod = {
      version: prodVersions.length === 1 ? prodVersions[0] : null,
      uniform: prodVersions.length <= 1,
      versions: prodVersions,
    };

    // Sans release de prod identifiee, il n'y a pas de plancher : TOUTES les
    // versions remontent, y compris de tres anciennes. C'est trompeur, donc on
    // le dit au lieu de le laisser passer.
    const warnings = [];
    if (healthyBrands.length && !prodVersions.length && versions.length) {
      warnings.push(
        `Aucune release déployée sur le stage de production n'a été trouvée : la liste n'est donc pas filtrée et remonte l'historique complet. Vérifie stages.prod dans config/brands.json.`,
      );
    }
    if (prodVersions.length > 1) {
      warnings.push(
        `Les brands ne sont pas toutes sur la même version en production (${prodVersions.join(', ')}). Le filtrage des versions livrables est fait brand par brand.`,
      );
    }

    // Pourquoi il n'y a rien a livrer : l'UI ne doit pas avoir a le deviner.
    let emptyReason = null;
    if (!versions.length) {
      if (!healthyBrands.length) emptyReason = 'connection';
      else if (!prodVersions.length) emptyReason = 'no-prod';
      else emptyReason = 'up-to-date';
    }

    const data = {
      generatedAt: new Date().toISOString(),
      mock: config.mock,
      brands: brands.map(({ candidates, ...rest }) => ({
        ...rest,
        candidateCount: candidates.length,
      })),
      versions,
      defaultVersion,
      prod,
      emptyReason,
      warnings,
    };

    S().cache = { at: Date.now(), data, promise: null };
    return data;
  })().catch((error) => {
    S().cache.promise = null;
    throw error;
  });

  return S().cache.promise;
}

export function invalidateCatalog() {
  S().cache = { at: 0, data: null, promise: null };
}
