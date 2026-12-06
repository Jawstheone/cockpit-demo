/**
 * Mode demo (DEMO=1) : instance publique, donnees simulees, aucun appel reel.
 *
 * Verrouille cote serveur, au chargement de config.js (avant tout autre module) :
 *  - implique MOCK=1, quelle que soit la valeur de MOCK ;
 *  - retire de l'environnement toutes les variables sensibles (identifiants Azure DevOps, Azure, Snyk,
 *    lien Teams, secrets), meme si elles viennent de .env ;
 *  - remplace fetch, http(s).request/get, les fonctions de node:child_process et les ecritures de
 *    node:fs par des fonctions qui refusent l'appel : un oubli de garde dans un module leve une erreur
 *    au lieu de joindre un service ou d'ecrire sur le disque de l'instance.
 */
import childProcess from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';

/** Variables jamais lues en demo. */
export const SENSITIVE_ENV = /^(AZDO_|AZURE_|ARM_|SNYK_)|^TEAMS_WEBHOOK_URL$|^BRANDS_FILE$|_(SECRET|TOKEN|PAT|PASSWORD|KEY)$/i;

export function isDemoEnv(env = process.env) {
  return env.DEMO === '1' || env.DEMO === 'true';
}

/** Supprime les variables sensibles de env. Renvoie leurs noms (jamais leurs valeurs). */
export function scrubEnv(env = process.env) {
  const removed = Object.keys(env).filter((name) => SENSITIVE_ENV.test(name));
  for (const name of removed) delete env[name];
  return removed;
}

export class DemoBlockedError extends Error {
  constructor(what) {
    super(`Mode démo : appel externe refusé (${what})`);
    this.name = 'DemoBlockedError';
  }
}

const CHILD_PROCESS_FUNCTIONS = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];
const FS_WRITE_FUNCTIONS = [
  'writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'mkdir', 'mkdirSync', 'mkdtemp', 'mkdtempSync',
  'rename', 'renameSync', 'copyFile', 'copyFileSync', 'cp', 'cpSync', 'rm', 'rmSync', 'rmdir', 'rmdirSync',
  'unlink', 'unlinkSync', 'truncate', 'truncateSync', 'symlink', 'symlinkSync', 'createWriteStream',
];
const blocked = [];
let locked = false;

/** Appels refuses depuis le verrouillage (pour les tests et les logs). */
export function blockedCalls() {
  return [...blocked];
}

/** Verrouille le reseau sortant et les processus fils. Idempotent. */
export function lockOutbound() {
  if (locked) return;
  locked = true;
  const refuse = (what) => {
    blocked.push(what);
    console.error(`  [demo] ${what} refusé`);
    throw new DemoBlockedError(what);
  };
  globalThis.fetch = async (input) => refuse(`fetch ${input instanceof Request ? input.url : String(input)}`);
  for (const [name, mod] of [['http', http], ['https', https]]) {
    mod.request = () => refuse(`${name}.request`);
    mod.get = () => refuse(`${name}.get`);
  }
  for (const fn of CHILD_PROCESS_FUNCTIONS) childProcess[fn] = () => refuse(`child_process.${fn}`);
  // Instance publique et partagee : rien ne s'ecrit sur son disque (journaux, sauvegardes, etat).
  for (const fn of FS_WRITE_FUNCTIONS) {
    fs[fn] = (target) => refuse(`fs.${fn} ${String(target)}`);
    if (fn in fs.promises) fs.promises[fn] = async (target) => refuse(`fs.promises.${fn} ${String(target)}`);
  }
  // Les imports nommes (import { execFile } from 'node:child_process') voient aussi la version bloquee.
  syncBuiltinESMExports();
}
