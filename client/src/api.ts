import type { Catalog, HealthResult, Run, ServerStatus } from './types';
import { tr } from './i18n';
import type {
  ApplyResult,
  GroupDetail,
  Intent,
  KeyGrid,
  Matrix,
  Overview,
  Plan,
  ReleaseOptions,
  ReleaseResults,
  SplitPlan,
} from './config/types';
import type { AppLogs, CheckResult, HealthTargets, RestartJob, ServerDetail, ServersData } from './health/types';
import type { LogView, RelaunchResult, RunFailures, RunScreenshots, TestPrompt, TnrOverview } from './tnr/types';
import type { CollectResult, EventView, IssuePage, IssueView, MaskRow, OrgScope, RemediationPrompt, SnykQuery, SnykStatus, Summary, Trend } from './snyk/types';

/** Erreur serveur, avec les etapes deja faites quand une ecriture s'arrete en route. */
export class ApiError extends Error {
  steps: string[];
  constructor(message: string, steps: string[] = []) {
    super(message);
    this.steps = steps;
  }
}

async function json<T>(input: RequestInfo, init?: RequestInit): Promise<T> {
  const res = await fetch(input, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await res.text();
  let parsed;
  try {
    parsed = body ? JSON.parse(body) : null;
  } catch {
    // Express repond en HTML pour une route qu'il ne connait pas : typiquement
    // un serveur lance avant une mise a jour du code.
    throw new ApiError(
      res.status === 404
        ? tr(
            `Le serveur ne connaît pas ${typeof input === 'string' ? input.split('?')[0] : 'cette route'} : redémarre-le (npm run dev:mock ou npm run dev).`,
            `The server does not know ${typeof input === 'string' ? input.split('?')[0] : 'this route'}: restart it (npm run dev:mock or npm run dev).`,
          )
        : tr(`Réponse illisible du serveur (HTTP ${res.status}).`, `Unreadable server response (HTTP ${res.status}).`),
    );
  }
  if (!res.ok) throw new ApiError(parsed?.error ?? `HTTP ${res.status}`, parsed?.steps ?? []);
  return parsed as T;
}

export const api = {
  status: () => json<ServerStatus>('/api/status'),
  /** Demo : repart d'un etat neuf (nouvelle session). */
  demoReset: () => json<{ ok: boolean }>('/api/demo/reset', { method: 'POST', body: '{}' }),

  catalog: (refresh = false) => json<Catalog>(`/api/catalog${refresh ? '?refresh=1' : ''}`),

  deploy: (version: string, brandKeys?: string[]) =>
    json<Run>('/api/deploy', { method: 'POST', body: JSON.stringify({ version, brandKeys }) }),

  abort: () => json<Run>('/api/deploy/abort', { method: 'POST' }),

  openPrivate: (urls: string[], mode?: 'incognito' | 'temp-profile' | 'normal') =>
    json<{ ok: boolean; browser?: string; mode?: string; reason?: string }>('/api/open-private', {
      method: 'POST',
      body: JSON.stringify({ urls, mode }),
    }),

  pingAll: (target: 'preprod' | 'prod' = 'preprod') =>
    json<{ checkedAt: string; target: string; results: HealthResult[] }>('/api/ping-all', {
      method: 'POST',
      body: JSON.stringify({ target }),
    }),

  ping: (url: string) =>
    json<{ ok: boolean; status: number | null; error: string | null }>('/api/ping', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
};

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export const configApi = {
  overview: (refresh = false) => json<Overview>(`/api/config/overview${refresh ? '?refresh=1' : ''}`),
  matrix: (key: string, refresh = false) =>
    json<Matrix>(`/api/config/key?name=${encodeURIComponent(key)}${refresh ? '&refresh=1' : ''}`),
  grid: (key: string, refresh = false) =>
    json<KeyGrid>(`/api/config/grid?name=${encodeURIComponent(key)}${refresh ? '&refresh=1' : ''}`),
  group: (id: number, refresh = false) => json<GroupDetail>(`/api/config/group?id=${id}${refresh ? '&refresh=1' : ''}`),
  plan: (intent: Intent) => json<Plan>('/api/config/plan', post({ intent })),
  apply: (plan: Plan) => json<ApplyResult>('/api/config/apply', post({ plan })),
  splitPlan: (env: string) => json<SplitPlan>(`/api/config/split?env=${encodeURIComponent(env)}`),
  split: (env: string, createOnly: boolean) =>
    json<{ ok: boolean; steps: string[] }>('/api/config/split', post({ env, createOnly })),
  releaseOptions: (env: string) =>
    json<ReleaseOptions>(`/api/config/release-options?env=${encodeURIComponent(env)}`),
  createReleases: (body: { env: string; version: string; brandKeys: string[]; deploy: boolean }) =>
    json<ReleaseResults>('/api/config/releases', post(body)),
};

export const healthApi = {
  targets: () => json<HealthTargets>('/api/health/targets'),
  check: (envs?: string[]) => json<{ checkedAt: string; results: CheckResult[] }>('/api/health/check', post({ envs })),
  logs: (env: string, brandKey: string) =>
    json<AppLogs>(`/api/health/logs?env=${encodeURIComponent(env)}&brand=${encodeURIComponent(brandKey)}`),
  restart: (targets: { env: string; brandKey: string }[], onlyKo: boolean) =>
    json<RestartJob>('/api/health/restart', post({ targets, onlyKo })),
  job: () => json<RestartJob | { state: 'idle' }>('/api/health/job'),
  servers: (refresh = false) => json<ServersData>(`/api/health/servers${refresh ? '?refresh=1' : ''}`),
  server: (name: string, range: string) =>
    json<ServerDetail>(`/api/health/server?name=${encodeURIComponent(name)}&range=${encodeURIComponent(range)}`),
};

/** Query string des filtres Snyk : listes jointes par des virgules, valeurs vides omises. */
function snykQs(query: SnykQuery = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === '' || (Array.isArray(value) && !value.length)) continue;
    params.set(key, Array.isArray(value) ? value.join(',') : String(value));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export const snykApi = {
  status: () => json<SnykStatus>('/api/snyk/status'),
  refresh: () => json<CollectResult>('/api/snyk/refresh', post({})),
  scope: (q?: SnykQuery) => json<OrgScope[]>(`/api/snyk/scope${snykQs(q)}`),
  prompt: (repo: string) => json<RemediationPrompt>(`/api/snyk/prompt?repo=${encodeURIComponent(repo)}`),
  summary: (q?: SnykQuery) => json<Summary>(`/api/snyk/summary${snykQs(q)}`),
  issues: (q?: SnykQuery) => json<IssuePage>(`/api/snyk/issues${snykQs(q)}`),
  top: (q?: SnykQuery) => json<IssueView[]>(`/api/snyk/top${snykQs(q)}`),
  trend: (q?: SnykQuery) => json<Trend>(`/api/snyk/trend${snykQs(q)}`),
  events: (q?: SnykQuery) => json<EventView[]>(`/api/snyk/events${snykQs(q)}`),
  mask: (issueId: string, body: { kind: 'accepted' | 'awaiting_fix'; reason: string; author: string; expiresAt: string | null }) =>
    json<MaskRow>(`/api/snyk/issues/${encodeURIComponent(issueId)}/mask`, { method: 'PUT', body: JSON.stringify(body) }),
  unmask: (issueId: string, author: string) =>
    json<{ removed: boolean }>(`/api/snyk/issues/${encodeURIComponent(issueId)}/mask`, { method: 'DELETE', body: JSON.stringify({ author }) }),
  testTeams: () => json<{ ok: true }>('/api/snyk/alerts/test', post({})),
  maskHistory: (issueId: string) => json<MaskRow[]>(`/api/snyk/masks?issue=${encodeURIComponent(issueId)}`),
};

export const tnrApi = {
  overview: (refresh = false) => json<TnrOverview>(`/api/tnr/overview${refresh ? '?refresh=1' : ''}`),
  failures: (buildId: number) => json<RunFailures>(`/api/tnr/runs/${buildId}/failures`),
  log: (buildId: number, logId: number) => json<LogView>(`/api/tnr/runs/${buildId}/logs/${logId}`),
  /** Seule ecriture de l'onglet : nouveau run du pipeline (le serveur exige la confirmation dans le corps). */
  relaunch: (label: string) => json<RelaunchResult>(`/api/tnr/pipelines/${encodeURIComponent(label)}/run`, { method: 'POST', body: JSON.stringify({ confirm: label }) }),
  /** Prompt Claude Code pour un test en echec, genere a la demande. */
  testPrompt: (buildId: number, test: { job: string; name: string }) =>
    json<TestPrompt>(`/api/tnr/runs/${buildId}/prompt?${new URLSearchParams({ job: test.job, test: test.name })}`),
  screenshots: (buildId: number) => json<RunScreenshots>(`/api/tnr/runs/${buildId}/screenshots`),
  /** Adresse d'une capture, pour un <img> (meme origine, servie par le serveur). La taille sert de cle
   *  de cache : l'image est gardee un jour par le navigateur, une capture differente change d'adresse. */
  screenshotUrl: (buildId: number, shot: { artifact: string; file: string; bytes?: number }) =>
    `/api/tnr/runs/${buildId}/screenshot?${new URLSearchParams({ artifact: shot.artifact, file: shot.file, ...(shot.bytes ? { v: String(shot.bytes) } : {}) })}`,
};

/** Flux SSE du run en cours. Renvoie la fonction de fermeture. */
export function subscribeRun(onRun: (run: Run | { state: 'idle' }) => void): () => void {
  const source = new EventSource('/api/run/stream');
  source.onmessage = (event) => {
    try {
      onRun(JSON.parse(event.data));
    } catch {
      /* ignore */
    }
  };
  return () => source.close();
}
