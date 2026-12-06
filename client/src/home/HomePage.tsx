import type { ReactNode } from 'react';
import { tr } from '../i18n';

export type ToolTab = 'release' | 'config' | 'health' | 'tnr' | 'snyk';

interface Tool {
  tab: ToolTab;
  name: string;
  /** Couleur de la carte (reprend celles du logo). */
  tone: string;
  icon: ReactNode;
  pitch: string;
  features: string[];
  guard: string;
}

const svg = (path: ReactNode) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {path}
  </svg>
);

/** Les outils, traduits au rendu (la langue peut changer). */
const tools = (): Tool[] => [
  {
    tab: 'release',
    name: 'Release',
    tone: '#3b82f6',
    icon: svg(
      <>
        <path d="M12 15V4" />
        <path d="m7 9 5-5 5 5" />
        <path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" />
      </>,
    ),
    pitch: tr(
      'Livrer une version en pré-production sur les 7 brands d’un coup, puis préparer la mise en production.',
      'Deploy a version to pre-production on all 7 brands at once, then get ready for the production swap.',
    ),
    features: [
      tr('Choisir une version plus récente que la production et la livrer partout en un clic.', 'Pick a version newer than production and deploy it everywhere in one click.'),
      tr('Suivre chaque brand en direct, jusqu’au site qui répond.', 'Follow each brand live, until its site responds.'),
      tr('Ouvrir les 7 sites à tester en navigation privée, en une fois.', 'Open the 7 sites to test in private windows, all at once.'),
      tr(
        'Pour la mise en production : ouvrir les 7 pages Azure où se fait le swap, puis vérifier la prod.',
        'For the production swap: open the 7 Azure pages where the swap happens, then check production.',
      ),
    ],
    guard: tr(
      'Le passage en production (swap) reste un geste humain dans Azure : l’outil ne le déclenche jamais.',
      'The production swap stays a human action in Azure: the tool never triggers it.',
    ),
  },
  {
    tab: 'config',
    name: 'Configuration',
    tone: '#8b5cf6',
    icon: svg(
      <>
        <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
        <circle cx="16" cy="6" r="2" />
        <circle cx="10" cy="12" r="2" />
        <circle cx="18" cy="18" r="2" />
      </>,
    ),
    pitch: tr(
      'Lire et modifier les variables des sites (librairies Azure DevOps), brand par brand et environnement par environnement.',
      'Read and edit the sites’ settings (Azure DevOps libraries), brand by brand and environment by environment.',
    ),
    features: [
      tr(
        'Rechercher un réglage et voir sa valeur sur les 7 brands et les 4 environnements, avec les écarts en évidence.',
        'Look up a setting and see its value across 7 brands and 4 environments, with differences highlighted.',
      ),
      tr(
        'Modifier, ajouter, recopier ou supprimer des variables, avec un récapitulatif avant toute écriture.',
        'Edit, add, copy or delete variables, with a summary before anything is written.',
      ),
      tr('Créer ensuite les releases qui appliquent ces changements.', 'Then create the releases that apply those changes.'),
    ],
    guard: tr(
      'Rien n’est écrit sans confirmation ; chaque modification est vérifiée et tracée dans un journal.',
      'Nothing is written without confirmation; every change is checked and recorded in an audit log.',
    ),
  },
  {
    tab: 'health',
    name: 'Health Check',
    tone: '#06b6d4',
    icon: svg(<path d="M3 12h4l3-8 4 16 3-8h4" />),
    pitch: tr(
      'Savoir en un coup d’œil si les sites répondent, sur tous les environnements, et agir quand l’un d’eux tombe.',
      'See at a glance whether the sites respond on every environment, and act when one goes down.',
    ),
    features: [
      tr('La grille des 7 brands sur 6 environnements, revérifiée automatiquement si besoin.', 'A grid of 7 brands across 6 environments, rechecked automatically if needed.'),
      tr('Les logs d’un site et l’historique Azure des dernières 24 h (redémarrages, swaps…).', 'A site’s logs and its Azure history for the last 24 h (restarts, swaps…).'),
      tr('Redémarrer un site en panne, avec confirmation et suivi jusqu’au retour.', 'Restart a site that is down, with confirmation and tracking until it is back.'),
      tr('La charge des serveurs (CPU, mémoire) en quasi temps réel.', 'Server load (CPU, memory) in near real time.'),
    ],
    guard: tr(
      'La production ne peut pas être redémarrée depuis l’outil, et chacun agit avec ses propres droits Azure.',
      'Production cannot be restarted from the tool, and everyone acts with their own Azure permissions.',
    ),
  },
  {
    tab: 'tnr',
    name: 'TNR',
    tone: '#22c55e',
    icon: svg(
      <>
        <path d="M5 20v-5M12 20V9M19 20V4" />
      </>,
    ),
    pitch: tr(
      'Suivre les tests de non-régression automatiques (Playwright) de STAGING et PROD.',
      'Follow the automated regression tests (Playwright) on STAGING and PROD.',
    ),
    features: [
      tr('Le dernier run de chaque environnement : date, résultat, tests réussis et en échec.', 'The latest run on each environment: date, outcome, passed and failed tests.'),
      tr('Le détail des échecs : message d’erreur, capture d’écran de la page, logs.', 'Failure details: error message, page screenshot, logs.'),
      tr('Relancer une campagne de tests, après confirmation.', 'Re-run a test campaign, after confirmation.'),
      tr('Un prompt prêt à coller dans Claude Code pour diagnostiquer un test en échec.', 'A prompt ready to paste into Claude Code to diagnose a failed test.'),
    ],
    guard: tr(
      'Seule action possible : relancer un run, et jamais deux à la fois sur le même environnement.',
      'The only possible action is re-running, and never twice at once on the same environment.',
    ),
  },
  {
    tab: 'snyk',
    name: tr('Snyk (sécurité)', 'Snyk (security)'),
    tone: '#f59e0b',
    icon: svg(
      <>
        <path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z" />
        <path d="m9 12 2 2 4-4" />
      </>,
    ),
    pitch: tr(
      'Suivre les failles de sécurité détectées par Snyk dans le code des pôles Front, Api et Devops.',
      'Track the security issues Snyk finds in the code of the Front, Api and Devops teams.',
    ),
    features: [
      tr('Les chiffres clés par gravité et leur évolution dans le temps.', 'Key figures by severity and how they evolve over time.'),
      tr('Les failles à traiter en premier, repo par repo.', 'The issues to fix first, repo by repo.'),
      tr('Masquer une faille acceptée ou en attente de correctif.', 'Hide an accepted issue or one awaiting a fix.'),
      tr('Une alerte Teams dès qu’une faille critique ou haute apparaît.', 'A Teams alert as soon as a critical or high issue appears.'),
      tr(
        'Un prompt de correction par repo, prêt à coller dans Claude Code : il contient les failles à traiter, et Claude propose un plan puis corrige point par point, après ta validation.',
        'A fix prompt per repo, ready to paste into Claude Code: it lists the issues to fix, and Claude proposes a plan, then fixes them one by one once you approve.',
      ),
    ],
    guard: tr('Lecture seule côté Snyk : masquer une faille n’agit que dans Cockpit.', 'Read-only on the Snyk side: hiding an issue only affects Cockpit.'),
  },
];

