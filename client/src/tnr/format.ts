import { tr } from '../i18n';
import type { BuildResult } from './types';

export const RESULT = (): Record<BuildResult, { label: string; tone: string }> => ({
  succeeded: { label: tr('Réussi', 'Passed'), tone: 'ok' },
  partiallySucceeded: { label: tr('Partiel', 'Partial'), tone: 'warn' },
  failed: { label: tr('En échec', 'Failed'), tone: 'ko' },
  canceled: { label: tr('Annulé', 'Canceled'), tone: 'muted' },
  none: { label: '—', tone: 'muted' },
});

/** Resultat d'une etape (TaskResult Azure). */
export const STEP_RESULT = (): Record<string, string> => ({
  succeeded: tr('réussie', 'passed'),
  succeededWithIssues: tr('avec erreurs', 'with issues'),
  failed: tr('en échec', 'failed'),
  canceled: tr('annulée', 'canceled'),
  skipped: tr('ignorée', 'skipped'),
  abandoned: tr('abandonnée', 'abandoned'),
});

export const REASON = (): Record<string, string> => ({
  schedule: tr('planifié', 'scheduled'),
  manual: tr('manuel', 'manual'),
  individualCI: 'commit',
  batchedCI: 'commit',
  pullRequest: 'pull request',
});

/** "2 min 15 s", "45 s", "1 h 02 min" */
export function duration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

