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

## Phase 3 : données Snyk fictives

Aujourd'hui, l'onglet Snyk est vide en mock : il n'y a ni collecte ni base. Il faut :
- [ ] un générateur de données démo déterministe, avec une graine fixe : des projets répartis sur 3 « pôles » (orgs), des issues de toutes gravités, SCA, Code et licences, des correctifs disponibles, quelques issues ignorées ou masquées ;
- [ ] **un historique d'environ 90 jours** de `snapshot_counts` et `issue_events`, pour que la courbe de tendance, le « top à traiter » et les événements soient parlants ;
- [ ] le générateur doit passer par `server/snyk/store.ts` (schéma existant), en s'inspirant de `server/snyk/fixtures.ts` ;
- [ ] `snyk.status()` doit renvoyer un état « configuré, démo » ;
- [ ] le prompt de remédiation par repo (`server/snyk/prompt.ts`) doit fonctionner sur ces données.

## Phase 4 : enrichir les autres mocks

- [ ] **Livraison** : les scénarios `MOCK_SCENARIO` existent (`normal`, `uptodate`, `noprod`, `delivered`). Il faut que la démo retombe sur un état rejouable, par exemple avec un bouton « réinitialiser la démo ».
- [ ] **TNR** : `server/tnr/fixtures.ts` contient déjà des runs, des échecs, des logs et des captures. Remplacer les captures factices par des images de démo crédibles et anonymes.
- [ ] **Health** : redirections et sites en panne simulés dans `monitor.js` (`mockRedirect`, `mockDown`). Les garder, avec des noms fictifs.
- [ ] **Configuration** : vérifier que tout le parcours (matrice de clés, édition, duplication, découpage) fonctionne en mémoire.

## Phase 5 : vitrine

- [ ] Rédiger un **README public**, en français ou en anglais selon le choix de l'auteur : le pitch, des captures, un lien vers la démo, l'architecture (schéma), les choix techniques (zéro dépendance lourde, garde-fous, SQLite intégré, prompts Claude Code) et le lancement local en une commande.
- [ ] Adapter la page d'accueil (`HomePage.tsx`) au contexte démo.
- [ ] Ajouter une licence, au choix de l'auteur.
- [ ] Préparer une courte fiche projet pour le site CV : titre, résumé, stack, liens.

## Phase 6 : hébergement sur le VPS

Le VPS de l'auteur est inconnu à ce stade : lui demander l'OS, le reverse proxy en place (nginx, Caddy, Traefik), s'il utilise Docker, et le domaine ou sous-domaine visé.
- [ ] Choisir entre un `Dockerfile` multi-étapes (build Vite, puis image `node:22-alpine` qui sert `dist/` en `DEMO=1`) et un service `systemd`.
- [ ] Ajouter un healthcheck (`GET /api/status`) et des logs sur stdout uniquement.
- [ ] Mettre en place le HTTPS via le reverse proxy existant, avec `TRUST_PROXY=1`.
- [ ] Optionnel : une CI GitHub Actions qui exécute tests, typecheck et build sur chaque push.

---

## Décisions à prendre avec l'auteur

1. L'univers fictif : noms de l'entreprise, des marques et des domaines (par exemple `example.com`).
2. Langue de l'UI et du README : garder le français, passer à l'anglais, ou proposer les deux.
3. Réinitialisation de l'état partagé : périodique, au redémarrage, ou par session.
4. Stack du VPS et domaine.
5. Licence.
