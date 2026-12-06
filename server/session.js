/**
 * Etat par session (instance de demonstration publique).
 *
 * Chaque module garde son etat via sessionState(init) au lieu d'une variable globale :
 *  - en demo, chaque visiteur (cookie cockpit_sid) a son propre etat, cree a la premiere lecture ;
 *  - hors demo (outil sur le poste), un seul etat global, comme avant.
 * La session courante suit la requete dans tout le code asynchrone (promesses, timers) grace a
 * AsyncLocalStorage : une livraison simulee lancee par un visiteur continue dans sa session.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';

export const SESSION_COOKIE = 'cockpit_sid';
export const SESSION_IDLE_MS = 60 * 60 * 1000;
export const MAX_SESSIONS = 500;

const als = new AsyncLocalStorage();
/** sid -> session, dans l'ordre d'utilisation (la plus ancienne en tete). */
const sessions = new Map();
const globalStates = new Map();
const SID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Accesseur de l'etat d'un module : l'etat de la session courante, sinon l'etat global. */
export function sessionState(init) {
  const key = Symbol('state');
  return () => {
    const states = als.getStore()?.states ?? globalStates;
    if (!states.has(key)) states.set(key, init());
    return states.get(key);
  };
}

function newSession(now, id = randomUUID()) {
  const session = { id, lastSeen: now, states: new Map() };
  sessions.set(session.id, session);
  return session;
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

function setCookie(req, res, sid) {
  // Secure seulement en HTTPS (derriere le reverse proxy, avec TRUST_PROXY) : en local, http://localhost.
  res.append('Set-Cookie', `${SESSION_COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax${req.secure ? '; Secure' : ''}`);
}

/** Retire les sessions inactives, puis les plus anciennes au-dela du plafond. */
function sweep(now, { idleMs, maxSessions }) {
  for (const [sid, session] of sessions) {
    if (now - session.lastSeen <= idleMs) break; // Map triee par derniere utilisation
    sessions.delete(sid);
  }
  while (sessions.size >= maxSessions) sessions.delete(sessions.keys().next().value);
}

/** Middleware : en demo, execute la suite de la requete dans la session du cookie (creee au besoin). */
export function sessionMiddleware({ idleMs = SESSION_IDLE_MS, maxSessions = MAX_SESSIONS, now = Date.now } = {}) {
  return (req, res, next) => {
    if (!config.demo) return next();
    const t = now();
    const sid = readCookie(req, SESSION_COOKIE);
    const validSid = sid && SID_RE.test(sid) ? sid : null;
    let session = validSid ? sessions.get(validSid) : undefined;
    if (session && t - session.lastSeen > idleMs) {
      sessions.delete(session.id);
      session = undefined;
    }
    if (session) {
      // Remise en fin de Map : l'ordre reste celui de la derniere utilisation.
      sessions.delete(session.id);
      sessions.set(session.id, session);
      session.lastSeen = t;
    } else {
      sweep(t, { idleMs, maxSessions });
      // Cookie bien forme mais session expiree ou evincee : on garde son identifiant, pour que des
      // requetes paralleles portant ce meme cookie retombent toutes dans la meme session neuve.
      session = newSession(t, validSid ?? undefined);
      if (session.id !== sid) setCookie(req, res, session.id);
    }
    als.run(session, next);
  };
}

/** Repart d'un etat neuf : nouvelle session et nouveau cookie (l'ancienne est oubliee). */
export function resetSession(req, res) {
  const current = als.getStore();
  if (current) sessions.delete(current.id);
  const session = newSession(Date.now());
  setCookie(req, res, session.id);
  return session;
}

/** Nombre de sessions en memoire (supervision, tests). */
export function sessionCount() {
  return sessions.size;
}
