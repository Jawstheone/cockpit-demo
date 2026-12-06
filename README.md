# Cockpit

Un poste de pilotage pour une flotte de sites web. Il réunit sur une seule page la livraison, la configuration, la supervision, les tests de non-régression et la sécurité.

> **Démo : données fictives, aucune action réelle.** Ce dépôt est une version de démonstration. Toutes les intégrations (Azure DevOps, Azure, Snyk, Teams) y sont simulées.

README complet à venir.

## Lancer en local

Il faut Node ≥ 22.18.

```bash
npm ci
npm run dev:mock    # http://localhost:5173
```

## Commandes

```bash
npm test            # tests serveur (node --test)
npm run typecheck   # client + serveur
npm run build       # typecheck + build Vite -> dist/
MOCK=1 npm start    # sert dist/ sur http://localhost:5174
```

## Licence

MIT
