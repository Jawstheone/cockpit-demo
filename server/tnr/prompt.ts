/**
 * Prompt Claude Code pour un test TNR en echec, a coller a la racine du repo des tests Playwright.
 * Autonome : il embarque le message d'erreur, la pile d'appels, le run et les autres echecs du run,
 * et donne les adresses des captures d'ecran. Claude diagnostique d'abord, puis attend une validation.
 * Fonction pure, testee dans tnr.test.ts.
 */
import type { BuildResult, FailedTestView, TestPrompt } from './types.ts';

export interface TestPromptInput {
  /** Libelle du pipeline dans Cockpit : STAGING, RECETTE, PROD. */
  label: string;
  /** Nom de la definition Azure (Playwright-TNR-RECETTE). */
  pipelineName: string;
  build: {
    id: number;
    buildNumber: string;
    result: BuildResult;
    finishedAt: string | null;
    webUrl: string | null;
    branch: string | null;
    sha: string | null;
    repository: { name: string; url: string | null } | null;
  };
  test: FailedTestView;
  /** Autres tests en echec du meme run (le test vise exclu). */
  others: FailedTestView[];
  othersTruncated: number;
  /** Captures du test : adresse Cockpit de l'image, nom du fichier dans l'artefact. */
  screenshots: Array<{ url: string; artifact: string; file: string }>;
  /** Onglet Artefacts du run dans Azure (repli si Cockpit ne repond pas). */
  artifactsUrl: string | null;
  generatedAt: string;
}

/** Au-dela, la pile d'appels est coupee : le haut de pile suffit pour trouver le code. */
const MAX_STACK = 6000;
const MAX_ERROR = 4000;
const MAX_OTHERS = 15;

const RESULT_FR: Record<string, string> = {
  succeeded: 'réussi',
  partiallySucceeded: 'partiellement réussi',
  failed: 'en échec',
  canceled: 'annulé',
  none: 'en cours',
};

/** Bloc de code dont la cloture est plus longue que toute suite de ` du contenu. */
function fence(text: string, lang = 'text'): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const tick = '`'.repeat(longest + 1);
  return `${tick}${lang}\n${text.replace(/\s+$/, '')}\n${tick}`;
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n… (coupé, ${text.length - max} caractères de plus dans Azure)` : text;
}

function firstLine(text: string): string {
  return (text.split(/\r?\n/).find((l) => l.trim()) ?? '').trim().slice(0, 160);
}

function when(iso: string | null): string {
  return iso
    ? new Date(iso).toLocaleString('fr-FR', {
        timeZone: 'Europe/Paris',
        dateStyle: 'long',
        timeStyle: 'short',
      })
    : '?';
}

/** Fichiers du repo et lignes cites par la pile d'appels (".cs:line 61"), dans l'ordre. */
export function stackLocations(stack: string): string[] {
  const seen = new Set<string>();
  for (const m of stack.matchAll(/ in (.+?):line (\d+)/g)) {
    // "/_/src/..." : chemin SourceLink d'une bibliotheque (Playwright, NUnit), absent du repo.
    if (m[1]!.trim().startsWith('/_/')) continue;
    const file = m[1]!.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    seen.add(`${file}:${m[2]}`);
  }
  return [...seen];
}

export function buildTestPrompt(input: TestPromptInput): TestPrompt {
  const { test, build, label } = input;
  const method = test.name.split('.').pop() || test.title;
  const prod = /prod/i.test(label) || /prod/i.test(input.pipelineName);
  // Reproduction : jamais contre la production.
  const target = prod ? 'RECETTE ou STAGING' : label;
  const repoName = build.repository?.name ?? 'des tests Playwright';
  const locations = stackLocations(test.stack);

  let since = 'non renseigné par Azure';
  if (test.failingSince) {
    since =
      test.failingSince.buildNumber === build.buildNumber
        ? 'nouvel échec dans ce run (il passait au run précédent)'
        : `depuis le ${when(test.failingSince.date)}${test.failingSince.buildNumber ? ` (run #${test.failingSince.buildNumber})` : ''}`;
  }

  const shots = input.screenshots.length
    ? `${input.screenshots
        .map((s, i) => `- \`${s.artifact}/${s.file}\` :\n  \`curl -sf -o capture-${method}${input.screenshots.length > 1 ? `-${i + 1}` : ''}.png "${s.url}"\``)
        .join('\n')}

Télécharge-la puis regarde-la : elle montre la page au moment de l'échec. Les adresses passent par
Cockpit ; s'il ne répond pas, l'image est dans l'artefact du run${input.artifactsUrl ? ` : ${input.artifactsUrl}` : ''}.
Supprime le fichier téléchargé à la fin, il ne doit pas être commité.`
    : `Aucune capture publiée pour ce test${input.artifactsUrl ? ` (artefacts du run : ${input.artifactsUrl})` : ''}.`;

  const others = input.others.slice(0, MAX_OTHERS);
  const othersBlock = others.length
    ? `${others.map((o) => `- ${o.job} · \`${o.title}\` : ${firstLine(o.error) || 'sans message'}`).join('\n')}${
        input.others.length - others.length + input.othersTruncated > 0 ? `\n- … et ${input.others.length - others.length + input.othersTruncated} autre(s)` : ''
      }

