# Déployer la démo publique

L'instance publique tourne toujours en **mode démo** (`DEMO=1`). Le serveur l'impose lui-même : données simulées, variables sensibles effacées, réseau sortant, processus et écritures disque bloqués. Elle n'a besoin d'**aucun secret** ni d'aucun fichier de configuration.

Schéma : `navigateur → HTTPS → reverse proxy (Caddy ou nginx) → http://127.0.0.1:5174 → Cockpit`.

## Option A : Docker (recommandée)

Prérequis : Docker avec le plugin Compose.

```bash
git clone <URL du dépôt> cockpit && cd cockpit
docker compose up -d --build
docker compose ps            # état "healthy" après quelques secondes
curl -s http://127.0.0.1:5174/api/status
```

Ce que fait [compose.yaml](../compose.yaml) :
- l'image (voir le [Dockerfile](../Dockerfile)) construit le front, n'embarque que les dépendances de production et tourne avec l'utilisateur `node`, en `DEMO=1` ;
- le port n'est publié que sur `127.0.0.1` : seul le reverse proxy de la machine y accède ;
- `TRUST_PROXY=1` : l'adresse du visiteur est lue dans `X-Forwarded-For`, pour les limites de débit, et le cookie de session reçoit `Secure` en HTTPS ;
- système de fichiers en lecture seule, aucune capability, mémoire limitée à 512 Mo, logs bornés à 3 × 10 Mo ;
- un healthcheck interroge `GET /api/status` toutes les 30 s.

Mise à jour : `git pull && docker compose up -d --build`.

## Option B : service systemd

Prérequis : Node ≥ 22.18.

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin cockpit
sudo git clone <URL du dépôt> /opt/cockpit && cd /opt/cockpit
sudo npm ci && sudo npm run build && sudo npm prune --omit=dev
sudo cp deploy/cockpit.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now cockpit
journalctl -u cockpit -f
```

Le service [deploy/cockpit.service](../deploy/cockpit.service) écoute sur `127.0.0.1` (`HOST`), en lecture seule et sans privilège.

## Reverse proxy et HTTPS

- **Caddy** : [deploy/Caddyfile](../deploy/Caddyfile). Le certificat est automatique, et le flux de suivi des livraisons (SSE) passe sans tampon.
- **nginx** : [deploy/nginx.conf](../deploy/nginx.conf), avec un certificat obtenu par certbot. Le serveur envoie `X-Accel-Buffering: no` sur le flux SSE, plus un battement toutes les 15 s.

Dans les deux cas, remplacer `cockpit.example.com` par le sous-domaine réel, après avoir créé son enregistrement DNS (A/AAAA vers le VPS).

## Ce que le serveur fait déjà

- En-têtes de sécurité sur toutes les réponses : une CSP stricte (`'self'` seulement, aucun script en ligne), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy` et `Permissions-Policy`. HSTS est posé par le reverse proxy.
- Limites de débit par IP : 600 requêtes/min, dont 60 actions/min.
- Un état par visiteur, en mémoire : 1 h d'inactivité, 500 sessions au plus. Un redémarrage repart de zéro, ce qui est voulu.
- Arrêt propre sur `SIGTERM` (`docker stop`, `systemctl stop`).
- Logs sur la sortie standard uniquement.

## Vérifier après la mise en ligne

```bash
curl -sI https://cockpit.example.com/ | grep -iE 'content-security|strict-transport|x-frame'
curl -s https://cockpit.example.com/api/status | grep '"demo":true'
```
