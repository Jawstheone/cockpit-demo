import type { DisplayState, IssueKind, ProjectCategory, ProjectKind, Severity } from './types';

export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low'];

export const SEVERITY_LABEL: Record<Severity, string> = {
  critical: 'Critique',
  high: 'Haute',
  medium: 'Moyenne',
  low: 'Basse',
  info: 'Info',
};

export const SEVERITY_SHORT: Record<Severity, string> = { critical: 'C', high: 'H', medium: 'M', low: 'L', info: 'I' };

export const KIND_LABEL: Record<IssueKind, string> = {
  sca: 'Dépendance',
  code: 'Code',
  license: 'Licence',
  iac: 'IaC',
  other: 'Autre',
};

export const PROJECT_KIND_LABEL: Record<ProjectKind, string> = {
  sca: 'Dépendances',
  code: 'Code (SAST)',
  container: 'Image Docker',
  iac: 'Infra (IaC)',
};

export const CATEGORY_LABEL: Record<ProjectCategory, string> = {
  runtime: 'Runtime',
  tooling: 'Outillage',
  excluded: 'Exclu',
};

export const STATE_LABEL: Record<DisplayState, string> = {
  open: 'Ouverte',
  masked: 'Masquée',
  ignored: 'Ignorée Snyk',
  resolved: 'Résolue',
};

const NUMBER = new Intl.NumberFormat('fr-FR');
export const formatNumber = (n: number) => NUMBER.format(n);

/** "27 nov. 2026" ou, en court, "27 nov." */
export function formatDay(day: string, short = false): string {
  const date = new Date(`${day.slice(0, 10)}T12:00:00Z`);
  return date.toLocaleDateString('fr-FR', short ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function relative(iso: string | null): string {
  if (!iso) return 'jamais';
  const diff = Date.now() - new Date(iso).getTime();
  const future = diff < 0;
  const s = Math.abs(diff) / 1000;
  const text = s < 60 ? `${Math.round(s)} s` : s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} j`;
  return future ? `dans ${text}` : `il y a ${text}`;
}

/** Repo sans le prefixe de projet Azure ("Brand Sites/Web.App" -> "Web.App"). */
export const shortRepo = (repo: string) => repo.slice(repo.indexOf('/') + 1);
