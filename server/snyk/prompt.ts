/**
 * Prompt de remediation Snyk d'un repo, a coller dans Claude Code a la racine de ce repo.
 * Autonome : il embarque les sous-projets et les issues (ouvertes et masquees) a la date de
 * generation, pour demarrer sans Cockpit ; il donne aussi l'URL de Cockpit pour relire l'etat
 * apres reanalyse. Version generique et retour d'experience : docs/prompt-remediation-snyk.md.
 * Fonction pure, testee dans prompt.test.ts.
 */
import { comparePriority, displayState, type DisplayState } from './queries.ts';
import type { MaskRow, StoredIssue, StoredProject } from './store.ts';

/** Au-dela, la liste est tronquee (les moins prioritaires) : le prompt donne la route pour le reste. */
export const PROMPT_MAX_ISSUES = 250;

export interface PromptInput {
  repo: string;
  projects: StoredProject[];
  issues: StoredIssue[];
  masks: Map<string, MaskRow>;
  generatedAt: string;
  /** Date de la collecte d'ou viennent les donnees. */
  collectedAt: string | null;
  /** URL de Cockpit pour relire l'etat (APP_PUBLIC_URL, sinon le serveur local). */
  cockpitUrl: string;
  /** Cockpit local : le prompt peut masquer via l'API (pas d'authentification hors poste). */
  local: boolean;
  /** Interface Snyk de la region (lien de reimport du repo). */
  snykAppUrl: string;
}

export interface RemediationPrompt {
  filename: string;
  text: string;
  repo: string;
  orgName: string;
  projects: number;
  open: number;
  masked: number;
  truncated: number;
}

const SEVERITY_FR: Record<string, string> = { critical: 'Critique', high: 'Haute', medium: 'Moyenne', low: 'Basse', info: 'Info' };
const KIND_FR: Record<string, string> = { sca: 'Dépendance', code: 'Code', license: 'Licence', iac: 'IaC', other: 'Autre' };
const PROJECT_KIND_FR: Record<string, string> = { sca: 'Dépendances (SCA)', code: 'Code (SAST)', container: 'Image Docker', iac: 'Infra (IaC)' };
const CATEGORY_FR: Record<string, string> = { runtime: 'runtime', tooling: 'outillage', excluded: 'exclu' };

/** Runtime d'abord : un sous-projet exclu (Docker local, fichier orphelin) passe en dernier. */
const CATEGORY_RANK: Record<string, number> = { runtime: 0, tooling: 1, excluded: 2 };
const categoryRank = (project: StoredProject | undefined) => CATEGORY_RANK[project?.category ?? 'runtime'] ?? 0;

