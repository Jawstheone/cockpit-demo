/**
 * Planifications d'un pipeline Azure DevOps (triggers "schedule" de la definition) :
 * dernier creneau attendu, pour reperer un run planifie qui n'a pas eu lieu, et libelle lisible.
 *
 * `daysToBuild` est un masque de jours (ScheduleDays : lundi 1, mardi 2, mercredi 4, jeudi 8,
 * vendredi 16, samedi 32, dimanche 64, tous 127),
 * https://learn.microsoft.com/en-us/dotnet/api/microsoft.teamfoundation.build.webapi.scheduledays
 * Les TNR ont 31 (lundi a vendredi), coherent avec l'historique : aucun run le week-end.
 */

export interface Schedule {
  startHours: number;
  startMinutes: number;
  daysToBuild: number;
  timeZoneId?: string;
}

/** Fuseaux Windows renvoyes par Azure -> fuseaux IANA. Inconnu : Europe/Paris (fuseau des equipes). */
const WINDOWS_ZONES: Record<string, string> = {
  'Romance Standard Time': 'Europe/Paris',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest',
  'GMT Standard Time': 'Europe/London',
  UTC: 'UTC',
  'Coordinated Universal Time': 'UTC',
};

export const ianaZone = (windowsId: string | undefined): string => (windowsId && WINDOWS_ZONES[windowsId]) || 'Europe/Paris';

/** Bit ScheduleDays d'un jour JS (0 = dimanche). */
const DAY_BIT = [64, 1, 2, 4, 8, 16, 32];
const DAY_SHORT = ['lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.', 'dim.'];

interface LocalDate {
  year: number;
  month: number;
  day: number;
  weekday: number;
}

function localParts(instant: number, zone: string): LocalDate & { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(new Date(instant));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday')),
  };
}

/** Instant UTC d'une heure locale dans `zone` (deux passes pour les changements d'heure). */
function zonedToUtc(year: number, month: number, day: number, hour: number, minute: number, zone: string): number {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wanted;
  for (let i = 0; i < 2; i++) {
    const p = localParts(guess, zone);
    const seen = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    guess += wanted - seen;
  }
  return guess;
}

/** Dernier creneau planifie <= now, sur les 8 derniers jours ; null sans planification. */
export function lastScheduledSlot(schedules: Schedule[], now: number): number | null {
  let best: number | null = null;
  for (const s of schedules) {
    const zone = ianaZone(s.timeZoneId);
    for (let back = 0; back <= 8; back++) {
      const local = localParts(now - back * 86_400_000, zone);
      if (!(s.daysToBuild & (DAY_BIT[local.weekday] ?? 0))) continue;
      const slot = zonedToUtc(local.year, local.month, local.day, s.startHours, s.startMinutes, zone);
      if (slot > now) continue;
      if (best === null || slot > best) best = slot;
      break;
    }
  }
  return best;
}

const hhmm = (h: number, m: number) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

/** "lun.–ven. 03:00", "lun.–ven. 09:00 → 19:00 (11 runs)", "tous les jours 06:00". */
export function describeSchedules(schedules: Schedule[]): string {
  if (!schedules.length) return 'pas de planification';
  const groups = new Map<number, Schedule[]>();
  for (const s of schedules) groups.set(s.daysToBuild, [...(groups.get(s.daysToBuild) ?? []), s]);
  return [...groups.entries()]
    .map(([mask, list]) => {
      const times = list.map((s) => s.startHours * 60 + s.startMinutes).sort((a, b) => a - b);
      const fmt = (t: number) => hhmm(Math.floor(t / 60), t % 60);
      const first = times[0] ?? 0;
      const last = times[times.length - 1] ?? 0;
      const when = times.length > 3 ? `${fmt(first)} → ${fmt(last)} (${times.length} runs)` : times.map(fmt).join(', ');
      return `${describeDays(mask)} ${when}`;
    })
    .join(' · ');
}

function describeDays(mask: number): string {
  if ((mask & 127) === 127) return 'tous les jours';
  // Ordre lundi -> dimanche : bits 1, 2, 4, ... 64.
  const on = [0, 1, 2, 3, 4, 5, 6].filter((i) => mask & (1 << i));
  const contiguous = on.length > 2 && on.every((d, i) => i === 0 || d === (on[i - 1] ?? -2) + 1);
  if (contiguous) return `${DAY_SHORT[on[0] ?? 0]}–${DAY_SHORT[on[on.length - 1] ?? 0]}`;
  return on.map((i) => DAY_SHORT[i]).join(' ');
}
