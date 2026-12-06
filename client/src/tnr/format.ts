import type { BuildResult } from './types';

export const RESULT: Record<BuildResult, { label: string; tone: string }> = {
  succeeded: { label: 'Réussi', tone: 'ok' },
  partiallySucceeded: { label: 'Partiel', tone: 'warn' },
  failed: { label: 'En échec', tone: 'ko' },
  canceled: { label: 'Annulé', tone: 'muted' },
  none: { label: '—', tone: 'muted' },
};

/** Resultat d'une etape (TaskResult Azure). */
export const STEP_RESULT: Record<string, string> = {
  succeeded: 'réussie',
  succeededWithIssues: 'avec erreurs',
  failed: 'en échec',
  canceled: 'annulée',
  skipped: 'ignorée',
  abandoned: 'abandonnée',
};

export const REASON: Record<string, string> = { schedule: 'planifié', manual: 'manuel', individualCI: 'commit', batchedCI: 'commit', pullRequest: 'pull request' };

/** "2 min 15 s", "45 s", "1 h 02 min" */
export function duration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