/** Cellule de tableau Markdown : une ligne, sans "|" ni retour a la ligne venant de Snyk. */
function cell(value: string | null | undefined): string {
  return (value ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim() || '·';
}

function day(iso: string | null): string {
  return iso ? new Date(iso).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', year: 'numeric' }) : '?';
}

function where(issue: StoredIssue, project: StoredProject | undefined): string {
  if (issue.packageName) return `${issue.packageName}@${issue.packageVersion ?? '?'}`;
  if (issue.file) return issue.line ? `${issue.file}:${issue.line}` : issue.file;
  return project?.targetFile || '';
}

/** Outils d'audit local et pistes de correction selon les types de sous-projets du repo. */
function ecosystemHints(projects: StoredProject[]): string[] {
  const types = new Set(projects.map((p) => p.type));
  const hints: string[] = [];
  if (types.has('npm') || types.has('yarn') || types.has('pnpm')) {
    hints.push(
      '- **npm / yarn** : audit `npm audit` (ou `yarn npm audit`) ; transitive : `npm ls <pkg>`, `npm view <parent>@<version> dependencies`, puis `npm update <pkg>` si la version corrigée est dans la plage ; en dernier recours `overrides`.',
    );
  }
  if (types.has('composer')) {
    hints.push('- **Composer** : audit `composer audit` ; transitive : `composer why <vendor/pkg>`, puis `composer update <vendor/pkg>` ; en dernier recours une contrainte explicite.');
  }
  if (types.has('nuget')) {
    hints.push(
      '- **NuGet** : audit `dotnet list package --vulnerable --include-transitive` ; transitive : montée du paquet direct qui l’apporte, sinon `PackageReference` explicite de la version corrigée (équivalent d’un override) ; build et tests de chaque projet touché.',
    );
  }
  if (types.has('maven') || types.has('gradle')) hints.push('- **Maven / Gradle** : arbre `mvn dependency:tree` / `gradle dependencies` ; montée directe, sinon contrainte de version (dependencyManagement / constraints).');
  if (types.has('pip') || types.has('poetry')) hints.push('- **Python** : `pip-audit` si disponible ; montée dans le fichier de verrouillage.');
  if (types.has('dockerfile')) hints.push('- **Dockerfile** : image de base plus récente du même tag majeur (`FROM`), puis build de l’image.');
  if ([...types].some((t) => t.endsWith('config') || t === 'terraformplan')) {
    hints.push(
      '- **IaC (Terraform…)** : correction dans les fichiers `.tf` (propriété de la ressource signalée) ; vérification avec `terraform fmt -check` et `terraform validate` s’ils sont disponibles. **Ne lance jamais `terraform plan` ni `apply`** contre un environnement : propose-le-moi.',
    );
  }
  if (types.has('sast')) hints.push('- **Code (SAST)** : corriger dans le code ; si l’issue est un faux positif ou déjà protégée, c’est un « risque accepté » (voir étape 4).');
  return hints;
}

export function buildRemediationPrompt(input: PromptInput): RemediationPrompt {
  const projects = input.projects.filter((p) => p.repo === input.repo).sort((a, b) => a.name.localeCompare(b.name));
  const byId = new Map(projects.map((p) => [p.id, p]));
  const relevant = input.issues
    .map((issue) => ({ issue, state: displayState(issue, input.masks) }))
    .filter((x): x is { issue: StoredIssue; state: DisplayState } => byId.has(x.issue.projectId) && (x.state === 'open' || x.state === 'masked'))
    .sort(
      (a, b) =>
        Number(a.state === 'masked') - Number(b.state === 'masked') ||
        categoryRank(byId.get(a.issue.projectId)) - categoryRank(byId.get(b.issue.projectId)) ||
        comparePriority(a.issue, b.issue),
    );
  const shown = relevant.slice(0, PROMPT_MAX_ISSUES);
  const open = relevant.filter((x) => x.state === 'open').length;
  const masked = relevant.length - open;
  const orgName = projects[0]?.orgName || '?';
  const orgSlug = projects[0]?.orgSlug || '';
  const repoName = input.repo.slice(input.repo.indexOf('/') + 1);
  const base = input.cockpitUrl.replace(/\/+$/, '');
  const repoQs = `repo=${encodeURIComponent(input.repo)}`;
  const issuesUrl = `${base}/api/snyk/issues?${repoQs}&category=runtime,tooling,excluded&state=open,masked&limit=500`;
  const pageUrl = `${base}/#snyk?${new URLSearchParams({ ...(orgSlug ? { org: orgSlug } : {}), repo: input.repo }).toString()}`;
  const counts = Object.entries(
    relevant.filter((x) => x.state === 'open').reduce<Record<string, number>>((acc, x) => ({ ...acc, [x.issue.severity]: (acc[x.issue.severity] ?? 0) + 1 }), {}),
  )
    .sort(([a], [b]) => Object.keys(SEVERITY_FR).indexOf(a) - Object.keys(SEVERITY_FR).indexOf(b))
    .map(([sev, n]) => `${n} ${SEVERITY_FR[sev]?.toLowerCase() ?? sev}${n > 1 ? 's' : ''}`)
    .join(', ');

  const projectRows = projects.map(
    (p) => `| ${cell(p.targetFile || 'Code source')} | ${cell(PROJECT_KIND_FR[p.kind] ?? p.kind)} (${cell(p.type)}) | ${CATEGORY_FR[p.category] ?? p.category} | \`${p.id}\` | [Snyk](${p.url}) |`,
  );
  const issueRows = shown.map(({ issue, state }) => {
    const project = byId.get(issue.projectId);
    const mask = state === 'masked' ? input.masks.get(issue.id) : undefined;
    const status = mask ? `masquée (${mask.kind === 'awaiting_fix' ? 'attend un correctif' : 'risque accepté'}, ${cell(mask.author)} : ${cell(mask.reason)})` : 'ouverte';
    const refs = [...issue.cves.slice(0, 2), issue.cves.length ? '' : (issue.cwes[0] ?? '')].filter(Boolean).join(', ');
    const row = [
      SEVERITY_FR[issue.severity] ?? issue.severity,
      `[${cell(issue.title)}](${issue.url})`,
      KIND_FR[issue.kind] ?? issue.kind,
      `\`${cell(where(issue, project))}\``,
      cell(project?.targetFile || 'Code source'),
      cell(refs),
      cell(issue.exploit),
      issue.fixable ? 'oui' : 'non',
      status,
      `\`${issue.id}\``,
    ].join(' | ');
    return `| ${row} |`;
  });

  const maskStep = input.local
    ? `  Après ma validation, tu peux faire les masquages toi-même via l'API de Cockpit, avec le nom d'auteur que je te donne :
  \`curl -s -X PUT ${base}/api/snyk/issues/<id Cockpit>/mask -H 'content-type: application/json' -d '{"kind":"accepted","reason":"...","author":"<Prénom Nom>","expiresAt":null}'\`
  (kind "awaiting_fix" pour une issue sans correctif ; expiresAt au format AAAA-MM-JJ ; l'id est la dernière colonne du tableau).`
    : `  Après ma validation, je fais les masquages moi-même dans Cockpit (${pageUrl}, liste des issues > Masquer) : donne-moi pour chaque issue le type et le motif à saisir.`;

  const text = `# Mission : analyser et corriger les vulnérabilités Snyk du repo ${repoName}

> Prompt généré par Cockpit le ${day(input.generatedAt)}, données de la collecte Snyk du ${day(input.collectedAt)}.
> À coller dans Claude Code, **à la racine du repo \`${input.repo}\`**.

## Contexte
- Repo Azure DevOps : \`${input.repo}\`, pôle Snyk **${orgName}** (groupe Snyk, région EU). Snyk n'est jamais modifié directement.
- Cockpit (lecture seule, aucun token à fournir) : ${base}. Page du repo : ${pageUrl}
- Snyk n'analyse PAS les dépendances de développement : complète toujours avec l'audit local du gestionnaire de paquets.

### Sous-projets Snyk du repo (${projects.length})
Un projet Code (SAST) analyse le code source ; un projet par manifeste analyse ses dépendances. Catégorie Cockpit : « runtime » = embarqué en production, « outillage » / « exclu » = enjeu moindre.

| Fichier analysé | Analyse | Catégorie | Id Snyk | Lien |
|---|---|---|---|---|
${projectRows.join('\n')}

### Issues à traiter : ${open} ouverte${open > 1 ? 's' : ''}${counts ? ` (${counts})` : ''}, ${masked} masquée${masked > 1 ? 's' : ''}
Ouvertes puis masquées ; sous-projets runtime, puis outillage, puis exclus ; dans chaque groupe par priorité
(sévérité, exploit connu, score de risque Snyk, corrigeable). Un sous-projet exclu peut être orphelin
(fichier supprimé du repo) : vérifie qu'il existe avant de le corriger.${
    relevant.length > shown.length
      ? `\n**Liste tronquée : ${relevant.length - shown.length} issue(s) moins prioritaire(s) non affichée(s).** Liste complète : \`curl -s "${issuesUrl}"\`.`
      : ''
  }

| Sév. | Issue | Type | Où | Sous-projet | CVE / CWE | Exploit | Corrigeable (Snyk) | État | Id Cockpit |
|---|---|---|---|---|---|---|---|---|---|
${issueRows.join('\n') || '| · | Aucune issue ouverte ni masquée | · | · | · | · | · | · | · | · |'}

## Règles
- Tu ne me demandes jamais de token ni de secret, et tu n'en écris aucun en dur.
- Pas de nouvelle dépendance sans me demander. Toute version ajoutée ou montée doit avoir été
  publiée il y a au moins 14 jours (date de publication sur le registre), sauf si c'est la seule
  version corrigée : dis-le alors explicitement.
- Un commit par point de correction, message en français qui cite l'issue (CVE / clé Snyk) et
  la cause. Tu ne pushes pas sans mon accord.
- Après chaque correction : tests, typecheck/lint et build du projet s'ils existent ; si l'un
  échoue, tu t'arrêtes et tu m'expliques.
- Si un comportement n'est pas clair (version corrigée, condition d'exploitation), tu vas lire la
  fiche publique https://security.snyk.io/vuln/<clé Snyk> ou l'advisory GitHub et tu cites l'URL.
  Tu ne devines pas.

