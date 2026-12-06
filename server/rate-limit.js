/**
 * Limites de debit par adresse IP (express-rate-limit), signalees manquantes par Snyk Code.
 *
 * - toutes les routes (API et fichiers statiques) : 600 requetes / minute. Large : l'interface
 *   rafraichit au plus toutes les 60 s, le health check fait une requete par environnement ;
 * - actions (POST / PUT / DELETE : deployer, redemarrer, collecter, masquer...) : 60 / minute.
 *
 * Derriere un proxy (appli hebergee), definir TRUST_PROXY (nombre de proxys, ex. 1) pour que
 * l'adresse du client soit lue dans X-Forwarded-For, sinon tous les clients partagent la limite.
 */
import { rateLimit } from 'express-rate-limit';

const message = (what) => ({ error: `Trop de ${what} : réessaie dans une minute.` });

export function createLimiters({ windowMs = 60_000, all = 600, actions = 60 } = {}) {
  const common = { windowMs, standardHeaders: 'draft-7', legacyHeaders: false };
  return {
    all: rateLimit({ ...common, limit: all, message: message('requêtes') }),
    actions: rateLimit({
      ...common,
      limit: actions,
      message: message('actions'),
      skip: (req) => req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS',
    }),
  };
}

/** Valeur de TRUST_PROXY pour app.set('trust proxy') : nombre de proxys, sinon false. */
export function trustProxySetting(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return false;
  const hops = Number(value);
  return Number.isInteger(hops) && hops >= 0 ? hops : false;
}
