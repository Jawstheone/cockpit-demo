/**
 * Adresse d'un lien construit a partir de donnees (Azure DevOps, Snyk, health check) : seules les
 * URL http(s) sont gardees. Une valeur `javascript:...` ou `data:...` renvoyee par une API
 * s'executerait au clic (XSS DOM, signale par Snyk Code) ; elle donne ici un lien inerte.
 *
 * En demo, les liens vers les outils qui demandent un compte (Azure DevOps, portail Azure, appli
 * Snyk) pointeraient vers des ressources fictives : ils sont retires, et les boutons qui ne servent
 * qu'a les ouvrir sont masques (ils testent safeHref avant de s'afficher).
 */
const PRIVATE_TOOL_HOST = /(^|\.)(dev\.azure\.com|visualstudio\.com|portal\.azure\.com|snyk\.io)$/i;
/** Pages publiques de Snyk (docs, fiches de failles) : gardees en demo. */
const PUBLIC_SNYK_HOST = /^(docs|security)\.snyk\.io$/i;

let demoLinks = false;

/** Appele au demarrage avec le statut du serveur. */
export function setDemoLinks(demo: boolean) {
  demoLinks = demo;
}

export function safeHref(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    if (demoLinks && PRIVATE_TOOL_HOST.test(parsed.hostname) && !PUBLIC_SNYK_HOST.test(parsed.hostname)) return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}
