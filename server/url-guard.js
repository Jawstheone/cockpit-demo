/**
 * Garde-fou des URL recues du navigateur (corrige le SSRF signale par Snyk Code et
 * l'injection d'options dans le lancement du navigateur).
 *
 * - /api/ping faisait un GET serveur vers n'importe quelle URL : une appli hebergee aurait pu
 *   servir de rebond vers le reseau interne (metadonnees Azure 169.254.169.254, Kudu...).
 * - /api/open-private passait les "URL" telles quelles en arguments de Chrome : une valeur comme
 *   "--renderer-cmd-prefix=..." devenait une option du navigateur (execution de commande).
 *
 * Regle : http(s) seulement, sans identifiants, et hote connu de la config (sites des brands,
 * Azure DevOps de l'org). Les URL valides sont renvoyees normalisees (URL.href).
 */
import { config } from './config.js';

const MAX_LENGTH = 2048;

/** Hotes autorises : sites pre-prod / prod des brands et Azure DevOps de l'organisation. */
export function allowedHosts(cfg = config) {
  const hosts = new Set(['dev.azure.com']);
  if (cfg.azure?.org) hosts.add(`${String(cfg.azure.org).toLowerCase()}.visualstudio.com`);
  for (const brand of cfg.brands ?? []) {
    for (const raw of [brand.url, brand.prodUrl]) {
      try {
        if (raw) hosts.add(new URL(raw).hostname.toLowerCase());
      } catch {
        /* URL de config invalide : ignoree */
      }
    }
  }
  return hosts;
}

/** { ok: true, url } avec l'URL normalisee, ou { ok: false, reason }. */
export function checkUrl(raw, hosts = allowedHosts()) {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, reason: 'URL manquante' };
  if (raw.length > MAX_LENGTH) return { ok: false, reason: 'URL trop longue' };
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, reason: `URL invalide : ${raw.slice(0, 80)}` };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, reason: `Protocole refuse : ${url.protocol}` };
  if (url.username || url.password) return { ok: false, reason: 'Identifiants dans l’URL refusés' };
  if (!hosts.has(url.hostname.toLowerCase())) return { ok: false, reason: `Hôte non configuré : ${url.hostname}` };
  return { ok: true, url: url.href };
}

/** Filtre une liste : URL valides normalisees + motifs de refus. */
export function checkUrls(list, hosts = allowedHosts()) {
  const urls = [];
  const rejected = [];
  for (const raw of Array.isArray(list) ? list : [list]) {
    const result = checkUrl(raw, hosts);
    if (result.ok) urls.push(result.url);
    else rejected.push(result.reason);
  }
  return { urls, rejected };
}
