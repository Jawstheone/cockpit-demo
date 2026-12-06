import type { ReactNode } from 'react';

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

const TOOLS: Tool[] = [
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
    pitch: 'Livrer une version en pré-production sur les 7 brands d’un coup, puis préparer la mise en production.',
    features: [
      'Choisir une version plus récente que la production et la livrer partout en un clic.',
      'Suivre chaque brand en direct, jusqu’au site qui répond.',
      'Ouvrir les 7 sites à tester en navigation privée, en une fois.',
      'Pour la mise en production : ouvrir les 7 pages Azure où se fait le swap, puis vérifier la prod.',
    ],
    guard: 'Le passage en production (swap) reste un geste humain dans Azure : l’outil ne le déclenche jamais.',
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
    pitch: 'Lire et modifier les variables des sites (librairies Azure DevOps), brand par brand et environnement par environnement.',
    features: [
      'Rechercher un réglage et voir sa valeur sur les 7 brands et les 4 environnements, avec les écarts en évidence.',
      'Modifier, ajouter, recopier ou supprimer des variables, avec un récapitulatif avant toute écriture.',
      'Créer ensuite les releases qui appliquent ces changements.',
    ],
    guard: 'Rien n’est écrit sans confirmation ; chaque modification est vérifiée et tracée dans un journal.',
  },
  {
    tab: 'health',
    name: 'Health Check',
    tone: '#06b6d4',
    icon: svg(<path d="M3 12h4l3-8 4 16 3-8h4" />),
    pitch: 'Savoir en un coup d’œil si les sites répondent, sur tous les environnements, et agir quand l’un d’eux tombe.',
    features: [
      'La grille des 7 brands sur 6 environnements, revérifiée automatiquement si besoin.',
      'Les logs d’un site et l’historique Azure des dernières 24 h (redémarrages, swaps…).',
      'Redémarrer un site en panne, avec confirmation et suivi jusqu’au retour.',
      'La charge des serveurs (CPU, mémoire) en quasi temps réel.',
    ],
    guard: 'La production ne peut pas être redémarrée depuis l’outil, et chacun agit avec ses propres droits Azure.',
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
    pitch: 'Suivre les tests de non-régression automatiques (Playwright) de STAGING, RECETTE et PROD.',
    features: [
      'Le dernier run de chaque environnement : date, résultat, tests réussis et en échec.',
      'Le détail des échecs : message d’erreur, capture d’écran de la page, logs.',
      'Relancer une campagne de tests, après confirmation.',
      'Un prompt prêt à coller dans Claude Code pour diagnostiquer un test en échec.',
    ],
    guard: 'Seule action possible : relancer un run, et jamais deux à la fois sur le même environnement.',
  },
  {
    tab: 'snyk',
    name: 'Snyk (sécurité)',
    tone: '#f59e0b',
    icon: svg(
      <>
        <path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z" />
        <path d="m9 12 2 2 4-4" />
      </>,
    ),
    pitch: 'Suivre les failles de sécurité détectées par Snyk dans le code des pôles Front, Api et Devops.',
    features: [
      'Les chiffres clés par gravité et leur évolution dans le temps.',
      'Les failles à traiter en premier, repo par repo.',
      'Masquer une faille acceptée ou en attente de correctif.',
      'Une alerte Teams dès qu’une faille critique ou haute apparaît.',
      'Un prompt de correction par repo, prêt à coller dans Claude Code : il contient les failles à traiter, et Claude propose un plan puis corrige point par point, après ta validation.',
    ],
    guard: 'Lecture seule côté Snyk : masquer une faille n’agit que dans Cockpit.',
  },
];

/** Page d'accueil : ce qu'est Cockpit, comment il fonctionne, et un bloc par outil. */
export function HomePage({ onOpen }: { onOpen: (tab: ToolTab) => void }) {
  return (
    <main className="main home">
      <section className="home-hero">
        <h2>Le poste de pilotage des sites de marques</h2>
        <p className="home-lead">
          Cockpit réunit dans une seule page ce qui demandait d’ouvrir des dizaines d’onglets Azure : livrer une version, régler les sites, vérifier qu’ils répondent,
          suivre les tests automatiques et les failles de sécurité, pour les 7 brands.
        </p>
      </section>

      <section className="card home-how" aria-labelledby="home-how-title">
        <h3 id="home-how-title">Comment ça marche</h3>
        <div className="home-flow" aria-label="Schéma : le navigateur parle au serveur Cockpit, qui interroge Azure DevOps, Azure, Snyk et Teams">
          <div className="home-flow__node">
            <strong>Votre navigateur</strong>
            <span>l’interface Cockpit</span>
          </div>
          <span className="home-flow__arrow" aria-hidden="true" />
          <div className="home-flow__node home-flow__node--core">
            <strong>Serveur Cockpit</strong>
            <span>Node.js, garde les accès et les garde-fous</span>
          </div>
          <span className="home-flow__arrow" aria-hidden="true" />
          <ul className="home-flow__sources">
            <li>
              <strong>Azure DevOps</strong> releases, librairies, tests
            </li>
            <li>
              <strong>Azure</strong> sites, logs, serveurs
            </li>
            <li>
              <strong>Snyk</strong> failles de sécurité
            </li>
            <li>
              <strong>Teams</strong> alertes
            </li>
          </ul>
        </div>
        <div className="home-points">
          <div>
            <h4>Une interface, un petit serveur</h4>
            <p>
              Cockpit est une application web interne (React). Le navigateur ne parle qu’au serveur Cockpit (Node.js), qui interroge les services à sa place, au moyen de
              leurs API officielles.
            </p>
          </div>
          <div>
            <h4>Les accès restent côté serveur</h4>
            <p>
              Azure DevOps et Snyk sont lus avec des jetons d’accès dédiés, celui de Snyk en lecture seule. Les actions sur les sites (logs, redémarrage) passent par la
              session Azure de la personne connectée. Aucun jeton n’arrive dans le navigateur.
            </p>
          </div>
          <div>
            <h4>L’écran montre l’état réel</h4>
            <p>
              Chaque page est relue dans Azure ou Snyk, pas reconstituée à partir de ce qui a été cliqué : recharger la page ou revenir le lendemain donne la même
              lecture. Seul l’historique Snyk est conservé localement, pour tracer les tendances.
            </p>
          </div>
          <div>
            <h4>Lire d’abord, écrire avec prudence</h4>
            <p>
              La plupart des écrans ne font que lire. Toute action passe par une confirmation, et des verrous intégrés au code bloquent l’essentiel : jamais
              d’approbation de mise en production, pas d’écriture hors du périmètre des sites, pas de redémarrage de la production.
            </p>
          </div>
        </div>
      </section>

      <section aria-labelledby="home-tools-title">
        <h3 id="home-tools-title" className="home-section-title">
          Les outils
        </h3>
        <div className="home-tools">
          {TOOLS.map((tool) => (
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
                Ouvrir {tool.name.replace(/ \(.*\)$/, '')} →
              </button>
            </article>
          ))}
        </div>
      </section>
    </main>
  );
}
