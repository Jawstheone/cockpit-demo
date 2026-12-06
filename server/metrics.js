/**
 * Metriques CPU / RAM des serveurs (plans App Service) et des apps, via Azure
 * Monitor. Granularite 1 min, ~1 a 2 min de decalage : du quasi temps reel.
 *
 * Un "serveur" = un plan App Service : ses apps se partagent CPU et RAM. Les
 * plans sont decouverts a partir des apps de la config (pas de nom en dur).
 */
import { config } from './config.js';
import { getMetrics, getPlan, getSite, listPlanSites } from './arm.js';
import { MonitorError, target } from './monitor.js';

const H = config.health;
const TOPOLOGY_TTL_MS = 10 * 60_000;
const SERVERS_TTL_MS = 30_000;

/** Coeurs et memoire par SKU (doc Azure App Service). Inconnu : pas de Go ni de % CPU par app. */
const SKU = {
  B1: [1, 1.75], B2: [2, 3.5], B3: [4, 7],
  S1: [1, 1.75], S2: [2, 3.5], S3: [4, 7],
  P1v2: [1, 3.5], P2v2: [2, 7], P3v2: [4, 14],
  P0v3: [1, 4], P1v3: [2, 8], P2v3: [4, 16], P3v3: [8, 32],
  P1mv3: [2, 16], P2mv3: [4, 32], P3mv3: [8, 64], P4mv3: [16, 128], P5mv3: [32, 256],
};

const RANGES = {
  '1h': { ms: 3600_000, interval: 'PT1M' },
  '6h': { ms: 6 * 3600_000, interval: 'PT5M' },
  '24h': { ms: 24 * 3600_000, interval: 'PT15M' },
};

let topology = { at: 0, data: null, promise: null };
let servers = { at: 0, data: null, promise: null };

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

function timespan(ms) {
  const end = new Date();
  return `${new Date(end.getTime() - ms).toISOString()}/${end.toISOString()}`;
}

/* ------------------------------------------------------------------ */
/* Topologie : quelles apps sur quel plan                              */
/* ------------------------------------------------------------------ */

async function discover() {
  const targets = H.environments.flatMap((env) => config.brands.map((b) => target(env.key, b.key))).filter((t) => t.app);
  const unique = new Map();
  for (const t of targets) {
    const key = `${t.resourceGroup}/${t.app}/${t.slot ?? ''}`;
    if (!unique.has(key)) unique.set(key, { key, t, users: [] });
    unique.get(key).users.push({ env: t.env.key, brandKey: t.brand.key });
  }
  const sites = await pool([...unique.values()], 8, async (u) => {
    try {
      const site = await getSite(u.t.resourceGroup, u.t.app, u.t.slot);
      return { ...u, siteId: site.id, planId: site.serverFarmId, error: null };
    } catch (error) {
      return { ...u, siteId: null, planId: null, error: error.message };
    }
  });

  const byPlan = new Map();
  for (const s of sites) {
    if (!s.planId) continue;
    if (!byPlan.has(s.planId)) byPlan.set(s.planId, []);
    byPlan.get(s.planId).push(s);
  }
  const plans = await pool([...byPlan.entries()], 6, async ([planId, members]) => {
    const plan = await getPlan(planId);
    const envKeys = [...new Set(members.flatMap((m) => m.users.map((u) => u.env)))];
    const brandKeys = [...new Set(members.flatMap((m) => m.users.map((u) => u.brandKey)))];
    const isProd = envKeys.every((e) => e === 'prod' || e === 'preprod');
    const envLabels = H.environments.filter((e) => envKeys.includes(e.key) && e.key !== 'sta-origin').map((e) => e.label);
    const brandNames = brandKeys.map((k) => config.brands.find((b) => b.key === k)?.name ?? k);
    const [cores, memGb] = SKU[plan.sku] ?? [null, null];
    return {
      ...plan,
      group: isProd ? 'prod' : 'main',
      label: isProd && brandNames.length === 1 ? brandNames[0] : envLabels.join(' · '),
      envKeys,
      brandKeys,
      cores,
      memGb,
      members: members.map((m) => ({ siteId: m.siteId, users: m.users })),
    };
  });
  return { plans, errors: sites.filter((s) => s.error).map((s) => `${s.t.app} : ${s.error}`) };
}

