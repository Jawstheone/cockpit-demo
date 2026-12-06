/**
 * Collecte Snyk en ligne de commande, pour un cron systeme ou une tache planifiee :
 *   npm run snyk:collect
 * Lit SNYK_TOKEN / SNYK_ORG_ID dans .env (comme le serveur) et ecrit dans la meme base SQLite.
 * Code de sortie : 0 si la collecte a reussi, 1 sinon.
 */
import { config, ROOT } from '../server/config.js';
import { SnykService, describe } from '../server/snyk/service.ts';

const service = new SnykService({ rawSettings: config.snyk, env: process.env, root: ROOT });
if (!service.configured) {
  console.error(`Snyk non configure : ${service.status().problem}`);
  process.exit(1);
}
try {
  // Le resume est deja ecrit par le service ("[snyk] collecte cli : ...").
  const result = await service.collect('cli');
  for (const alert of result.alerts) console.log(`  ! [${alert.severity}] ${alert.title} - ${alert.url}`);
  process.exitCode = 0;
} catch (error) {
  console.error(`Collecte Snyk en echec : ${describe(error)}`);
  process.exitCode = 1;
} finally {
  service.close();
}