Si plusieurs échecs se ressemblent (même page, même étape, même message), cherche d'abord une cause
commune : déploiement, données ou service tiers de l'environnement, plutôt que chaque test séparément.`
    : 'Aucun : ce test est le seul en échec du run.';

  const text = `# TNR en échec : ${test.title} (${label}, run #${build.buildNumber})

Tu travailles dans Claude Code, à la racine du repo **${repoName}**${build.repository?.url ? ` (${build.repository.url})` : ''}.
Objectif : comprendre pourquoi ce test échoue, puis proposer la bonne suite : corriger le test s'il a
tort, ou rédiger un rapport de bug si c'est l'application qui a régressé.
Ce prompt est autonome : il contient ce que Cockpit savait le ${when(input.generatedAt)}.

## Règles
- Tu ne modifies aucun fichier avant que j'aie validé ton diagnostic et ton plan.
- Tu ne fais jamais passer un test en affaiblissant sa vérification (texte attendu, délai allongé,
  étape retirée, test ignoré) sans m'avoir montré que c'est le test qui a tort.
- Tu ne lances un test qu'après mon accord : un seul à la fois, sur ${target}.${
    prod ? ' **Ce run a tourné contre le site de production : ne lance rien contre la production.**' : ''
  }
  Ces tests agissent sur le site (comptes, commandes, cartes de paiement) : pas de boucle de relances.
- Pas de push sans mon accord.

## Le run
| | |
|---|---|
| Pipeline | ${input.pipelineName} (${label}) |
| Run | #${build.buildNumber}, ${RESULT_FR[build.result] ?? build.result}, terminé le ${when(build.finishedAt)} |
| Lien | ${build.webUrl ?? '·'} |
| Code des tests | branche \`${build.branch ?? '?'}\`, commit \`${build.sha ?? '?'}\` |

## Le test
- Nom complet : \`${test.name}\`
- Job : ${test.job}${test.durationMs !== null ? `, durée ${Math.round(test.durationMs / 1000)} s` : ''}
- En échec : ${since}
- Résultat dans Azure : ${test.webUrl ?? '·'}
${locations.length ? `- Code cité par la pile d'appels : ${locations.map((l) => `\`${l}\``).join(', ')}\n` : ''}
### Message d'erreur
${fence(cut(test.error || '(aucun message)', MAX_ERROR))}

### Pile d'appels
${fence(cut(test.stack || '(aucune)', MAX_STACK))}

### Capture d'écran
${shots}

## Autres tests en échec dans ce run
${othersBlock}

## Étape 1 : diagnostic, sans rien modifier
1. Ouvre le test et les fichiers cités par la pile d'appels. Lis le scénario de bout en bout, avec
   les helpers qu'il appelle.
2. Vérifie que ton code local correspond au run : \`git fetch\` puis compare avec le commit
   \`${build.sha ?? '?'}\`. Regarde l'historique récent du test et de ses helpers
   (\`git log --oneline -15 -- <fichiers>\`) : un changement explique-t-il l'échec ?
3. Compare l'attendu au constaté (message, capture) et classe l'échec :
   - **Régression de l'application** : le site ne fait plus ce que le test vérifie à raison.
   - **Test obsolète** : le site a changé volontairement (texte, parcours, sélecteur) et le test doit suivre.
   - **Test fragile** : attente, timing, ordre d'exécution, dépendance à un autre test.
   - **Données ou environnement** : compte, carte de test, disponibilité, service tiers (paiement),
     déploiement en cours sur ${label}.
4. Si une reproduction aide, propose la commande pour ce seul test sur ${target}, par exemple
   \`dotnet test --filter "FullyQualifiedName=${test.name}"\`, avec la configuration d'environnement
   qu'utilise le pipeline \`${input.pipelineName}\` (cherche-la dans le repo : .runsettings,
   appsettings, YAML du pipeline). Tu ne la lances qu'après mon accord.

Livrable : la catégorie, les preuves (lignes de code, message, capture), ton niveau de confiance,
puis un plan. **Tu attends ma validation avant d'aller plus loin.**

## Étape 2 : selon le diagnostic validé
- **Test à corriger** : correction au plus juste, un commit lisible, puis ce seul test sur ${target}
  (après mon accord), résultat à l'appui.
- **Régression de l'application** : tu ne touches pas au test. Rédige un rapport de bug prêt à
  copier : titre, environnement (${label}, run #${build.buildNumber}), étapes, attendu, constaté,
  capture et lien du run.
- **Données ou environnement** : dis ce qu'il faut remettre en état et qui peut le faire, sans
  modifier le test.

## Rapport final
Le diagnostic, les commits ou le rapport de bug, et comment vérifier : relancer le pipeline ${label}
depuis Cockpit (bouton « Relancer » de l'onglet TNR), puis relire le résultat de ce test.
`;

  return {
    filename: `tnr-${label}-${build.buildNumber}-${method}.md`.replace(/[^A-Za-z0-9._-]+/g, '-'),
    text,
    pipeline: label,
    buildNumber: build.buildNumber,
    job: test.job,
    title: test.title,
    screenshots: input.screenshots.length,
  };
}
