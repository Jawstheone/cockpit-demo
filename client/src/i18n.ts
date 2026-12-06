/**
 * Interface bilingue FR/EN, sans dependance : chaque texte est ecrit sur place dans les deux langues,
 * `tr('Livrer', 'Deliver')`. Changer de langue remonte l'application (cle sur la racine, main.tsx) :
 * tous les composants relisent `tr` sans contexte React a propager.
 * Les textes produits par le serveur (erreurs, prompts Claude Code) restent en francais.
 */
import { useSyncExternalStore } from 'react';

export type Lang = 'fr' | 'en';

const STORAGE_KEY = 'cockpit-lang';
const listeners = new Set<() => void>();

function initialLang(): Lang {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'fr' || stored === 'en') return stored;
  } catch {
    // stockage indisponible (navigation privee stricte) : langue du navigateur
  }
  return navigator.language?.toLowerCase().startsWith('fr') ? 'fr' : 'en';
}

let current: Lang = initialLang();
document.documentElement.lang = current;

export const lang = (): Lang => current;

/** Le texte dans la langue courante. */
export const tr = (fr: string, en: string): string => (current === 'en' ? en : fr);

/** Locale des dates et nombres (Intl, toLocale*). */
export const locale = (): string => (current === 'en' ? 'en-GB' : 'fr-FR');

export function setLang(next: Lang): void {
  if (next === current) return;
  current = next;
  document.documentElement.lang = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // ignore
  }
  listeners.forEach((listener) => listener());
}

/** Langue courante, pour la racine : la change remonte l'application. */
export function useLang(): Lang {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
