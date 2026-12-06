import { useCallback, useEffect, useState } from 'react';
import { healthApi } from '../api';
import { ErrorBox, Modal, toError } from '../config/Modal';
import type { MetricPoint, ServerDetail, ServerMetric, ServerPlan, ServersData } from './types';
import { lang, locale, tr } from '../i18n';

const WARN = 70;
const ALERT = 85;
const INSTANCE_COLORS = ['#7d9dff', '#c084fc', '#2dd4bf', '#fbbf24', '#f472b6', '#a3e635'];

export const tone = (v: number | null) => (v === null ? 'var(--text-muted)' : v >= ALERT ? 'var(--ko)' : v >= WARN ? 'var(--warn)' : 'var(--ok)');
const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v)}${tr(' %', '%')}`);
/** Separateur decimal de la langue courante. */
const dec = (s: string) => (lang() === 'en' ? s : s.replace('.', ','));

export function formatBytes(bytes: number | null) {
  if (bytes === null) return '—';
  const mo = bytes / 1024 ** 2;
  return mo >= 1000 ? `${dec((mo / 1024).toFixed(1))} ${tr('Go', 'GB')}` : `${Math.round(mo)} ${tr('Mo', 'MB')}`;
}

const level = (plan: ServerPlan) => Math.max(plan.cpu?.now ?? 0, plan.ram?.now ?? 0);

/* ------------------------------- Jauges -------------------------------- */

const OUTER = Math.PI * 56;
const INNER = Math.PI * 46;

function Gauge({ label, value, sub, size = 120 }: { label: string; value: number | null; sub: string; size?: number }) {
  const color = tone(value);
  return (
    <div className="gauge">
      <span className="gauge__label">{label}</span>
      <svg viewBox="0 0 140 84" width={size} height={size * 0.6} role="img" aria-label={`${label} ${pct(value)}`}>
        <path d="M 14 74 A 56 56 0 0 1 126 74" fill="none" stroke="var(--ok)" strokeWidth="3" strokeDasharray={`${OUTER * 0.7} 1000`} />
        <path d="M 14 74 A 56 56 0 0 1 126 74" fill="none" stroke="var(--warn)" strokeWidth="3" strokeDasharray={`${OUTER * 0.15} 1000`} strokeDashoffset={-OUTER * 0.7} />
        <path d="M 14 74 A 56 56 0 0 1 126 74" fill="none" stroke="var(--ko)" strokeWidth="3" strokeDasharray={`${OUTER * 0.15} 1000`} strokeDashoffset={-OUTER * 0.85} />
        <path d="M 24 74 A 46 46 0 0 1 116 74" fill="none" stroke="var(--gauge-track)" strokeWidth="13" />
        {value !== null && (
          <path d="M 24 74 A 46 46 0 0 1 116 74" fill="none" stroke={color} strokeWidth="13" strokeDasharray={`${(Math.min(100, value) / 100) * INNER} 1000`} />
        )}
        <text x="70" y="72" textAnchor="middle" fontSize="22" fontWeight="600" fill={color}>
          {pct(value)}
        </text>
      </svg>
      <span className="gauge__sub">{sub}</span>
    </div>
  );
}

function Spark({ series, color }: { series: MetricPoint[]; color: string }) {
  const pts = series.map((p, i) => ({ i, v: p.v })).filter((p): p is { i: number; v: number } => p.v !== null);
  if (pts.length < 2) return <div className="spark spark--empty" />;
  const n = Math.max(1, series.length - 1);
  const points = pts.map((p) => `${((p.i / n) * 120).toFixed(1)},${(24 - (p.v / 100) * 22).toFixed(1)}`).join(' ');
  return (
    <svg className="spark" viewBox="0 0 120 26" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={points} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function MetricBlock({ label, metric, sub, compact }: { label: string; metric: ServerMetric | null; sub: string; compact: boolean }) {
  const value = metric?.now ?? null;
  return (
    <div className="metric">
      <Gauge label={label} value={value} sub={sub} size={compact ? 96 : 120} />
      {metric && <Spark series={metric.series} color={tone(value)} />}
      {metric && (
        <span className="metric__foot">
          <span>−1 h</span>
          <span>{tr('pic', 'peak')} {pct(metric.peak)}</span>
        </span>
      )}
    </div>
  );
}

/* ------------------------------- Cartes -------------------------------- */

function ServerCard({ plan, compact, onOpen }: { plan: ServerPlan; compact: boolean; onOpen: () => void }) {
  const lvl = level(plan);
  const ramUsed =
    plan.memGb && plan.ram?.now != null ? `${dec(((plan.memGb * plan.ram.now) / 100).toFixed(1))} / ${dec(String(plan.memGb))} ${tr('Go', 'GB')}` : tr('mémoire', 'memory');
  const instances = (plan.cpu?.instances ?? []).map((inst) => ({
    ...inst,
    ram: plan.ram?.instances.find((r) => r.name === inst.name)?.now ?? null,
  }));
  return (
    <button
      type="button"
      className={`server ${compact ? 'server--compact' : ''} ${lvl >= ALERT ? 'server--alert' : lvl >= WARN ? 'server--warn' : ''}`}
      onClick={onOpen}
      title={`${plan.name} · ${plan.resourceGroup}`}
    >
      <span className="server__head">
        <strong>{plan.label}</strong>
        <span className="muted small">
          {plan.sku} · {plan.capacity} inst.
        </span>
      </span>
      {plan.error ? (
        <span className="ko small">{plan.error}</span>
      ) : (
        <span className="server__gauges">
          <MetricBlock label="CPU" metric={plan.cpu} sub={plan.cores ? `${plan.cores * plan.capacity} vCPU` : tr('moyenne', 'average')} compact={compact} />
          <MetricBlock label="RAM" metric={plan.ram} sub={ramUsed} compact={compact} />
        </span>
      )}
      {instances.length > 1 && (
        <span className="server__instances">
          {instances.map((inst) => (
            <span key={inst.name} className="chip" title={inst.name} style={{ color: tone(Math.max(inst.now ?? 0, inst.ram ?? 0)) }}>
              {inst.label} · {pct(inst.now)} / {pct(inst.ram)}
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

export function ServersBand({
  data,
  error,
  loading,
  onOpen,
  onRefresh,
}: {
  data: ServersData | null;
  error: string | null;
  loading: boolean;
  onOpen: (plan: ServerPlan) => void;
  onRefresh: () => void;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 10_000);
    return () => clearInterval(timer);
  }, []);

  const main = data?.plans.filter((p) => p.group === 'main') ?? [];
  const prod = data?.plans.filter((p) => p.group === 'prod') ?? [];
  const alerts = data?.plans.filter((p) => level(p) >= ALERT).length ?? 0;
  const warns = data?.plans.filter((p) => level(p) >= WARN && level(p) < ALERT).length ?? 0;
  const age = data ? Math.max(0, Math.round((Date.now() - new Date(data.loadedAt).getTime()) / 1000)) : null;

  return (
    <section className="card">
      <header className="card__head">
        <h2>
          {tr('Serveurs', 'Servers')}{' '}
          {alerts > 0 && <span className="tag tag--ko">{tr(`${alerts} en alerte`, `${alerts} on alert`)}</span>}{' '}
          {warns > 0 && <span className="tag tag--warn">{warns > 1 ? tr(`${warns} chargés`, `${warns} under load`) : tr(`${warns} chargé`, `${warns} under load`)}</span>}
        </h2>
        <div className="row-actions row-actions--tight">
          <span className="muted small">
            Azure Monitor ·{' '}
            {age === null
              ? tr('lecture…', 'loading…')
              : age < 60
                ? tr(`mis à jour il y a ${age} s`, `updated ${age} s ago`)
                : tr(`mis à jour il y a ${Math.round(age / 60)} min`, `updated ${Math.round(age / 60)} min ago`)}{' '}
            · {tr('~1 min de décalage', '~1 min delay')}
          </span>
          <span className="live">
            <span className="live__dot" />
            live 60 s
          </span>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onRefresh} disabled={loading}>
            ↻
          </button>
        </div>
      </header>
      {error && <p className="warn-inline">{error}</p>}
      {!data && !error && <p className="empty">{tr('Lecture des métriques Azure (la première fois prend une vingtaine de secondes)…', 'Loading Azure metrics (the first time takes about twenty seconds)…')}</p>}
      {data && (
        <>
          <div className="servers">
            {main.map((plan) => (
              <ServerCard key={plan.name} plan={plan} compact={false} onOpen={() => onOpen(plan)} />
            ))}
          </div>
          {prod.length > 0 && (
            <>
              <h3 className="servers__title">
                Production · {tr(`${prod.length} serveurs`, `${prod.length} servers`)}{' '}
                <span className="muted small">{tr('(un par brand, slot de pré-prod inclus)', '(one per brand, Pre-prod slot included)')}</span>
              </h3>
              <div className="servers servers--compact">
                {prod.map((plan) => (
                  <ServerCard key={plan.name} plan={plan} compact onOpen={() => onOpen(plan)} />
                ))}
              </div>
            </>
          )}
          {data.errors.map((e) => (
            <p key={e} className="warn-inline small">
              {e}
            </p>
          ))}
          <p className="muted small legend">
            {tr(
              `Un serveur = un plan App Service : ses apps se partagent CPU et RAM. Orange à ${WARN} %, rouge à ${ALERT} %. Clic sur un serveur : historique et consommation par app.`,
              `One server = one App Service plan: its apps share CPU and RAM. Orange at ${WARN}%, red at ${ALERT}%. Click a server for history and per-app usage.`,
            )}
          </p>
        </>
      )}
    </section>
  );
}

/* ------------------------------- Detail -------------------------------- */

function LineChart({ title, metric, range }: { title: string; metric: ServerMetric | null; range: string }) {
  const W = 400;
  const H = 150;
  const X0 = 34;
  const y = (v: number) => H - (v / 100) * (H - 10);
  const instances = metric?.instances ?? [];
  const n = Math.max(1, (metric?.series.length ?? 1) - 1);
  const path = (series: MetricPoint[]) => {
    let d = '';
    let pen = false;
    series.forEach((p, i) => {
      if (p.v === null) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${(X0 + (i / n) * (W - X0)).toFixed(1)},${y(p.v).toFixed(1)} `;
      pen = true;
    });
    return d;
  };
  const times = metric?.series ?? [];
  const label = (i: number) =>
    times[i] ? new Date(times[i].t).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : '';
  return (
    <div className="chart">
      <div className="chart__head">
        <strong>{title}</strong>
        <span style={{ color: tone(metric?.now ?? null) }}>{pct(metric?.now ?? null)} {tr('maintenant', 'now')}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H + 20}`} width="100%" role="img" aria-label={tr(`${title} sur ${range}`, `${title} over ${range}`)}>
        {[100, 50, 0].map((v) => (
          <g key={v}>
            <line x1={X0} y1={y(v)} x2={W} y2={y(v)} stroke="var(--border)" />
            <text x="0" y={y(v) + 4} fontSize="10" fill="var(--text-muted)">
              {v}
              {tr(' %', '%')}
            </text>
          </g>
        ))}
        <line x1={X0} y1={y(WARN)} x2={W} y2={y(WARN)} stroke="var(--warn)" strokeDasharray="4 4" />
        <line x1={X0} y1={y(ALERT)} x2={W} y2={y(ALERT)} stroke="var(--ko)" strokeDasharray="4 4" />
        {instances.length !== 1 && metric && (
          // Moyenne de toutes les instances, y compris celles remplacees depuis (24 h).
          <path d={path(metric.series)} fill="none" stroke="var(--text-muted)" strokeWidth="1.2" strokeDasharray="2 3" />
        )}
        {instances.map((inst, k) => (
          <path key={inst.name} d={path(inst.series)} fill="none" stroke={INSTANCE_COLORS[k % INSTANCE_COLORS.length]} strokeWidth="1.8" strokeLinejoin="round" />
        ))}
        <text x={X0} y={H + 16} fontSize="10" fill="var(--text-muted)">
          {label(0)}
        </text>
        <text x={(X0 + W) / 2} y={H + 16} fontSize="10" fill="var(--text-muted)" textAnchor="middle">
          {label(Math.floor(times.length / 2))}
        </text>
        <text x={W} y={H + 16} fontSize="10" fill="var(--text-muted)" textAnchor="end">
          {label(times.length - 1)}
        </text>
      </svg>
      <div className="chart__legend">
        {instances.map((inst, k) => (
          <span key={inst.name} title={inst.name}>
            <span className="chart__swatch" style={{ background: INSTANCE_COLORS[k % INSTANCE_COLORS.length] }} />
            {inst.label} · {pct(inst.now)}
          </span>
        ))}
        {instances.length !== 1 && (
          <span>
            <span className="chart__swatch chart__swatch--avg" />
            {tr('moyenne', 'average')}
          </span>
        )}
        <span className="chart__thresholds">{tr(`seuils ${WARN} / ${ALERT} %`, `thresholds ${WARN} / ${ALERT}%`)}</span>
      </div>
    </div>
  );
}

export function ServerDialog({
  plan,
  brandName,
  envLabel,
  onClose,
  onLogs,
}: {
  plan: ServerPlan;
  brandName: (key: string) => string;
  envLabel: (key: string) => string;
  onClose: () => void;
  onLogs: (env: string, brandKey: string) => void;
}) {
  const [range, setRange] = useState<'1h' | '6h' | '24h'>('1h');
  const [detail, setDetail] = useState<ServerDetail | null>(null);
  const [error, setError] = useState<{ message: string; steps: string[] } | null>(null);

  const load = useCallback(async () => {
    try {
      setDetail(await healthApi.server(plan.name, range));
      setError(null);
    } catch (err) {
      setError(toError(err));
    }
  }, [plan.name, range]);

  useEffect(() => {
    setDetail(null);
    load();
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, [load]);

  const p = detail?.plan ?? plan;
  const lvl = level(p);
  const maxMem = Math.max(1, ...(detail?.apps.map((a) => a.memBytes ?? 0) ?? [1]));
  const where = p.envKeys.filter((e) => e !== 'sta-origin').map(envLabel).join(', ');
  const brands = p.brandKeys.length === 1 ? brandName(p.brandKeys[0]) : `${p.brandKeys.length} brands`;

  return (
    <Modal
      title={tr(`Serveur ${p.label}`, `Server ${p.label}`)}
      onClose={onClose}
      wide
      footer={
        <button type="button" className="btn btn--primary" onClick={onClose}>
          {tr('Fermer', 'Close')}
        </button>
      }
    >
      <div className="group-toolbar">
        <p className="muted small" style={{ margin: 0, flex: 1 }}>
          <span className="mono">{p.name}</span> · {p.resourceGroup} · {p.sku} · {p.capacity} {p.capacity > 1 ? 'instances' : 'instance'}
          {p.cores ? tr(` · ${p.cores} vCPU / ${dec(String(p.memGb))} Go par instance`, ` · ${p.cores} vCPU / ${p.memGb} GB per instance`) : ''} · {where} · {brands}{' '}
          {lvl >= ALERT && <span className="tag tag--ko">{tr('en alerte', 'on alert')}</span>}
        </p>
        <div className="segmented segmented--sm">
          {(['1h', '6h', '24h'] as const).map((r) => (
            <button key={r} type="button" className={`segmented__item ${range === r ? 'is-on' : ''}`} onClick={() => setRange(r)}>
              {r.replace('h', ' h')}
            </button>
          ))}
        </div>
      </div>
      <ErrorBox error={error} />
      {!detail && !error && <p className="empty">{tr('Lecture des métriques…', 'Loading metrics…')}</p>}
      {detail && (
        <>
          <div className="charts">
            <LineChart title="CPU" metric={detail.plan.cpu} range={range} />
            <LineChart title="RAM" metric={detail.plan.ram} range={range} />
          </div>
          <h3 className="small" style={{ margin: 0 }}>
            {tr('Apps sur ce serveur', 'Apps on this server')} <span className="muted">{tr('· triées par mémoire · 5 dernières minutes', '· sorted by memory · last 5 minutes')}</span>
          </h3>
          <div className="table-wrap">
            <table className="table table--dense">
              <thead>
                <tr>
                  <th>App</th>
                  <th>Web App</th>
                  <th style={{ width: '28%' }}>{tr('Mémoire', 'Memory')}</th>
                  <th className="num">CPU</th>
                  <th className="num">{tr('Req./min', 'Req/min')}</th>
                  <th className="num">5xx</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {detail.apps.map((a) => (
                  <tr key={a.app}>
                    <td className="small">{a.label ?? <span className="muted">{tr('hors config', 'not in config')}</span>}</td>
                    <td className="mono small muted">{a.app}</td>
                    <td>
                      <span className="membar">
                        <span className="membar__track">
                          <span className="membar__fill" style={{ width: `${((a.memBytes ?? 0) / maxMem) * 100}%` }} />
                        </span>
                        <span className="membar__value">{formatBytes(a.memBytes)}</span>
                      </span>
                    </td>
                    <td className="num small" title={a.cpuSeconds !== null ? tr(`${a.cpuSeconds.toFixed(1)} s CPU sur 5 min`, `${a.cpuSeconds.toFixed(1)} s CPU over 5 min`) : undefined}>
                      {a.cpuPct !== null ? `${dec(a.cpuPct.toFixed(1))}${tr(' %', '%')}` : a.error ? '—' : '?'}
                    </td>
                    <td className="num small">{a.requestsPerMin !== null ? Math.round(a.requestsPerMin) : '—'}</td>
                    <td className={`num small ${a.http5xx ? 'ko' : 'muted'}`}>{a.http5xx ?? '—'}</td>
                    <td className="num">
                      {a.env && a.brandKey && (
                        <button type="button" className="linkish linkish--inline" onClick={() => onLogs(a.env!, a.brandKey!)}>
                          Logs
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">
            {tr(
              "CPU d'une app = sa part du CPU total du serveur (temps CPU sur 5 min). Source : Azure Monitor.",
              "An app's CPU = its share of the server's total CPU (CPU time over 5 min). Source: Azure Monitor.",
            )}
          </p>
        </>
      )}
    </Modal>
  );
}
