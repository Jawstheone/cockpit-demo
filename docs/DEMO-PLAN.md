# Plan : transformer Cockpit en démo publique « mock only »

Le but : un dépôt GitHub public et une instance sur un VPS que n'importe qui peut parcourir et manipuler, sans compte ni secret, sans appel réseau vers un service réel.
Chaque phase se termine par `npm test && npm run typecheck && npm run build` et par un commit atomique en français. On ne pousse jamais sans l'accord de l'auteur.

Avant de commencer, poser à l'auteur les questions de la section « Décisions à prendre ». Ne pas les trancher seul.

---

## Phase 0 : anonymisation (bloquante, avant tout premier commit)

L'inventaire précis des termes à remplacer et le script de contrôle sont dans `CLAUDE.local.md` et `.private/` (non versionnés).

- [ ] Remplacer le nom de l'entreprise, des marques, des ressources cloud, des organisations Azure DevOps et Snyk, des repos, des pipelines, des URL et des identifiants (UUID) par un univers fictif cohérent. Proposer cet univers à l'auteur avant de l'appliquer.
- [ ] Renommer l'application en `cockpit`. Cela touche `package.json`, les préfixes des clés `localStorage` et le titre affiché au démarrage du serveur.
- [ ] Nettoyer les fixtures et les tests : `server/snyk/fixtures.ts`, `server/tnr/fixtures.ts` et les `*.test.ts`. Mettre à jour les tests en même temps et les garder verts.
- [ ] `README.md` (interne, environ 900 lignes) : le remplacer par un README public (voir phase 5). L'ancien peut servir de source pour `docs/` après anonymisation, ou être supprimé.
- [ ] `docs/prompt-remediation-snyk.md` et `.snyk` sont propres à l'environnement d'origine : à supprimer ou à généraliser.
- [ ] Vérifier les images de `client/public/` : il ne doit y avoir aucun logo ni nom interne.
- [ ] Faire passer le script de contrôle sans aucune occurrence, puis seulement faire le **premier commit**.

## Phase 1 : verrouiller le mode démo

- [x] Ajouter un mode `DEMO=1` qui implique `MOCK=1` et ne peut pas être désactivé par une autre variable. Le plus simple est de le rendre inconditionnel dans le build de démo.
- [x] Au démarrage en démo, refuser ou ignorer toutes les variables sensibles : `AZDO_*`, `SNYK_*`, `TEAMS_WEBHOOK_URL`, `*_SECRET`.
- [x] Ajouter un test qui vérifie qu'aucun `fetch` ou `execFile` réel n'est atteignable en démo, par exemple en remplaçant `globalThis.fetch` par une fonction qui lève une erreur.
- [x] Ajouter dans l'UI un bandeau discret : « Démo : données fictives, aucune action réelle ».

## Phase 2 : neutraliser les effets de bord (instance publique et partagée)

Routes et modules qui agissent ou écrivent aujourd'hui, même en mock :

| Route / module | Avant | En démo (fait) |
|---|---|---|
| `POST /api/open-private` (`browser.js`) | lance un navigateur **sur le serveur** (`spawn`) | aucun navigateur lancé ; message « sites fictifs » ✓ |
| `POST /api/health/restart` (`monitor.js`, `arm.js`) | simulé, mais écrit un journal d'audit sur disque | simulé, sans écriture disque ✓ |
| `POST /api/config/*` (`library.js`) | mock en mémoire, mais écrit dans `backups/` et `config-audit.log` | en mémoire uniquement, sauvegarde simulée ✓ |
| `POST /api/deploy` (`run.js`) | simulé, mais persiste `.run-state.json` | en mémoire ✓ |
| `POST /api/tnr/runs/.../relaunch` | file simulée (`fakeAzure.queue`) | conservé, par session ✓ |
| `PUT/DELETE /api/snyk/issues/:id/mask` | écrit en SQLite | base `:memory:` par session (données en phase 3) |
| `POST /api/snyk/refresh`, `/collect`, `/webhook`, `/alerts/test` | appels Snyk ou Teams réels | 403 avec message ✓ |
| `POST /api/ping`, `/api/ping-all` | `pingOnce` faisait un vrai `fetch` même en mock | simulé en mock ✓ |

