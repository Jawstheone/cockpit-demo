import { locale, tr } from '../i18n';
import type { DisplayState, IssueKind, ProjectCategory, ProjectKind, Severity } from './types';

export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low'];

export const severityLabel = (s: Severity): string =>
  ({ critical: tr('Critique', 'Critical'), high: tr('Haute', 'High'), medium: tr('Moyenne', 'Medium'), low: tr('Basse', 'Low'), info: 'Info' })[s];

/** Pluriel des gravites ("Critiques", "Criticals" n'existe pas : "Critical" en anglais). */
export const severityPlural = (s: Severity): string =>
  ({ critical: tr('Critiques', 'Critical'), high: tr('Hautes', 'High'), medium: tr('Moyennes', 'Medium'), low: tr('Basses', 'Low'), info: 'Info' })[s];

export const SEVERITY_SHORT: Record<Severity, string> = { critical: 'C', high: 'H', medium: 'M', low: 'L', info: 'I' };

export const kindLabel = (k: IssueKind): string =>
  ({ sca: tr('Dépendance', 'Dependency'), code: 'Code', license: tr('Licence', 'License'), iac: 'IaC', other: tr('Autre', 'Other') })[k];

export const projectKindLabel = (k: ProjectKind): string =>
  ({ sca: tr('Dépendances', 'Dependencies'), code: 'Code (SAST)', container: tr('Image Docker', 'Docker image'), iac: tr('Infra (IaC)', 'Infra (IaC)') })[k];

export const categoryLabel = (c: ProjectCategory): string => ({ runtime: 'Runtime', tooling: tr('Outillage', 'Tooling'), excluded: tr('Exclu', 'Excluded') })[c];

export const stateLabel = (st: DisplayState): string =>
  ({ open: tr('Ouverte', 'Open'), masked: tr('Masquée', 'Hidden'), ignored: tr('Ignorée Snyk', 'Ignored in Snyk'), resolved: tr('Résolue', 'Resolved') })[st];

export const formatNumber = (n: number) => new Intl.NumberFormat(locale()).format(n);

/** "27 nov. 2026" ou, en court, "27 nov." */
export function formatDay(day: string, short = false): string {
  const date = new Date(`${day.slice(0, 10)}T12:00:00Z`);
  return date.toLocaleDateString(locale(), short ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function relative(iso: string | null): string {
  if (!iso) return tr('jamais', 'never');
  const diff = Date.now() - new Date(iso).getTime();
  const future = diff < 0;
  const s = Math.abs(diff) / 1000;
  const text = s < 60 ? `${Math.round(s)} s` : s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} ${tr('j', 'd')}`;
  return future ? tr(`dans ${text}`, `in ${text}`) : tr(`il y a ${text}`, `${text} ago`);
}

/** Repo sans le prefixe de projet Azure ("Brand Sites/Web.App" -> "Web.App"). */
export const shortRepo = (repo: string) => repo.slice(repo.indexOf('/') + 1);
