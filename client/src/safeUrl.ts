/**
 * Adresse d'un lien construit a partir de donnees (Azure DevOps, Snyk, health check) : seules les
 * URL http(s) sont gardees. Une valeur `javascript:...` ou `data:...` renvoyee par une API
 * s'executerait au clic (XSS DOM, signale par Snyk Code) ; elle donne ici un lien inerte.
 */
export function safeHref(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}
