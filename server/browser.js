import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from './config.js';

/**
 * Une page web ne peut pas ouvrir une fenetre de navigation privee :
 * c'est interdit par tous les navigateurs. D'ou ce compagnon local, qui
 * lance le navigateur en ligne de commande depuis TA machine.
 */

const CANDIDATES = {
  darwin: {
    chrome: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
    edge: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
    brave: ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
    chromium: ['/Applications/Chromium.app/Contents/MacOS/Chromium'],
  },
  win32: {
    chrome: [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      `${process.env.LOCALAPPDATA ?? ''}\\Google\\Chrome\\Application\\chrome.exe`,
    ],
    edge: [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    ],
    brave: [
      'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      'C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    ],
  },
  linux: {
    chrome: [
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/opt/google/chrome/chrome',
    ],
    chromium: ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'],
    edge: ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'],
    brave: ['/usr/bin/brave-browser'],
  },
};

const ORDER = ['chrome', 'edge', 'brave', 'chromium'];

export function resolveBrowser() {
  // Demo : aucun navigateur sur le serveur (et rien a reveler sur son systeme de fichiers).
  if (config.demo) return { path: null, family: null, exists: false };
  if (config.privateBrowser.executablePath) {
    return {
      path: config.privateBrowser.executablePath,
      family: 'custom',
      exists: fs.existsSync(config.privateBrowser.executablePath),
    };
  }
  const table = CANDIDATES[process.platform] ?? CANDIDATES.linux;
  const wanted = config.privateBrowser.browser;
  const families = wanted && wanted !== 'auto' ? [wanted] : ORDER;

  for (const family of families) {
    for (const candidate of table[family] ?? []) {
      if (fs.existsSync(candidate)) return { path: candidate, family, exists: true };
    }
  }
  return { path: null, family: null, exists: false };
}

function privateFlags(family, mode) {
  // Les pages Azure DevOps doivent s'ouvrir dans la session NORMALE : en
  // navigation privee on ne serait pas authentifie, et on perdrait l'interet.
  if (mode === 'normal') return ['--new-window'];

  if (mode === 'temp-profile') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-'));
    return ['--no-first-run', '--no-default-browser-check', `--user-data-dir=${dir}`, '--new-window'];
  }
  // Chromium, Edge et Brave acceptent tous --incognito ; Edge prefere --inprivate
  // mais accepte --incognito. On envoie le flag maison quand on le connait.
  if (family === 'edge') return ['--inprivate', '--new-window'];
  return ['--incognito', '--new-window'];
}

/**
 * Ouvre toutes les URLs d'un coup, en onglets d'une meme fenetre.
 * mode : "incognito" (defaut), "temp-profile", ou "normal" (session conservee).
 * Retourne { ok, browser, mode, urls } ou { ok:false, reason }.
 */
export function openPrivate(urls, { mode } = {}) {
  const clean = urls.filter(Boolean);
  if (!clean.length) return { ok: false, reason: 'Aucune URL a ouvrir.' };
  if (config.demo) {
    const n = clean.length;
    return {
      ok: false,
      demo: true,
      reason: `Démo : les sites sont fictifs. Dans l'outil réel, ${n > 1 ? `ces ${n} sites s'ouvrent` : 'ce site s\'ouvre'} d'un clic, en onglets d'une fenêtre de navigation privée sur le poste.`,
    };
  }

  const browser = resolveBrowser();
  if (!browser.exists) {
    return {
      ok: false,
      reason:
        'Aucun navigateur Chromium trouve. Renseigne privateBrowser.executablePath dans config/brands.json.',
    };
  }

  const chosenMode = mode ?? config.privateBrowser.mode ?? 'incognito';
  // "--" : fin des options pour Chromium, tout ce qui suit est une URL (defense en profondeur,
  // les URL sont deja filtrees par server/url-guard.js).
  const args = [...privateFlags(browser.family, chosenMode), '--', ...clean];

  const child = spawn(browser.path, args, { detached: true, stdio: 'ignore' });
  child.unref();

  return { ok: true, browser: browser.family ?? 'custom', path: browser.path, mode: chosenMode, urls: clean };
}