async function getTopology() {
  if (topology.data && Date.now() - topology.at < TOPOLOGY_TTL_MS) return topology.data;
  if (topology.promise) return topology.promise;
  topology.promise = discover().then(
    (data) => {
      topology = { at: Date.now(), data, promise: null };
      return data;
    },
    (error) => {
      topology.promise = null;
      throw error;
    },
  );
  return topology.promise;
}

/* ------------------------------------------------------------------ */
/* Lecture des series                                                  */
/* ------------------------------------------------------------------ */

const lastValue = (points, field = 'average') => {
  for (let i = points.length - 1; i >= 0; i--) if (points[i][field] != null) return points[i][field];
  return null;
};

/** CpuPercentage / MemoryPercentage par instance -> series par instance + moyenne. */
async function planSeries(planId, range) {
  const r = RANGES[range] ?? RANGES['1h'];
  const raw = await getMetrics(planId, {
    names: ['CpuPercentage', 'MemoryPercentage'],
    timespan: timespan(r.ms),
    interval: r.interval,
    aggregation: 'Average',
    filter: "Instance eq '*'",
  });
  const out = {};
  for (const metric of raw) {
    const key = metric.name.value === 'CpuPercentage' ? 'cpu' : 'ram';
    const instances = (metric.timeseries ?? [])
      .map((ts) => ({
        name: ts.metadatavalues?.find((m) => m.name?.value === 'Instance')?.value ?? 'instance',
        points: (ts.data ?? []).map((d) => ({ t: d.timeStamp, v: d.average ?? null })),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const times = instances[0]?.points.map((p) => p.t) ?? [];
    const avg = times.map((t, i) => {
      const vals = instances.map((inst) => inst.points[i]?.v).filter((v) => v != null);
      return { t, v: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null };
    });
    out[key] = {
      now: lastValue(avg.map((p) => ({ average: p.v }))),
      peak: avg.reduce((m, p) => (p.v != null && p.v > m ? p.v : m), 0),
      series: avg,
      // Azure garde aussi les instances recyclees ou retirees : seules celles qui
      // ont des points recents sont encore en service.
      instances: instances
        .filter((inst) => inst.points.slice(-5).some((p) => p.v != null))
        .map((inst) => ({
          name: inst.name,
          now: lastValue(inst.points.map((p) => ({ average: p.v }))),
          series: inst.points,
        })),
    };
  }
  return out;
}

/** Memoire (et activite) d'une app sur les dernieres minutes. */
async function appUsage(siteId, minutes = 5, full = false) {
  const raw = await getMetrics(siteId, {
    names: full ? ['MemoryWorkingSet', 'CpuTime', 'Requests', 'Http5xx'] : ['MemoryWorkingSet'],
    timespan: timespan(minutes * 60_000 + 120_000),
    interval: 'PT1M',
    aggregation: full ? 'Average,Total' : 'Average',
  });
  const get = (name) => raw.find((m) => m.name.value === name)?.timeseries?.[0]?.data ?? [];
  const sum = (points) => points.reduce((s, p) => s + (p.total ?? 0), 0);
  const mem = lastValue(get('MemoryWorkingSet'));
  if (!full) return { memBytes: mem };
  const cpuPoints = get('CpuTime').slice(-minutes);
  return {
    memBytes: mem,
    cpuSeconds: sum(cpuPoints),
    cpuMinutes: cpuPoints.length || minutes,
    requests: sum(get('Requests').slice(-minutes)),
    http5xx: sum(get('Http5xx').slice(-minutes)),
    minutes,
  };
}

function instanceLabels(instances) {
  return instances.map((inst, i) => ({ ...inst, label: `inst. ${i + 1}` }));
}

function publicPlan(plan, series) {
  return {
    name: plan.name,
    resourceGroup: plan.resourceGroup,
    group: plan.group,
    label: plan.label,
    sku: plan.sku,
    capacity: plan.capacity,
    cores: plan.cores,
    memGb: plan.memGb,
    envKeys: plan.envKeys,
    brandKeys: plan.brandKeys,
    cpu: series.cpu ? { ...series.cpu, instances: instanceLabels(series.cpu.instances) } : null,
    ram: series.ram ? { ...series.ram, instances: instanceLabels(series.ram.instances) } : null,
    error: series.error ?? null,
  };
}

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

async function buildServers() {
  if (config.mock) return mockServers();
  const topo = await getTopology();
  const plans = await pool(topo.plans, 6, async (plan) => {
    try {
      return publicPlan(plan, await planSeries(plan.id, '1h'));
    } catch (error) {
      return publicPlan(plan, { error: error.message });
    }
  });
  const members = topo.plans.flatMap((plan) => plan.members.map((m) => ({ ...m, plan })));
  const usage = await pool(members, 8, async (m) => {
    try {
      return { m, ...(await appUsage(m.siteId, 5)) };
    } catch {
      return { m, memBytes: null };
    }
  });
  const apps = usage.flatMap(({ m, memBytes }) =>
    m.users.map((u) => ({
      env: u.env,
      brandKey: u.brandKey,
      plan: m.plan.name,
      memBytes,
      memShare: memBytes != null && m.plan.memGb ? memBytes / (m.plan.memGb * 1024 ** 3 * (m.plan.capacity || 1)) : null,
    })),
  );
  return { loadedAt: new Date().toISOString(), plans, apps, errors: topo.errors };
}

export async function getServers({ force = false } = {}) {
  if (!force && servers.data && Date.now() - servers.at < SERVERS_TTL_MS) return servers.data;
  if (servers.promise) return servers.promise;
  servers.promise = buildServers().then(
    (data) => {
      servers = { at: Date.now(), data, promise: null };
      return data;
    },
    (error) => {
      servers.promise = null;
      throw error;
    },
  );
  return servers.promise;
}

export async function getServerDetail(planName, range = '1h') {
  if (!RANGES[range]) throw new MonitorError(`Période inconnue : ${range}`);
  if (config.mock) return mockDetail(planName, range);
  const topo = await getTopology();
  const plan = topo.plans.find((p) => p.name === planName);
  if (!plan) throw new MonitorError(`Serveur inconnu : ${planName}`, 404);
  const [series, sites] = await Promise.all([planSeries(plan.id, range), listPlanSites(plan.id)]);
  // Les slots (pre-prod) ne sont pas listes par le plan : on ajoute ceux de la config.
  const ids = new Map(sites.map((s) => [s.id.toLowerCase(), { id: s.id, name: s.name }]));
  for (const m of plan.members) {
    if (m.siteId && !ids.has(m.siteId.toLowerCase())) {
      ids.set(m.siteId.toLowerCase(), { id: m.siteId, name: m.siteId.split('/sites/')[1].replace('/slots/', '/') });
    }
  }
  const nameOf = (siteId) => {
    const member = plan.members.find((m) => m.siteId?.toLowerCase() === siteId.toLowerCase());
    if (!member) return null;
    return member.users
      .filter((u, i, all) => !(u.env === 'sta-origin' && all.some((x) => x.env === 'sta' && x.brandKey === u.brandKey)))
      .map((u) => `${config.brands.find((b) => b.key === u.brandKey)?.name ?? u.brandKey} · ${H.environments.find((e) => e.key === u.env)?.label ?? u.env}`)
      .join(', ');
  };
  const apps = await pool([...ids.values()], 8, async (s) => {
    const label = nameOf(s.id);
    const link = plan.members.find((m) => m.siteId?.toLowerCase() === s.id.toLowerCase())?.users[0] ?? null;
    try {
      const u = await appUsage(s.id, 5, true);
      return {
        app: s.name,
        label,
        env: link?.env ?? null,
        brandKey: link?.brandKey ?? null,
        memBytes: u.memBytes,
        cpuPct: plan.cores ? (u.cpuSeconds / (u.cpuMinutes * 60 * plan.cores * (plan.capacity || 1))) * 100 : null,
        cpuSeconds: u.cpuSeconds,
        requestsPerMin: u.requests / u.minutes,
        http5xx: u.http5xx,
        error: null,
      };
    } catch (error) {
      return { app: s.name, label, env: link?.env ?? null, brandKey: link?.brandKey ?? null, memBytes: null, cpuPct: null, cpuSeconds: null, requestsPerMin: null, http5xx: null, error: error.message };
    }
  });
  apps.sort((a, b) => (b.memBytes ?? -1) - (a.memBytes ?? -1));
  return { range, plan: publicPlan(plan, series), apps };
}

/* ------------------------------------------------------------------ */
/* Mock                                                                */
/* ------------------------------------------------------------------ */

function mockSeries(base, amp, seed, count, stepMs, instances) {
  const now = Date.now();
  const insts = Array.from({ length: instances }, (_, k) => ({
    name: `mock-instance-${k + 1}`,
    series: Array.from({ length: count }, (_, i) => {
      const t = now - (count - 1 - i) * stepMs;
      const x = t / 600_000 + seed + k;
      return { t: new Date(t).toISOString(), v: Math.max(1, Math.min(99, base + Math.sin(x) * amp + Math.cos(x * 2.3) * amp * 0.4 - k * 3)) };
    }),
  }));
  for (const inst of insts) inst.now = inst.series[inst.series.length - 1].v;
  const series = insts[0].series.map((p, i) => ({ t: p.t, v: insts.reduce((s, inst) => s + inst.series[i].v, 0) / insts.length }));
  return { now: series[series.length - 1].v, peak: Math.max(...series.map((p) => p.v)), series, instances: instanceLabels(insts) };
}

function mockPlans(range = '1h') {
  const r = RANGES[range];
  const count = Math.round(r.ms / { PT1M: 60_000, PT5M: 300_000, PT15M: 900_000 }[r.interval]);
  const step = r.ms / count;
  const main = [
    ['mock-dev-plan', 'Dev', ['dev'], 34, 62],
    ['mock-rec-plan', 'Recette', ['rec'], 18, 54],
    ['mock-sta-plan', 'Staging', ['sta', 'sta-origin'], 71, 88],
  ].map(([name, label, envKeys, cpu, ram], i) => ({
    name, resourceGroup: 'MOCK-RG', group: 'main', label, sku: 'B3', capacity: 1, cores: 4, memGb: 7, envKeys,
    brandKeys: config.brands.map((b) => b.key),
    cpu: mockSeries(cpu, 9, i, count, step, 1),
    ram: mockSeries(ram, 3, i + 5, count, step, 1),
    error: null,
  }));
  const prod = config.brands.map((b, i) => ({
    name: `mock-prd-plan-${b.key}`, resourceGroup: 'MOCK-RG', group: 'prod', label: b.name, sku: 'P0v3', capacity: 2, cores: 1, memGb: 4,
    envKeys: ['preprod', 'prod'], brandKeys: [b.key],
    cpu: mockSeries(20 + i * 6, 8, i * 2, count, step, 2),
    ram: mockSeries(48 + i * 4, 3, i * 3, count, step, 2),
    error: null,
  }));
  return [...main, ...prod];
}

function mockServers() {
  const plans = mockPlans('1h');
  const apps = H.environments.flatMap((env, e) =>
    config.brands.map((b, i) => {
      const memBytes = (250 + ((i * 7 + e * 5) % 11) * 60) * 1024 ** 2;
      const plan = plans.find((p) => p.envKeys.includes(env.key) && p.brandKeys.includes(b.key));
      return { env: env.key, brandKey: b.key, plan: plan?.name ?? null, memBytes, memShare: plan ? memBytes / (plan.memGb * 1024 ** 3 * plan.capacity) : null };
    }),
  );
  return { loadedAt: new Date().toISOString(), plans, apps, errors: [] };
}

function mockDetail(planName, range) {
  const plan = mockPlans(range).find((p) => p.name === planName);
  if (!plan) throw new MonitorError(`Serveur inconnu : ${planName}`, 404);
  const users = plan.envKeys.filter((e) => e !== 'sta-origin').flatMap((env) => plan.brandKeys.map((brandKey) => ({ env, brandKey })));
  const apps = users.map((u, i) => ({
    app: `mock-${u.env}-${u.brandKey}`,
    label: `${config.brands.find((b) => b.key === u.brandKey)?.name} · ${H.environments.find((e) => e.key === u.env)?.label}`,
    env: u.env,
    brandKey: u.brandKey,
    memBytes: (900 - i * 70) * 1024 ** 2,
    cpuPct: Math.max(1, 18 - i * 2),
    cpuSeconds: 30,
    requestsPerMin: 400 - i * 40,
    http5xx: i === 2 ? 3 : 0,
    error: null,
  }));
  return { range, plan, apps };
}
