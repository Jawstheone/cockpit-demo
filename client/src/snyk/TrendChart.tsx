import { useMemo, useState, type MouseEvent } from 'react';
import { tr } from '../i18n';
import { severityLabel, formatDay, formatNumber } from './format';
import type { ActivityPoint, Severity, Trend } from './types';

/* Couleurs de severite de l'interface Snyk (tokens --sev-* dans styles.css). Elles ne sont pas
 * une rampe ordinale : la legende, les etiquettes directes, l'infobulle et le tableau de donnees
 * portent la severite en texte. Activite : bleu / orange categoriels (orange clair sous 3:1, d'ou
 * l'infobulle et le tableau en relais). */
const STACK: Severity[] = ['critical', 'high', 'medium', 'low'];

const W = 760;
const H = 210;
const X0 = 40;
const X1 = W - 92; // place pour les etiquettes directes a droite
const TOP = 14;

function niceMax(v: number): number {
  if (v <= 5) return 5;
  const pow = 10 ** Math.floor(Math.log10(v));
  const n = v / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * pow;
}

function ticks(count: number, max: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < Math.min(count, max); i++) out.push(Math.round((i * (max - 1)) / Math.max(1, Math.min(count, max) - 1)));
  return [...new Set(out)];
}

export function TrendChart({ trend, severities }: { trend: Trend; severities: Severity[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const points = trend.points;
  const series = STACK.filter((s) => severities.includes(s));

  const geo = useMemo(() => {
    const n = points.length;
    const totals = points.map((p) => series.reduce((sum, s) => sum + p.open[s], 0));
    const max = niceMax(Math.max(1, ...totals));
    const x = (i: number) => X0 + (n <= 1 ? (X1 - X0) / 2 : (i / (n - 1)) * (X1 - X0));
    const y = (v: number) => H - (v / max) * (H - TOP);
    // Cumul par point : bandes empilees de bas (critique) en haut (basse).
    const stacks = points.map((p) => {
      let acc = 0;
      return series.map((s) => {
        const from = acc;
        acc += p.open[s];
        return { from, to: acc };
      });
    });
    const bands = series.map((s, k) => {
      if (!n) return { s, d: '', edge: '' };
      const top = points.map((_, i) => `${x(i).toFixed(1)},${y(stacks[i]![k]!.to).toFixed(1)}`);
      const bottom = points.map((_, i) => `${x(i).toFixed(1)},${y(stacks[i]![k]!.from).toFixed(1)}`).reverse();
      return { s, d: `M${top.join(' L')} L${bottom.join(' L')} Z`, edge: `M${top.join(' L')}` };
    });
    const firstReal = trend.firstCollectedDate ? points.findIndex((p) => p.date === trend.firstCollectedDate) : -1;
    return { n, max, x, y, stacks, bands, firstReal };
  }, [points, series, trend.firstCollectedDate]);

  if (!points.length) return <p className="empty">{tr('Pas encore de données sur cette période.', 'No data for this period yet.')}</p>;

  const { n, max, x, y, stacks, bands, firstReal } = geo;
  const last = points[n - 1]!;
  const reconstructedEnd = firstReal === -1 ? (points.every((p) => p.reconstructed) ? n - 1 : -1) : firstReal;

  const onMove = (e: MouseEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const i = n <= 1 ? 0 : Math.round(((px - X0) / (X1 - X0)) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };

  const hp = hover === null ? null : points[hover]!;
  const hx = hover === null ? 0 : x(hover);

  return (
    <div className="trend">
      <div className="trend__plot">
        <svg viewBox={`0 0 ${W} ${H + 22}`} width="100%" role="img" aria-label={tr(`Issues ouvertes par sévérité, ${formatDay(points[0]!.date)} au ${formatDay(last.date)}`, `Open issues by severity, ${formatDay(points[0]!.date)} to ${formatDay(last.date)}`)} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
          <defs>
            <pattern id="trend-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2="6" stroke="var(--border)" strokeWidth="2" />
            </pattern>
          </defs>
          {reconstructedEnd > 0 && (
            <g>
              <rect x={X0} y={TOP - 10} width={x(reconstructedEnd) - X0} height={H - TOP + 10} fill="url(#trend-hatch)" opacity="0.5" />
              <text x={X0 + 6} y={TOP} fontSize="10" fill="var(--text-muted)">
                {tr('reconstitué depuis les dates Snyk', 'reconstructed from Snyk dates')}
              </text>
            </g>
          )}
          {[0, max / 2, max].map((v) => (
            <g key={v}>
              <line x1={X0} y1={y(v)} x2={X1} y2={y(v)} stroke="var(--border)" strokeWidth="1" />
              <text x={X0 - 6} y={y(v) + 3.5} fontSize="10" fill="var(--text-muted)" textAnchor="end">
                {formatNumber(v)}
              </text>
            </g>
          ))}
          {bands.map((b) => (
            <path key={b.s} d={b.d} fill={`var(--sev-${b.s})`} />
          ))}
          {/* 2 px de surface entre les bandes empilees */}
          {bands.map((b) => (
            <path key={`${b.s}-edge`} d={b.edge} fill="none" stroke="var(--bg-elev)" strokeWidth="1.5" strokeLinejoin="round" />
          ))}
          {reconstructedEnd > 0 && firstReal !== -1 && (
            <line x1={x(firstReal)} y1={TOP - 10} x2={x(firstReal)} y2={H} stroke="var(--text-muted)" strokeDasharray="3 3" />
          )}
          {/* Etiquettes directes en bout de courbe (bande assez haute seulement) */}
          {series.map((s, k) => {
            const seg = stacks[n - 1]![k]!;
            const height = y(seg.from) - y(seg.to);
            if (height < 11) return null;
            return (
              <text key={s} x={X1 + 8} y={(y(seg.from) + y(seg.to)) / 2 + 3.5} fontSize="11" fill="var(--text)">
                {severityLabel(s)} {formatNumber(last.open[s])}
              </text>
            );
          })}
          {ticks(5, n).map((i) => (
            <text key={i} x={x(i)} y={H + 16} fontSize="10" fill="var(--text-muted)" textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}>
              {formatDay(points[i]!.date, true)}
            </text>
          ))}
          {hp && (
            <g pointerEvents="none">
              <line x1={hx} y1={TOP - 10} x2={hx} y2={H} stroke="var(--text-muted)" />
              {series.map((s, k) => (
                <circle key={s} cx={hx} cy={y(stacks[hover!]![k]!.to)} r="4" fill={`var(--sev-${s})`} stroke="var(--bg-elev)" strokeWidth="2" />
              ))}
            </g>
          )}
        </svg>
        {hp && (
          <div className="trend__tip" style={{ left: `${(hx / W) * 100}%`, transform: `translateX(${hx > W * 0.6 ? 'calc(-100% - 12px)' : '12px'})` }}>
            <strong>{formatDay(hp.date)}</strong>
            {hp.reconstructed && <span className="muted"> · {tr('reconstitué', 'reconstructed')}</span>}
            {[...series].reverse().map((s) => (
              <span key={s} className="trend__tip-row">
                <span className="sev-dot" style={{ background: `var(--sev-${s})` }} />
                {severityLabel(s)}
                <span className="num">{formatNumber(hp.open[s])}</span>
              </span>
            ))}
            <span className="trend__tip-row trend__tip-total">
              {tr('Total ouvertes', 'Total open')}<span className="num">{formatNumber(series.reduce((sum, s) => sum + hp.open[s], 0))}</span>
            </span>
            {!hp.reconstructed && (
              <span className="muted small">
                {formatNumber(hp.fixableOpen)} {tr('corrigeables', 'fixable')} · {formatNumber(hp.ignored)} {tr('ignorées Snyk', 'ignored in Snyk')}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="chart__legend">
        {[...series].reverse().map((s) => (
          <span key={s}>
            <span className="legend-box" style={{ background: `var(--sev-${s})` }} />
            {severityLabel(s)}
          </span>
        ))}
        {reconstructedEnd > 0 && (
          <span>
            <span className="legend-box legend-box--hatch" />
            {tr('reconstitué (sévérité actuelle, ignorées comptées sur toute leur vie)', 'reconstructed (current severity, ignored issues counted over their whole lifetime)')}
          </span>
        )}
      </div>
    </div>
  );
}

/** Nouvelles (au-dessus de l'axe) et resolues (en dessous) par jour. */
export function ActivityChart({ activity, from, to }: { activity: ActivityPoint[]; from: string; to: string }) {
  const [hover, setHover] = useState<ActivityPoint | null>(null);
  const days = useMemo(() => {
    const out: string[] = [];
    const cursor = new Date(`${from}T12:00:00Z`);
    const end = new Date(`${to}T12:00:00Z`);
    while (cursor <= end) {
      out.push(cursor.toISOString().slice(0, 10));
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return out;
  }, [from, to]);
  const byDay = new Map(activity.map((a) => [a.date, a]));
  const values = activity.flatMap((a) => [a.new + a.reopened, a.resolved]).sort((a, b) => b - a);
  // Un pic isole (ex. l'import initial : ~1 000 "nouvelles" le meme jour) ecraserait tout : on plafonne.
  const top = values[0] ?? 0;
  const second = values[1] ?? 0;
  const cap = top > 4 * Math.max(1, second) && second > 0 ? niceMax(second * 1.2) : niceMax(Math.max(1, top));
  const AH = 120;
  const mid = AH / 2 + 4;
  const n = Math.max(1, days.length);
  const step = (X1 - X0) / n;
  const bw = Math.max(1, Math.min(10, step - 2));
  const scale = (v: number) => (Math.min(v, cap) / cap) * (AH / 2 - 8);

  if (!activity.length) return <p className="empty small">{tr('Aucune issue découverte ni résolue sur la période.', 'No issues discovered or resolved in this period.')}</p>;

  const hx = hover ? X0 + days.indexOf(hover.date) * step + step / 2 : 0;
  return (
    <div className="trend">
      <div className="trend__plot">
        <svg viewBox={`0 0 ${W} ${AH + 22}`} width="100%" role="img" aria-label={tr('Issues nouvelles et résolues par jour', 'New and resolved issues per day')} onMouseLeave={() => setHover(null)}>
          <line x1={X0} y1={mid} x2={X1} y2={mid} stroke="var(--border)" />
          <text x={X0 - 6} y={mid - AH / 2 + 12} fontSize="10" fill="var(--text-muted)" textAnchor="end">
            +{formatNumber(cap)}
          </text>
          <text x={X0 - 6} y={mid + AH / 2 - 6} fontSize="10" fill="var(--text-muted)" textAnchor="end">
            −{formatNumber(cap)}
          </text>
          {days.map((date, i) => {
            const a = byDay.get(date);
            const cx = X0 + i * step + step / 2;
            const up = a ? a.new + a.reopened : 0;
            const down = a ? a.resolved : 0;
            return (
              <g key={date} onMouseEnter={() => a && setHover(a)}>
                {/* zone de survol plus large que la barre */}
                <rect x={X0 + i * step} y={4} width={step} height={AH} fill="transparent" />
                {up > 0 && <rect x={cx - bw / 2} y={mid - 1 - scale(up)} width={bw} height={scale(up)} rx={Math.min(2, bw / 2)} fill="var(--act-new)" />}
                {down > 0 && <rect x={cx - bw / 2} y={mid + 1} width={bw} height={scale(down)} rx={Math.min(2, bw / 2)} fill="var(--act-resolved)" />}
                {up > cap && (
                  <text x={cx} y={mid - scale(up) - 4} fontSize="10" fill="var(--text)" textAnchor="middle">
                    ▲ {formatNumber(up)}
                  </text>
                )}
                {down > cap && (
                  <text x={cx} y={mid + scale(down) + 12} fontSize="10" fill="var(--text)" textAnchor="middle">
                    ▼ {formatNumber(down)}
                  </text>
                )}
              </g>
            );
          })}
          {ticks(5, days.length).map((i) => (
            <text key={i} x={X0 + i * step + step / 2} y={AH + 18} fontSize="10" fill="var(--text-muted)" textAnchor={i === 0 ? 'start' : i === days.length - 1 ? 'end' : 'middle'}>
              {formatDay(days[i]!, true)}
            </text>
          ))}
          {hover && <line x1={hx} y1={4} x2={hx} y2={AH + 4} stroke="var(--text-muted)" pointerEvents="none" />}
        </svg>
        {hover && (
          <div className="trend__tip" style={{ left: `${(hx / W) * 100}%`, transform: `translateX(${hx > W * 0.6 ? 'calc(-100% - 12px)' : '12px'})` }}>
            <strong>{formatDay(hover.date)}</strong>
            <span className="trend__tip-row">
              <span className="sev-dot" style={{ background: 'var(--act-new)' }} />
              {tr('Nouvelles', 'New')}<span className="num">{formatNumber(hover.new)}</span>
            </span>
            {hover.reopened > 0 && (
              <span className="trend__tip-row">
                <span className="sev-dot" style={{ background: 'var(--act-new)' }} />
                {tr('Réintroduites', 'Reintroduced')}<span className="num">{formatNumber(hover.reopened)}</span>
              </span>
            )}
            <span className="trend__tip-row">
              <span className="sev-dot" style={{ background: 'var(--act-resolved)' }} />
              {tr('Résolues', 'Resolved')}<span className="num">{formatNumber(hover.resolved)}</span>
            </span>
          </div>
        )}
      </div>
      <div className="chart__legend">
        <span>
          <span className="legend-box" style={{ background: 'var(--act-new)' }} />
          {tr('nouvelles ou réintroduites (au-dessus)', 'new or reintroduced (above)')}
        </span>
        <span>
          <span className="legend-box" style={{ background: 'var(--act-resolved)' }} />
          {tr('résolues (en dessous)', 'resolved (below)')}
        </span>
      </div>
    </div>
  );
}