/** Page d'accueil : pourquoi Cockpit existe, comment il fonctionne, et un bloc par outil. */
export function HomePage({ onOpen }: { onOpen: (tab: ToolTab) => void }) {
  return (
    <main className="main home">
      <section className="home-hero">
        <h2>{tr('Toutes les infos du quotidien, sur une seule page', 'Everything you need day to day, on a single page')}</h2>
        <p className="home-lead">
          {tr(
            'Quand j’arrive chez un client, les informations sont souvent partout, dispersées dans différents outils. J’aime regrouper ce qui va me servir au quotidien dans un outil unique, quand c’est possible. Voici un exemple de ce que j’ai mis en place chez un client : Cockpit, le poste de pilotage d’une flotte de 7 sites de marques.',
            'When I join a client, information is often everywhere, scattered across different tools. I like to gather what I need day to day into a single tool, when possible. Here is an example of what I built for a client: Cockpit, the control panel for a fleet of 7 brand websites.',
          )}
        </p>
        <p className="home-lead">
          {tr(
            'Livrer une version, régler les sites, vérifier qu’ils répondent, suivre les tests automatiques et les failles de sécurité : ce qui demandait des dizaines d’onglets Azure tient ici sur une page. Et quand un test ou une faille demande du travail, Cockpit prépare le prompt Claude Code qui contient tout le contexte.',
            'Deploying a version, tuning the sites, checking they respond, following automated tests and security issues: what used to take dozens of Azure tabs fits on one page. And when a test or an issue needs work, Cockpit writes the Claude Code prompt with all the context.',
          )}
        </p>
        <p className="home-note">
          {tr(
            'Cette démo publique tourne sur des données fictives : marques, sites, pipelines et failles sont inventés, et aucune action n’atteint un service réel. Tout est cliquable, et vos changements ne sont visibles que par vous.',
            'This public demo runs on fictional data: brands, sites, pipelines and issues are made up, and no action reaches a real service. Everything is clickable, and your changes are only visible to you.',
          )}
        </p>
      </section>

      <section className="card home-how" aria-labelledby="home-how-title">
        <h3 id="home-how-title">{tr('Comment ça marche', 'How it works')}</h3>
        <div
          className="home-flow"
          aria-label={tr(
            'Schéma : le navigateur parle au serveur Cockpit, qui interroge Azure DevOps, Azure, Snyk et Teams',
            'Diagram: the browser talks to the Cockpit server, which queries Azure DevOps, Azure, Snyk and Teams',
          )}
        >
          <div className="home-flow__node">
            <strong>{tr('Votre navigateur', 'Your browser')}</strong>
            <span>{tr('l’interface Cockpit', 'the Cockpit interface')}</span>
          </div>
          <span className="home-flow__arrow" aria-hidden="true" />
          <div className="home-flow__node home-flow__node--core">
            <strong>{tr('Serveur Cockpit', 'Cockpit server')}</strong>
            <span>{tr('Node.js, garde les accès et les garde-fous', 'Node.js, holds the credentials and the safeguards')}</span>
          </div>
          <span className="home-flow__arrow" aria-hidden="true" />
          <ul className="home-flow__sources">
            <li>
              <strong>Azure DevOps</strong> {tr('releases, librairies, tests', 'releases, libraries, tests')}
            </li>
            <li>
              <strong>Azure</strong> {tr('sites, logs, serveurs', 'sites, logs, servers')}
            </li>
            <li>
              <strong>Snyk</strong> {tr('failles de sécurité', 'security issues')}
            </li>
            <li>
              <strong>Teams</strong> {tr('alertes', 'alerts')}
            </li>
          </ul>
        </div>
        <p className="muted small">
          {tr(
            'Dans cette démo, ces quatre services sont simulés par le serveur : il refuse tout appel réseau sortant.',
            'In this demo, these four services are simulated by the server, which refuses any outgoing network call.',
          )}
        </p>
        <div className="home-points">
          <div>
            <h4>{tr('Une interface, un petit serveur', 'One interface, one small server')}</h4>
            <p>
              {tr(
                'Cockpit est une application web interne (React). Le navigateur ne parle qu’au serveur Cockpit (Node.js), qui interroge les services à sa place, au moyen de leurs API officielles.',
                'Cockpit is an internal web app (React). The browser only talks to the Cockpit server (Node.js), which queries the services on its behalf through their official APIs.',
              )}
            </p>
          </div>
          <div>
            <h4>{tr('Les accès restent côté serveur', 'Credentials stay on the server')}</h4>
            <p>
              {tr(
                'Azure DevOps et Snyk sont lus avec des jetons d’accès dédiés, celui de Snyk en lecture seule. Les actions sur les sites (logs, redémarrage) passent par la session Azure de la personne connectée. Aucun jeton n’arrive dans le navigateur.',
                'Azure DevOps and Snyk are read with dedicated access tokens, Snyk’s being read-only. Actions on the sites (logs, restart) go through the signed-in person’s Azure session. No token ever reaches the browser.',
              )}
            </p>
          </div>
          <div>
            <h4>{tr('L’écran montre l’état réel', 'The screen shows the real state')}</h4>
            <p>
              {tr(
                'Chaque page est relue dans Azure ou Snyk, pas reconstituée à partir de ce qui a été cliqué : recharger la page ou revenir le lendemain donne la même lecture. Seul l’historique Snyk est conservé localement, pour tracer les tendances.',
                'Each page is read back from Azure or Snyk, not rebuilt from what was clicked: reloading or coming back the next day gives the same picture. Only the Snyk history is kept locally, to draw trends.',
              )}
            </p>
          </div>
          <div>
            <h4>{tr('Lire d’abord, écrire avec prudence', 'Read first, write carefully')}</h4>
            <p>
              {tr(
                'La plupart des écrans ne font que lire. Toute action passe par une confirmation, et des verrous intégrés au code bloquent l’essentiel : jamais d’approbation de mise en production, pas d’écriture hors du périmètre des sites, pas de redémarrage de la production.',
                'Most screens only read. Every action requires confirmation, and locks built into the code block what matters most: never approving a production release, no writes outside the sites’ scope, no production restart.',
              )}
            </p>
          </div>
        </div>
      </section>

      <section aria-labelledby="home-tools-title">
        <h3 id="home-tools-title" className="home-section-title">
          {tr('Les outils', 'The tools')}
        </h3>
        <div className="home-tools">
          {tools().map((tool) => (
            <article key={tool.tab} className="card home-tool" style={{ ['--tool' as string]: tool.tone }}>
              <header className="home-tool__head">
                <span className="home-tool__icon">{tool.icon}</span>
                <h4>{tool.name}</h4>
              </header>
              <p className="home-tool__pitch">{tool.pitch}</p>
              <ul className="home-tool__features">
                {tool.features.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
              <p className="home-tool__guard muted small">{tool.guard}</p>
              <button type="button" className="btn btn--sm home-tool__open" onClick={() => onOpen(tool.tab)}>
                {tr('Ouvrir', 'Open')} {tool.name.replace(/ \(.*\)$/, '')} →
              </button>
            </article>
          ))}
        </div>
      </section>
    </main>
  );
}