- [x] **État par session** (décision de l'auteur) : `server/session.js`, AsyncLocalStorage et cookie `cockpit_sid` (HttpOnly, SameSite=Lax), expiration après 1 h d'inactivité, 500 sessions au plus, bouton « Réinitialiser ma démo ». Aucune écriture disque en démo (verrou `node:fs`).
- [x] Rate limiting vérifié : 600 requêtes et 60 actions (POST, PUT, DELETE) par minute et par IP, adapté à un usage public. `TRUST_PROXY=1` derrière le reverse proxy : à poser en phase 6 (il conditionne aussi l'attribut `Secure` du cookie).

## Phase 3 : données Snyk fictives (faite)

- [x] Générateur déterministe `server/snyk/demo-data.ts` (graine fixe) : 3 pôles (Front, Api, Devops), 16 projets, ~140 issues SCA, Code, licences et IaC. Paquets réels et vulnérables, classes CWE seulement, aucun CVE inventé.
- [x] Historique de 90 jours construit en rejouant une collecte par jour avec les vraies fonctions (`normalizeCollection`, `diffIssues`, `saveCollection`). On y trouve un sprint de remédiation, un repo retiré, un projet ajouté et des changements de gravité.
- [x] Masquages d'exemple : 3 risques acceptés et 1 attente de correctif.
- [x] `snyk.status()` renvoie « configuré » (OAuth, groupe). Le bouton « Rafraîchir » collecte depuis un faux client, sans réseau. Le prompt de remédiation fonctionne par repo.
- [x] Coût par visiteur : les 91 collectes (~100 ms) sont calculées au plus une fois par heure. Chaque base de session les rejoue ensuite en ~8 ms grâce à un changeset SQLite (`createSession` / `applyChangeset` de `node:sqlite`).
- [x] Tests : `server/snyk/demo-data.test.ts`. `server/demo.test.ts` couvre maintenant les routes Snyk et le rafraîchissement.

## Phase 4 : enrichir les autres mocks (faite)

- [x] **Livraison** : l'état reste rejouable grâce au bouton « Réinitialiser ma démo » de la phase 2. Les scénarios `MOCK_SCENARIO` restent utiles en local.
- [x] **TNR** : les captures sont des maquettes d'un site fictif « Brand 1 », dessinées sans dépendance (`server/tnr/demo-screenshots.ts`). On y voit une page d'erreur, une connexion bloquée et un bandeau cookies. Le log de l'étape Playwright est réaliste (121 lignes, 3 échecs, bilan).
- [x] **Health** : chaque marque a une URL de production (`config/brands.example.json`). La colonne Production montre maintenant Brand 4 « Migré » et la redirection de Brand 2. Le site en panne (Brand 5) et le 503 (Brand 2, staging origin) sont conservés.
- [x] **Configuration** : `server/demo.test.ts` déroule tout le parcours en mémoire : modification, ajout par marque, duplication, suppression, édition d'un groupe et découpage de Production.

## Phase 5 : vitrine (faite)

- [x] README public en anglais (`README.md`) et en français (`README.fr.md`) : pitch, captures (`docs/screenshots/`), architecture en schéma Mermaid, choix techniques, lancement local. Le lien vers la démo reste à ajouter (phase 6).
- [x] Page d'accueil : l'histoire du projet (« quand j'arrive chez un client… ») et un encadré sur la démo.
- [x] Interface bilingue FR/EN sans bibliothèque : `client/src/i18n.ts`, `tr('fr', 'en')` appelé au rendu, sélecteur dans l'en-tête, langue mémorisée. Les textes produits par le serveur restent en français : erreurs, prompts Claude Code, libellés d'environnements de la config, description des plannings TNR.
- [x] Licence MIT.
- [x] Fiche projet pour le site CV : `.private/fiche-cv.md` (non versionnée).

## Phase 6 : hébergement sur le VPS

Préparé dans le dépôt, indépendamment du VPS (voir [DEPLOY.md](DEPLOY.md)) :
- [x] `Dockerfile` en deux étapes (`node:22.23-bookworm-slim`, utilisateur `node`, `DEMO=1` imposé) et `compose.yaml` durci : lecture seule, aucune capability, 512 Mo, port publié sur `127.0.0.1` seulement. Testé en local : healthy, CSP vérifiée dans le navigateur.
- [x] Alternative `systemd` : `deploy/cockpit.service`, avec `HOST=127.0.0.1` et durcissement.
- [x] Healthcheck `GET /api/status`, logs sur stdout uniquement, arrêt propre sur `SIGTERM`.
- [x] En-têtes de sécurité côté serveur : CSP `'self'`, `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`. Cache long pour `dist/assets`, `no-cache` pour `index.html`.
- [x] Exemples de reverse proxy avec HTTPS et `TRUST_PROXY=1` : `deploy/Caddyfile` et `deploy/nginx.conf`.
- [x] CI GitHub Actions (`.github/workflows/ci.yml`) : tests et build (typecheck inclus), plus le build de l'image.
- [x] En ligne sur https://cockpit-demo.yakafaucon.fr : conteneur derrière le Caddy existant du VPS, sur un réseau Docker dédié. HTTPS, CSP, cookie `Secure` et suivi des livraisons en direct vérifiés.

---

## Décisions à prendre avec l'auteur

1. L'univers fictif : noms de l'entreprise, des marques et des domaines (par exemple `example.com`).
2. Langue de l'UI et du README : garder le français, passer à l'anglais, ou proposer les deux.
3. Réinitialisation de l'état partagé : périodique, au redémarrage, ou par session.
4. Stack du VPS et domaine.
5. Licence.
