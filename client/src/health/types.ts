export interface HealthEnv {
  key: string;
  label: string;
  note: string | null;
  resourceGroup: string;
  allowRestart: boolean;
  apps: { brandKey: string; url: string | null; app: string | null; slot: string | null }[];
}

export interface HealthTargets {
  mock: boolean;
  azure: { ok: boolean; subscription: string | null; error: string | null };
  environments: HealthEnv[];
  brands: { key: string; name: string; color: string | null }[];
}

export interface CheckResult {
  env: string;
  brandKey: string;
  ok: boolean;
  status: number | null;
  durationMs: number | null;
  error: string | null;
  /** URL finale quand le site a quitte son domaine (redirection). */
  redirectedTo: string | null;
  /** Atterrit sur le site groupe (migratedHostPattern) : site migre. */
  migrated: boolean;
  checkedAt: string;
}

export interface LogFile {
  name: string;
  kind: 'app' | 'platform' | 'scm';
  lastUpdated: string;
  size: number;
  lines: string[];
  error: string | null;
}

export interface AppLogs {
  app: string;
  slot: string | null;
  resourceGroup: string;
  state: string | null;
  files: LogFile[];
  activity: { at: string; operation: string; status: string; caller: string | null }[];
  errors: string[];
}

export type RestartPhase = 'precheck' | 'pending' | 'skipped' | 'restarting' | 'waiting' | 'up' | 'timeout' | 'error';

export interface RestartJob {
  id: string;
  state: 'running' | 'finished';
  onlyKo: boolean;
  startedAt: string;
  endedAt: string | null;
  items: {
    env: string;
    brandKey: string;
    app: string;
    url: string | null;
    phase: RestartPhase;
    lastStatus: number | null;
    attempts: number;
    message: string | null;
  }[];
}

export interface MetricPoint {
  t: string;
  v: number | null;
}

export interface ServerMetric {
  now: number | null;
  peak: number;
  series: MetricPoint[];
  instances: { name: string; label: string; now: number | null; series: MetricPoint[] }[];
}

/** Un serveur = un plan App Service. */
export interface ServerPlan {
  name: string;
  resourceGroup: string;
  group: 'main' | 'prod';
  label: string;
  sku: string | null;
  capacity: number;
  cores: number | null;
  memGb: number | null;
  envKeys: string[];
  brandKeys: string[];
  cpu: ServerMetric | null;
  ram: ServerMetric | null;
  error: string | null;
}

export interface ServersData {
  loadedAt: string;
  plans: ServerPlan[];
  apps: { env: string; brandKey: string; plan: string | null; memBytes: number | null; memShare: number | null }[];
  errors: string[];
}

export interface ServerDetail {
  range: '1h' | '6h' | '24h';
  plan: ServerPlan;
  apps: {
    app: string;
    label: string | null;
    env: string | null;
    brandKey: string | null;
    memBytes: number | null;
    cpuPct: number | null;
    cpuSeconds: number | null;
    requestsPerMin: number | null;
    http5xx: number | null;
    error: string | null;
  }[];
}
