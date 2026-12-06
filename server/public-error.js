/**
 * Corps JSON d'une reponse d'erreur (Snyk Code : "Information Exposure - Server Error Message").
 *
 * En production (NODE_ENV=production), une erreur 5xx (Azure, Snyk, panne interne) ne renvoie au
 * navigateur qu'une reference ; le detail est ecrit dans les logs du serveur avec cette reference.
 * Restent visibles : les erreurs 4xx (messages metier de l'appli) et les erreurs marquees
 * `expose: true` (messages rediges par l'appli, sans secret, ex. SnykError). En local, rien ne change.
 */
import crypto from 'node:crypto';

export const isProduction = (env = process.env) => env.NODE_ENV === 'production';

export function publicError(error, status, extra = {}, { env = process.env, logger = console } = {}) {
  const message = error instanceof Error ? error.message : String(error);
  if (status < 500 || error?.expose === true || !isProduction(env)) return { error: message, ...extra };
  const ref = crypto.randomBytes(4).toString('hex');
  logger.error(`  [erreur ${ref}] HTTP ${status} : ${message}${error instanceof Error && error.stack ? `\n${error.stack}` : ''}`);
  return { error: `Erreur côté serveur (réf. ${ref}) : le détail est dans les logs du serveur.`, ref };
}
