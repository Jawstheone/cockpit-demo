/** Calculs sans reseau : compteurs de tests, durees, echecs recurrents, etapes en erreur. */
import type { AzBuild, AzTestResult, AzTestRun, AzTimelineRecord, FailingTest, JobTests, StepView, TestCounts, TestsSummary } from './types.ts';

/**
 * Compteurs d'un run de tests, comme l'onglet Tests d'Azure : reussis, en echec, autres.
 * Azure range les echecs dans `unanalyzedTests` tant qu'ils ne sont pas analyses ; on prefere
 * `runStatistics` (outcome Failed) quand il est present.
 */
export function countsOf(run: AzTestRun): TestCounts {
  const stat = run.runStatistics?.filter((s) => s.outcome === 'Failed').reduce((sum, s) => sum + s.count, 0);
  const failed = run.runStatistics?.length ? (stat ?? 0) : run.unanalyzedTests;
  const total = run.totalTests;
  const passed = run.passedTests;
  return { total, passed, failed, others: Math.max(0, total - passed - failed) };
}

export function sumCounts(list: TestCounts[]): TestCounts {
  return list.reduce((acc, c) => ({ total: acc.total + c.total, passed: acc.passed + c.passed, failed: acc.failed + c.failed, others: acc.others + c.others }), {
    total: 0,
    passed: 0,
    failed: 0,
    others: 0,
  });
}

/** Du premier demarrage a la derniere fin : les jobs tournent en parallele. */
export function spanMs(runs: AzTestRun[]): number | null {
  const starts = runs.map((r) => Date.parse(r.startedDate ?? '')).filter(Number.isFinite);
  const ends = runs.map((r) => Date.parse(r.completedDate ?? '')).filter(Number.isFinite);
  if (!starts.length || !ends.length) return null;
  const span = Math.max(...ends) - Math.min(...starts);
  return span >= 0 ? span : null;
}

/** "TNR Playwright - recette WBE2" -> "WBE2" (l'environnement est deja le titre de la carte) ;
 *  "TNR Playwright - production" -> "production". */
export function jobLabel(runName: string): string {
  const tail = runName.split(' - ').pop()?.trim() || runName;
  const words = tail.split(/\s+/);
  return words.length > 1 ? words.slice(1).join(' ') : tail;
}

export function summarizeTests(runs: AzTestRun[], previous: AzTestRun[] | null): TestsSummary | null {
  if (!runs.length) return null;
  const jobs: JobTests[] = runs
    .map((r) => ({ name: jobLabel(r.name), webUrl: r.webAccessUrl ?? null, ...countsOf(r) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const counts = sumCounts(jobs);
  return {
    ...counts,
    passRate: counts.total ? counts.passed / counts.total : null,
    durationMs: spanMs(runs),
    previousDurationMs: previous?.length ? spanMs(previous) : null,
    jobs,
  };
}

/** Lien Azure vers un resultat de test, a partir du lien du run ("..._a=runCharts"). */
export function testResultUrl(runWebUrl: string | undefined, resultId: number): string | null {
  if (!runWebUrl) return null;
  const url = new URL(runWebUrl);
  url.searchParams.set('_a', 'resultSummary');
  url.searchParams.set('resultId', String(resultId));
  return url.toString();
}

export const buildWebUrl = (build: AzBuild): string | null => build._links?.web?.href ?? null;

/** Onglet "Tests" du run dans Azure. */
export const testsTabUrl = (web: string | null): string | null => (web ? `${web}&view=ms.vss-test-web.build-test-results-tab` : null);

export interface FailedResult {
  result: AzTestResult;
  job: string;
  buildNumber: string | null;
  at: string;
}

/** Tests distincts en echec : nombre d'echecs, dernier echec, jobs touches. */
export function failingTests(failed: FailedResult[]): FailingTest[] {
  const byName = new Map<string, FailingTest>();
  for (const f of failed) {
    const name = f.result.automatedTestName || f.result.testCaseTitle;
    const entry = byName.get(name) ?? { name, title: f.result.testCaseTitle || name, failures: 0, lastFailedAt: f.at, lastBuildNumber: f.buildNumber, jobs: [] };
    entry.failures += 1;
    if (f.at > entry.lastFailedAt) {
      entry.lastFailedAt = f.at;
      entry.lastBuildNumber = f.buildNumber;
    }
    if (!entry.jobs.includes(f.job)) entry.jobs.push(f.job);
    byName.set(name, entry);
  }
  return [...byName.values()].sort((a, b) => b.failures - a.failures || b.lastFailedAt.localeCompare(a.lastFailedAt) || a.title.localeCompare(b.title));
}

/** "2026-12-01T02:15:44.4606064Z ##[error]Test Run Failed." -> "##[error]Test Run Failed." */
export const stripTimestamp = (line: string): string => line.replace(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/, '');

export function splitLog(text: string): string[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n').map(stripTimestamp);
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * Etapes a montrer : taches en echec ou portant une erreur, et taches "a surveiller"
 * (ex. Verdict, qui explique pourquoi le run est rouge) des qu'elles ont un message.
 * Les avertissements de compilation (NU1603...) des autres taches sont laisses de cote.
 */
export function pickSteps(records: AzTimelineRecord[], highlight: RegExp, webUrl: string | null): Omit<StepView, 'lineCount' | 'tail'>[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  const jobOf = (record: AzTimelineRecord): string => {
    let current: AzTimelineRecord | undefined = record;
    while (current && current.type !== 'Job') current = current.parentId ? byId.get(current.parentId) : undefined;
    return current?.name ?? '';
  };
  return records
    .filter((r) => r.type === 'Task')
    .filter((r) => {
      const errors = (r.issues ?? []).some((i) => i.type === 'error');
      return r.result === 'failed' || errors || (highlight.test(r.name) && (r.issues ?? []).length > 0);
    })
    .map((r) => {
      const job = jobOf(r);
      const jobRecord = records.find((x) => x.type === 'Job' && x.name === job);
      return {
        id: r.id,
        job,
        name: r.name,
        result: r.result ?? '',
        issues: (r.issues ?? []).filter((i) => i.type === 'error' || i.type === 'warning').map((i) => ({ type: i.type as 'error' | 'warning', message: i.message })),
        logId: r.log?.id ?? null,
        webUrl: webUrl && jobRecord ? `${webUrl}&view=logs&j=${jobRecord.id}&t=${r.id}` : webUrl,
      };
    })
    .sort((a, b) => a.job.localeCompare(b.job, 'fr') || orderOf(records, a.id) - orderOf(records, b.id));
}

const orderOf = (records: AzTimelineRecord[], id: string) => records.find((r) => r.id === id)?.order ?? 0;

/**
 * Job et tentative d'un artefact de captures : "Defect_Screenshots-TNR_WBE2-1" -> WBE2, tentative 1
 * (le pipeline publie un artefact par job, suffixe du numero de tentative du job).
 */
export function screenshotArtifactJob(name: string): { job: string | null; attempt: number } {
  const m = name.match(/_([^_-]+)-(\d+)$/);
  return m ? { job: m[1] as string, attempt: Number(m[2]) } : { job: null, attempt: 0 };
}

/** Execute `fn` sur chaque element, `limit` a la fois au plus. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
