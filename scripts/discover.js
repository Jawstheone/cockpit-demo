/**
 * npm run discover
 * Affiche les release definitions du projet Azure DevOps avec leur id et
 * leurs stages, et propose un squelette de config/brands.json pret a coller.
 */
import { config, configIssues } from '../server/config.js';
import { listReleaseDefinitions, getReleaseDefinition } from '../server/client.js';

const PALETTE = ['#4f7cff', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#06b6d4', '#ef4444'];

const blocking = configIssues().filter(
  (i) => i.level === 'error' && !i.message.startsWith('definitionId'),
);
if (blocking.length) {
  console.error('\nConfiguration incomplete :');
  for (const issue of blocking) console.error(`  - ${issue.message}`);
  console.error('\nRemplis .env (copie .env.example) puis relance.\n');
  process.exit(1);
}

const definitions = await listReleaseDefinitions();
if (!definitions.length) {
  console.error('Aucune release definition trouvee. Verifie AZDO_PROJECT et les scopes du PAT.');
  process.exit(1);
}

console.log(`\n${definitions.length} release definition(s) dans ${config.azure.project} :\n`);

const rows = [];
for (const definition of definitions) {
  let stages = definition.environments?.map((e) => e.name);
  if (!stages?.length) {
    const full = await getReleaseDefinition(definition.id);
    stages = full?.environments?.map((e) => e.name) ?? [];
  }
  rows.push({ id: definition.id, name: definition.name, stages });
  console.log(`  [${String(definition.id).padStart(4)}] ${definition.name}`);
  console.log(`         stages : ${stages.join(' > ') || '(aucun)'}`);
}

const skeleton = {
  stages: { preprod: 'Pre-prod', prod: 'Prod' },
  healthCheck: { enabled: true, timeoutMs: 300000, intervalMs: 5000, expectStatus: [200], path: '/' },
  privateBrowser: { browser: 'auto', mode: 'incognito', executablePath: null },
  deploy: { maxParallel: 7, pollIntervalMs: 5000, deployTimeoutMs: 2700000 },
  brands: rows.map((row, index) => ({
    key: slug(row.name),
    name: row.name,
    definitionId: row.id,
    url: 'https://preprod.a-remplir.example.com',
    color: PALETTE[index % PALETTE.length],
  })),
};

console.log('\n--- Squelette pour config/brands.json (verifie les noms de stages et mets les URLs) ---\n');
console.log(JSON.stringify(skeleton, null, 2));
console.log('');

function slug(value) {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}