## Étape 1 : vérification (sans rien modifier)
1. Vérifie que tu es dans le bon repo : \`git remote -v\` doit mentionner \`${repoName}\`. Sinon, arrête-toi.
2. Les issues ci-dessus datent de la collecte du ${day(input.collectedAt)}. Si Cockpit répond, relis
   l'état à jour (champs utiles : title, severity, kind, packageName@packageVersion, file:line,
   cves, exploit, fixable, url, mask) :
   \`curl -s "${issuesUrl}"\`
   Sinon, travaille avec la liste ci-dessus et signale-le dans le rapport.
3. Lance l'audit local (y compris dev) et liste ce que Snyk ne voit pas :
${ecosystemHints(projects).join('\n') || '- (aucun gestionnaire de paquets reconnu dans les sous-projets)'}
4. Une issue de code déjà corrigée dans le repo peut encore apparaître tant que Snyk n'a pas réanalysé.

## Étape 2 : analyse (une ligne par issue)
Pour chaque issue, détermine :
- **Exposition réelle** : la fonction / l'option vulnérable est-elle utilisée ici ? Le code est-il
  embarqué en production (runtime) ou seulement outillage / dev / test ? Cherche dans le code
  (grep) avant de conclure.
- **Plus petite correction**, dans cet ordre :
  a. Dépendance transitive : la version corrigée est-elle dans la plage déclarée par le parent ? Si oui,
     simple mise à jour du fichier de verrouillage. ATTENTION : Snyk marque ces cas « non corrigeables »
     (il ne raisonne qu'en montée de la dépendance directe) alors qu'ils se corrigent sans toucher au manifeste.
  b. Montée mineure / patch de la dépendance directe.
  c. Montée majeure : à part, avec lecture du guide de migration et tests ciblés.
  d. Forçage de version (overrides, contrainte explicite) seulement si a, b, c sont impossibles.
- **Issues de code (SAST)** : vrai positif à corriger, faux positif (expliquer pourquoi), ou risque
  accepté (expliquer pourquoi). Snyk Code ne reconnaît pas les protections maison (fonction de
  filtrage d'URL, de lien, de message d'erreur, limiteur créé dans un autre fichier) : l'issue reste
  signalée après correction. C'est alors un « Risque accepté » dont le motif cite la protection
  (fichier, règle, test qui la prouve) : prévois-le plutôt que de multiplier les contournements.
  Cas déjà rencontrés : SSRF (liste blanche d'hôtes issus de la configuration), XSS sur \`href\`
  (n'accepter que http(s)), en-tête X-Powered-By, absence de limite de débit, message d'erreur
  renvoyé au client (masquer les 5xx en production), « Hardcoded Secret » sur un nom de constante
  (renommer) ou des faux secrets de tests (fichier \`.snyk\` à la racine, \`exclude: global: - "*.test.ts"\`).
- **Sans remédiation** (aucune version corrigée publiée, ni par fichier de verrouillage) : le noter.

Livrable : un tableau (issue, où, sévérité, exposition réelle, correction proposée, risque de la
correction) + ce que l'audit local ajoute. Puis un plan de correction ordonné (un point = un
commit), et mes questions. **Tu attends ma validation avant de modifier quoi que ce soit.**

## Étape 3 : corrections, point par point
- Applique le plan validé, un commit par point, avec vérification (tests / build) après chacun.
- Montée majeure : vérifie aussi le démarrage réel (serveur de dev, build, pages principales).
- Fais-moi un point d'étape court après chaque commit si la correction n'était pas triviale.

## Étape 4 : sans correctif ou risque accepté
- Issue sans remédiation : propose « ⏳ En attente d'un correctif ». Cockpit la démasquera et
  enverra une alerte Teams « correctif disponible » dès que Snyk en proposera un. Limite : Snyk ne
  détecte pas les correctifs par fichier de verrouillage ; rappelle-moi de relancer l'audit local.
- Faux positif, risque accepté ou protection non reconnue : propose « Risque accepté » avec un
  motif précis (et une date d'expiration si le risque est temporaire).
${maskStep}

## Étape 5 : vérification finale
1. Audit local à 0 (ou écarts expliqués), tests, build.
2. Après mon accord : push. Puis je force une réanalyse Snyk : « Retest now » sur les projets du
   repo s'il est proposé, sinon réimport du repo (${input.snykAppUrl}/org/${orgSlug || '<org>'}/projects >
   Add projects > Azure Repos > cocher \`${repoName}\` > Add selected repositories : les projets
   existants sont mis à jour, pas dupliqués). Puis « Rafraîchir » dans Cockpit.
3. Relis les issues du repo dans Cockpit (\`curl -s "${issuesUrl}"\`) : ce qui devait disparaître
   a-t-il disparu ? Les nouvelles issues éventuelles sont traitées par la même méthode.

## Rapport final
Tableau avant / après (par sévérité), liste des commits, ce qui reste (sans correctif, risque
accepté, en attente) avec la raison, et les points à surveiller.
`;

  return {
    filename: `remediation-snyk-${repoName.replace(/[^A-Za-z0-9._-]+/g, '-')}.md`,
    text,
    repo: input.repo,
    orgName,
    projects: projects.length,
    open,
    masked,
    truncated: relevant.length - shown.length,
  };
}
