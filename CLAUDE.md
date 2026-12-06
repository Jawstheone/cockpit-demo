# Cockpit — démo publique (mock only)

Ce dépôt est une **copie de démonstration** d'un outil interne de pilotage de sites web : livraison, configuration, supervision, tests de non-régression et sécurité, réunis sur une seule page.
L'objectif est d'en faire un **projet vitrine public**, à mettre sur le site CV de l'auteur :
- un dépôt GitHub public ;
- une instance hébergée sur un VPS, **uniquement en mode simulé (mock)** ;
- n'importe qui peut parcourir et utiliser l'application, avec des données fictives, sans jamais joindre un service réel.

> Lire d'abord `CLAUDE.local.md` (privé, non versionné). Il contient l'origine du projet, l'inventaire de ce qu'il faut anonymiser et les règles de travail de l'auteur.
> Le plan de travail détaillé est dans [docs/DEMO-PLAN.md](docs/DEMO-PLAN.md).

## État au moment de la copie (2026-12-06)

- Copie du code source au dernier commit de l'outil d'origine, **sans l'historique git** et sans remote : `git init` fait, **aucun commit encore**.
- `npm ci`, `npm test` (167/167), `npm run typecheck` et `npm run build` passent.
- Phase 0 (anonymisation) faite : univers neutre « Brand 1…7 », domaines `*.example.com`, org Azure DevOps `demo-org`, projet `Brand Sites`, ressources `rg-demo-*` et `app-demo-*`, UUID factices `00000000-0000-4000-8000-…`. Garder cette cohérence entre config, mocks, fixtures et tests.
- Décisions de l'auteur : UI bilingue FR/EN, état par session sur l'instance publique, licence MIT.

## Stack

- **Node ≥ 22.18**, ESM. Le serveur est en JS et TS, exécuté directement par Node (type stripping, pas d'étape de build côté serveur).
- **Express 4** + `express-rate-limit`. **SQLite intégré** (`node:sqlite`) pour l'historique Snyk.
- **React 18 + Vite** pour le front (`client/`). Le build va dans `dist/`, servi par Express.
- Tests : `node --test` sur `server/**/*.test.ts`, sans framework.
- Aucune autre dépendance. Garder ce minimalisme.

## Commandes

```bash
npm ci
npm test            # tests serveur
npm run typecheck   # client + serveur
npm run build       # typecheck + vite build -> dist/
npm run dev:mock    # serveur en MOCK=1 + Vite (http://localhost:5173)
MOCK=1 npm start    # serveur seul, sert dist/ (port 5174 par défaut)
npm run start:demo  # idem en DEMO=1 : mock forcé, variables sensibles ignorées, réseau et processus bloqués
docker compose up -d --build  # image de démo durcie (voir docs/DEPLOY.md)
```

## Architecture

| Onglet (hash) | Front | Serveur | Source réelle | Mock actuel |
|---|---|---|---|---|
| Accueil (`#`) | `client/src/home/HomePage.tsx` | — | — | statique |
| Livraison (`#release`) | `App.tsx`, `components/*` | `azure.js`, `run.js`, `versions.js`, `browser.js` | Azure DevOps Releases | `server/mock.js` (scénarios `MOCK_SCENARIO`) |
| Configuration (`#config`) | `client/src/config/*` | `library.js` | Azure DevOps Variable Groups | `server/mock.js` |
| Health (`#health`) | `client/src/health/*` | `health.js`, `monitor.js`, `arm.js` | sites web + Azure CLI (`az`) | `monitor.js` (pings, logs et redémarrage simulés) |
| TNR (`#tnr`) | `client/src/tnr/*` | `server/tnr/*` | pipelines Playwright Azure DevOps | `server/tnr/fixtures.ts` (`fakeAzure`) |
| Snyk (`#snyk`) | `client/src/snyk/*` | `server/snyk/*` | API REST Snyk | `server/snyk/demo-data.ts` : 90 jours d'historique fictif rejoués dans la base `:memory:` de chaque session |

Autres points :
- Le routage se fait par hash dans `client/src/App.tsx` (`TABS`, `tabFromHash`).
- Toute l'API est sous `/api/*`, définie dans `server/index.js`.
- `config.mock` vient de `server/config.js` (`MOCK=1`). Sans `config/brands.json`, c'est `config/brands.example.json` qui sert (7 marques « Brand 1…7 »).
- Mode démo : `server/demo.js`, activé par `DEMO=1` dans `server/config.js` avant tout autre module (mock forcé, env nettoyé, `fetch`, `http(s)` et `child_process` bloqués). `server/demo.test.ts` parcourt l'API en démo et échoue au moindre appel externe : l'enrichir à chaque nouvelle route.
- État par session en démo : `server/session.js` (AsyncLocalStorage, cookie `cockpit_sid`). Tout état modifiable d'un module passe par `sessionState(() => ({ ... }))`, jamais par une variable de module : sinon les visiteurs de l'instance publique le partagent. Hors démo, l'état reste global.
- Garde-fous existants à conserver : `GUARD_NO_APPROVALS`, `GUARD_LIBRARY` (dans `azure.js`, `library.js` et `mock.js`), `url-guard.js`, `public-error.js` (aucune fuite d'erreur interne) et `rate-limit.js`.
- UI bilingue : `client/src/i18n.ts`. Tout texte affiché passe par `tr('fr', 'en')`, appelé au rendu et jamais dans une constante de module : changer de langue remonte l'application. Les dates passent par `locale()`.
- Prompts Claude Code générés à la demande : `server/tnr/prompt.ts` et `server/snyk/prompt.ts`. C'est le point fort de l'outil, à mettre en avant dans la démo.

## Règles de travail

- **Langue** : échanges, commentaires et messages de commit en français.
- **Commits** atomiques et lisibles, un par sujet. **Ne jamais pousser sans l'accord explicite de l'auteur.**
- **Pas de nouvelle dépendance** sans demander, et toute version doit avoir au moins 14 jours. Préférer les modules intégrés à Node.
- **Aucun secret en dur.** La démo ne doit avoir besoin d'aucun secret pour tourner.
- Après chaque changement : `npm test`, `npm run typecheck` et `npm run build`.
- Style du code : quotes simples, largeur 180, virgules finales. Il n'y a pas de config Prettier : ne pas reformater des fichiers entiers.
- En cas de doute sur une API ou une doc, aller vérifier et citer l'URL plutôt que deviner.
- Le mode démo doit être **verrouillé côté serveur** : aucune variable d'environnement ne doit pouvoir réactiver un appel réel sur l'instance publique.
