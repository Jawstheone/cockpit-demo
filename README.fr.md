# Cockpit

*[English version](README.md)*

**Une seule page pour piloter une flotte de sites web : livrer, configurer, surveiller, tester et sécuriser.**

Quand j'arrive chez un client, les informations sont souvent partout, dispersées dans différents outils. J'aime regrouper ce qui va me servir au quotidien dans un outil unique, quand c'est possible. Cockpit est un exemple de ce que j'ai mis en place chez un client : le poste de pilotage d'une flotte de 7 sites de marques hébergés sur Azure.

> **Ce dépôt est une démo publique.** Marques, sites, pipelines et failles sont fictifs, et toutes les intégrations (Azure DevOps, Azure, Snyk, Teams) sont simulées. Le serveur de démo refuse tout appel réseau sortant.

**Démo en ligne :** <https://cockpit-demo.yakafaucon.fr>

![Page d'accueil de Cockpit](docs/screenshots/home.jpg)

## Ce que fait l'outil

| Onglet | Ce qu'on y fait | Garde-fou |
|---|---|---|
| **Release** | Choisir une version, la livrer en pré-production sur les 7 marques en parallèle, suivre chaque livraison en direct, puis ouvrir les sites en navigation privée. | Ne valide jamais le swap de production : ce geste reste humain, dans Azure. |
| **Configuration** | Une matrice de chaque réglage sur 7 marques × 4 environnements (librairies Azure DevOps). Modifier, ajouter, recopier ou supprimer, via un plan de changement à confirmer. | Sauvegarde avant chaque écriture, journal d'audit, écriture limitée aux librairies des sites. |
| **Health Check** | Tous les sites sur 6 environnements d'un coup d'œil, redirections et sites « migrés », CPU/RAM des serveurs, logs, redémarrage suivi. | Impossible de redémarrer la production depuis l'outil. |
| **TNR** | Dernier run des tests de non-régression Playwright par environnement : échecs, captures, logs, relance. | Confirmation obligatoire, jamais deux runs à la fois sur le même pipeline. |
| **Snyk** | Failles des 3 pôles, tendance sur 90 jours, priorités, masquage local « risque accepté », alertes Teams. | Compte Snyk en lecture seule ; les masquages n'existent que dans Cockpit. |

### Les prompts Claude Code

Pour un test en échec ou un repo vulnérable, Cockpit rédige un prompt prêt à coller dans [Claude Code](https://code.claude.com/docs/en/overview). Il contient tout le contexte : l'erreur, la pile d'appels, les captures et les logs, ou la liste des failles avec les versions corrigées. Il impose aussi une méthode : diagnostic et plan avant toute modification, puis un commit par correctif. C'est là que l'outil fait gagner le plus de temps.

| Snyk | TNR |
|---|---|
| ![Onglet Snyk](docs/screenshots/snyk.jpg) | ![Échecs TNR](docs/screenshots/tnr.jpg) |
| **Health Check** | **Configuration** |
| ![Onglet Health Check](docs/screenshots/health.jpg) | ![Onglet Configuration](docs/screenshots/config.jpg) |

## Architecture

```mermaid
flowchart LR
  B[Navigateur<br/>React + Vite] -->|/api, SSE| S[Serveur Cockpit<br/>Node.js + Express]
  S --> ADO[Azure DevOps<br/>releases, librairies, pipelines, tests]
  S --> AZ[Azure<br/>web apps, logs, métriques]
  S --> SN[API REST Snyk<br/>lecture seule]
  S --> T[Teams<br/>alertes]
  S --- DB[(SQLite<br/>historique Snyk)]
```

- Le navigateur ne parle qu'au serveur Cockpit. Les jetons restent sur le serveur et n'atteignent jamais le navigateur.
- Chaque écran est relu à la source (Azure, Snyk), pas reconstitué à partir des clics. Seul l'historique Snyk est stocké localement, pour tracer les tendances.
- Les livraisons sont suivies en direct par Server-Sent Events.

## Choix techniques

- **Peu de dépendances.** À l'exécution : `express` et `express-rate-limit`, rien d'autre. SQLite est le module intégré de Node, [`node:sqlite`](https://nodejs.org/api/sqlite.html). Les tests utilisent le lanceur intégré `node --test`. Le serveur exécute directement le TypeScript grâce au type stripping de Node, sans étape de build.
- **Des garde-fous dans le code, pas dans les bonnes intentions.** Blocage des approbations de production et des écritures hors des librairies des sites, listes d'URL autorisées, messages d'erreur sans fuite d'informations internes, limitation de débit.
- **Un mode démo verrouillé** (`DEMO=1`), imposé côté serveur :
  - données simulées forcées, variables d'environnement sensibles effacées ;
  - `fetch`, `http(s)`, `child_process` et écritures disque bloqués ;
  - un test parcourt toute l'API et échoue au moindre appel sortant.
- **Un état par visiteur** en démo (`AsyncLocalStorage` et un cookie de session) : vos changements ne sont visibles que par vous, et « Réinitialiser ma démo » repart de zéro.
- **Des données de démo réalistes.** L'historique Snyk est construit en rejouant 90 collectes quotidiennes avec le vrai code de collecte. Les captures TNR sont des maquettes d'un site fictif, dessinées pixel par pixel, sans dépendance d'image.
- **Interface bilingue** (FR/EN) sans bibliothèque d'i18n : un module de 50 lignes.

## Lancer en local

Il faut Node ≥ 22.18.

```bash
npm ci
npm run build && npm run start:demo   # http://localhost:5174, mode démo verrouillé
```

Pour développer (Vite avec rechargement à chaud, données simulées) :

```bash
npm run dev:mock    # http://localhost:5173
```

Avec Docker (l'image tourne toujours en mode démo) :

```bash
docker compose up -d --build   # http://127.0.0.1:5174
```

Pour l'héberger derrière HTTPS, voir [docs/DEPLOY.md](docs/DEPLOY.md).

Autres commandes :

```bash
npm test            # tests serveur (node --test)
npm run typecheck   # client + serveur
npm run build       # typecheck + build Vite -> dist/
```

## Licence

[MIT](LICENSE)
