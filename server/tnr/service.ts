/**
 * Onglet TNR : dernier run de chaque pipeline Playwright, ses tests, et le detail des erreurs.
 * Lecture seule (AzdoReader n'a que des GET), sans base : un cache memoire de quelques minutes
 * suffit pour 3 pipelines.
 */
import { AzdoError, type AzdoReader } from './azdo.ts';
import { buildTestPrompt } from './prompt.ts';
import type { BuildQueue } from './queue.ts';
import { describeSchedules, lastScheduledSlot, type Schedule } from './schedule.ts';
import {
  buildWebUrl,
  countsOf,
  failingTests,
  jobLabel,
  mapLimit,
  pickSteps,
  screenshotArtifactJob,
  splitLog,
  sumCounts,
  summarizeTests,
  testResultUrl,
  testsTabUrl,
  type FailedResult,
} from './summary.ts';
import type {
  AzArtifact,
  AzBuild,
  AzBuildLog,
  AzChange,
  AzDefinition,
  AzList,
  AzTestResult,
  AzTestRun,
  AzTimeline,
  LogView,
  PipelineCard,
  PipelineSetting,
  RelaunchResult,
  RunFailures,
  RunScreenshots,
  RunView,
  Screenshot,
  TestPrompt,
  StepView,
  TnrOverview,
} from './types.ts';
import { listZip, readZipEntry, ZipError } from './zip.ts';

export class TnrNotFoundError extends Error {
  readonly expose = true;
}
export class TnrQueryError extends Error {
  readonly expose = true;
}
/** Relance refusee : un run est deja en file ou en cours. */
export class TnrConflictError extends Error {
  readonly expose = true;
}

export interface TnrSettings {
  pipelines: PipelineSetting[];
  /** Nombre de runs dans l'historique d'une carte. */
  historySize?: number;
  /** Periode des "tests en echec distincts". */
  failingDays?: number;
  /** Duree de vie du cache de la vue d'ensemble. */
  cacheMs?: number;
  /** Taches dont les messages sont toujours montres (ex. "Verdict"). */
  highlightSteps?: string;
  /** Delai apres un creneau planifie avant de le dire manquant. */
  missedGraceMinutes?: number;
  /** Artefacts qui contiennent les captures d'ecran des tests en echec. */
  screenshotArtifacts?: string;
}

export interface TnrServiceOptions {
  /** Null quand Azure DevOps n'est pas configure : les routes renvoient `problem`. */
  reader: AzdoReader | null;
  /** Relance des pipelines ; null = bouton masque et route refusee. */
  queue?: BuildQueue | null;
  settings: TnrSettings;
  problem?: string;
  /** Adresse de Cockpit citee dans les prompts (APP_PUBLIC_URL, sinon le serveur local). */
  cockpitUrl?: string;
  now?: () => number;
}

const DAY = 86_400_000;
const TAIL_LINES = 80;
const MAX_LOG_LINES = 5000;
const MAX_FAILED_TESTS = 100;
/** Captures : taille max d'un artefact telecharge, d'une image, et nombre de runs gardes en memoire. */
const MAX_ARTIFACT_BYTES = 50_000_000;
const MAX_IMAGE_BYTES = 20_000_000;
const SHOT_CACHE_RUNS = 6;
/**
 * Signature binaire attendue pour chaque type servi : un fichier dont les premiers octets ne
 * correspondent pas a son extension (ex. du HTML nomme "x.png") n'est jamais servi.
 * PNG : https://www.w3.org/TR/png-3/#3PNGsignature · JPEG : FF D8 FF · GIF : "GIF87a" / "GIF89a"
 * WebP : "RIFF" <taille> "WEBP" (https://developers.google.com/speed/webp/docs/riff_container).
 */
export function imageMatchesType(data: Buffer, type: string): boolean {
  const starts = (bytes: number[], at = 0) => data.length >= at + bytes.length && bytes.every((b, i) => data[at + i] === b);
  const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
  switch (type) {
    case 'image/png':
      return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/jpeg':
      return starts([0xff, 0xd8, 0xff]);
    case 'image/gif':
      return starts(ascii('GIF87a')) || starts(ascii('GIF89a'));
    case 'image/webp':
      return starts(ascii('RIFF')) && starts(ascii('WEBP'), 8);
    default:
      return false;
  }
}
const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

interface StoredShot extends Screenshot {
  type: string;
  data: Buffer;
}
interface ShotSet {
  shots: StoredShot[];
  problems: string[];
}

interface ResolvedDefinition {
  id: number;
  webUrl: string | null;
  schedules: Schedule[];
}

export class TnrService {
  readonly #reader: AzdoReader | null;
  readonly #queue: BuildQueue | null;
  /** Relances en cours ou toutes recentes, par pipeline (double clic, deux onglets). */
  readonly #launches = new Map<string, number>();
  readonly #problem: string;
  readonly #pipelines: PipelineSetting[];
  readonly #historySize: number;
  readonly #failingDays: number;
  readonly #cacheMs: number;
  readonly #highlight: RegExp;
  readonly #graceMs: number;
  readonly #shotPattern: RegExp;
  readonly #now: () => number;
  readonly #cockpitUrl: string;
  #definitions: { at: number; value: Promise<Map<string, ResolvedDefinition>> } | null = null;
  #overview: { at: number; value: Promise<TnrOverview> } | null = null;
  /** Resultats en echec par run de tests : un run termine ne change plus. */
  readonly #failedByRun = new Map<number, Promise<AzTestResult[]>>();
  /** Captures par run (les plus recents) ; un run en cours expire avec le cache de la vue d'ensemble. */
  readonly #shots = new Map<number, { at: number; final: boolean; value: Promise<ShotSet> }>();
  /** sha -> message du commit (premiere ligne) et auteur. */
  readonly #commitMessages = new Map<string, { message: string; author: string | null }>();

  constructor(options: TnrServiceOptions) {
    this.#reader = options.reader;
    this.#queue = options.reader ? (options.queue ?? null) : null;
    this.#problem = options.problem ?? 'Azure DevOps non configure (AZDO_ORG, AZDO_PROJECT, AZDO_PAT).';
    const s = options.settings;
    this.#pipelines = s.pipelines;
    this.#historySize = s.historySize ?? 10;
    this.#failingDays = s.failingDays ?? 14;
    this.#cacheMs = s.cacheMs ?? 120_000;
    this.#highlight = new RegExp(s.highlightSteps ?? '^Verdict', 'i');
    this.#graceMs = (s.missedGraceMinutes ?? 45) * 60_000;
    this.#shotPattern = new RegExp(s.screenshotArtifacts ?? '^Defect_Screenshots', 'i');
    this.#now = options.now ?? Date.now;
    this.#cockpitUrl = (options.cockpitUrl ?? 'http://localhost:5174').replace(/\/+$/, '');
  }

  get #azure(): AzdoReader {
    if (!this.#reader) throw new AzdoError(this.#problem, '');
    return this.#reader;
  }

  /** Vue d'ensemble, en cache `cacheMs` ; `refresh` force une relecture. */
  overview({ refresh = false } = {}): Promise<TnrOverview> {
    const now = this.#now();
    // Une relecture forcee moins de 15 s apres la precedente reprend son resultat (double clic, onglets).
    const age = this.#overview ? now - this.#overview.at : Infinity;
    if (this.#overview && (age < 15_000 || (!refresh && age < this.#cacheMs))) return this.#overview.value;
    const value = this.#buildOverview();
    this.#overview = { at: now, value };
    // Une erreur ne reste pas en cache.
    value.catch(() => {
      if (this.#overview?.value === value) this.#overview = null;
    });
    return value;
  }

  async #buildOverview(): Promise<TnrOverview> {
    const definitions = await this.#resolveDefinitions();
    const pipelines = await Promise.all(this.#pipelines.map((p) => this.#card(p, definitions.get(p.name) ?? null)));
    for (const card of pipelines) {
      const commit = card.last?.commit;
      const known = commit ? this.#commitMessages.get(commit.sha) : undefined;
      if (commit && known) Object.assign(commit, known);
    }
    return { generatedAt: new Date(this.#now()).toISOString(), canRelaunch: this.#queue !== null, pipelines };
  }

  /** Nom -> definition (id, lien, planifications), en cache 10 min. */
  #resolveDefinitions(): Promise<Map<string, ResolvedDefinition>> {
    const now = this.#now();
    if (this.#definitions && now - this.#definitions.at < 10 * 60_000) return this.#definitions.value;
    const value = (async () => {
      const azure = this.#azure;
      const map = new Map<string, ResolvedDefinition>();
      await Promise.all(
        this.#pipelines.map(async (p) => {
          const list = await azure.get<AzList<AzDefinition>>('/build/definitions', { name: p.name });
          const ref = list.value.find((d) => d.name === p.name);
          if (!ref) return;
          const def = await azure.get<AzDefinition>(`/build/definitions/${ref.id}`);
          const schedules = (def.triggers ?? []).filter((t) => t.triggerType === 'schedule').flatMap((t) => t.schedules ?? []);
          map.set(p.name, { id: def.id, webUrl: def._links?.web?.href ?? null, schedules });
        }),
      );
      return map;
    })();
    this.#definitions = { at: now, value };
    value.catch(() => {
      if (this.#definitions?.value === value) this.#definitions = null;
    });
    return value;
  }

  async #card(pipeline: PipelineSetting, def: ResolvedDefinition | null): Promise<PipelineCard> {
    const empty: PipelineCard = {
      label: pipeline.label,
      name: pipeline.name,
      definitionId: def?.id ?? null,
      webUrl: def?.webUrl ?? null,
      schedule: { description: describeSchedules(def?.schedules ?? []), lastSlotAt: null, missed: false },
      last: null,
      running: null,
      history: [],
      failing: { days: this.#failingDays, builds: 0, tests: [] },
      error: null,
    };
    if (!def) return { ...empty, error: `Pipeline « ${pipeline.name} » introuvable dans Azure DevOps (nom exact attendu).` };
    try {
      return await this.#fillCard(empty, def);
    } catch (error) {
      return { ...empty, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async #fillCard(card: PipelineCard, def: ResolvedDefinition): Promise<PipelineCard> {
    const azure = this.#azure;
    const now = this.#now();
    const [builds, runs] = await Promise.all([
      azure.get<AzList<AzBuild>>('/build/builds', { definitions: def.id, $top: this.#historySize + 5, queryOrder: 'queueTimeDescending' }),
      this.#runsSince(def.id, now - this.#failingDays * DAY, now),
    ]);
    const runsByBuild = new Map<number, AzTestRun[]>();
    for (const r of runs) {
      const id = r.buildConfiguration?.id;
      if (id !== undefined) runsByBuild.set(id, [...(runsByBuild.get(id) ?? []), r]);
    }

    const completed = builds.value.filter((b) => b.status === 'completed');
    const last = completed[0] ?? null;
    const runningBuild = builds.value.find((b) => b.status !== 'completed' && (!last || b.queueTime > last.queueTime)) ?? null;

    // Run planifie manquant : un creneau passe depuis plus de `grace` sans aucun run lance autour.
    const slot = lastScheduledSlot(def.schedules, now);
    const missed = slot !== null && now - slot > this.#graceMs && !builds.value.some((b) => Date.parse(b.queueTime) >= slot - 10 * 60_000);

    let lastView: RunView | null = null;
    if (last) {
      const previousWithTests = completed.slice(1).find((b) => runsByBuild.has(b.id));
      const lastRuns = runsByBuild.get(last.id) ?? (await this.#runsOfBuild(last));
      // Les changes d'un build sont les commits depuis le build precedent : vides pour un run planifie
      // sans nouveau commit (PROD toutes les heures). On garde donc les messages deja vus, tous pipelines confondus.
      const changes = await azure.get<AzList<AzChange>>(`/build/builds/${last.id}/changes`, { $top: 20 }).catch(() => null);
      for (const c of changes?.value ?? []) this.#commitMessages.set(c.id, { message: c.message.split('\n')[0] ?? '', author: c.author?.displayName ?? null });
      const web = buildWebUrl(last);
      lastView = {
        id: last.id,
        buildNumber: last.buildNumber,
        result: last.result ?? 'none',
        reason: last.reason,
        branch: last.sourceBranch.replace(/^refs\/heads\//, ''),
        queuedAt: last.queueTime,
        startedAt: last.startTime ?? null,
        finishedAt: last.finishTime ?? null,
        webUrl: web,
        testsUrl: testsTabUrl(web),
        commit: last.sourceVersion ? { sha: last.sourceVersion, message: '', author: null } : null,
        tests: summarizeTests(lastRuns, previousWithTests ? (runsByBuild.get(previousWithTests.id) ?? null) : null),
      };
    }

    // Echecs recurrents : resultats en echec de chaque run de tests de la periode.
    const failingRuns = runs.filter((r) => countsOf(r).failed > 0);
    const failed = (
      await mapLimit(failingRuns, 4, async (r): Promise<FailedResult[]> =>
        (await this.#failedResults(r.id)).map((result) => ({
          result,
          job: jobLabel(r.name),
          buildNumber: r.buildConfiguration?.number ?? null,
          at: result.completedDate ?? r.completedDate ?? r.startedDate ?? '',
        })),
      )
    ).flat();

    return {
      ...card,
      schedule: { ...card.schedule, lastSlotAt: slot === null ? null : new Date(slot).toISOString(), missed },
      last: lastView,
      running: runningBuild ? { id: runningBuild.id, buildNumber: runningBuild.buildNumber, startedAt: runningBuild.startTime ?? null, webUrl: buildWebUrl(runningBuild) } : null,
      history: completed.slice(0, this.#historySize).map((b) => {
        const bRuns = runsByBuild.get(b.id);
        return {
          id: b.id,
          buildNumber: b.buildNumber,
          result: b.result ?? 'none',
          finishedAt: b.finishTime ?? null,
          webUrl: buildWebUrl(b),
          tests: bRuns ? sumCounts(bRuns.map(countsOf)) : null,
        };
      }),
      failing: { days: this.#failingDays, builds: new Set(failingRuns.map((r) => r.buildConfiguration?.id)).size, tests: failingTests(failed) },
    };
  }

  /** Runs de tests d'un pipeline sur une periode : fenetres de 7 jours et pages de 100 (limites d'Azure). */
  async #runsSince(definitionId: number, from: number, to: number): Promise<AzTestRun[]> {
    const windows: Array<[number, number]> = [];
    for (let end = to; end > from; end -= 7 * DAY) windows.push([Math.max(from, end - 7 * DAY), end]);
    const pages = await Promise.all(
      windows.map(async ([start, end]) => {
        const out: AzTestRun[] = [];
        let token: string | null = null;
        for (let i = 0; i < 20; i++) {
          const page: { data: AzList<AzTestRun>; continuationToken: string | null } = await this.#azure.page<AzList<AzTestRun>>('/test/runs', {
            minLastUpdatedDate: new Date(start).toISOString(),
            maxLastUpdatedDate: new Date(end).toISOString(),
            buildDefIds: definitionId,
            continuationToken: token ?? undefined,
          });
          out.push(...page.data.value);
          token = page.continuationToken;
          if (!token) break;
        }
        return out;
      }),
    );
    // Un run mis a jour a la limite de deux fenetres apparait deux fois.
    const unique = new Map<number, AzTestRun>();
    for (const r of pages.flat()) if (!r.buildConfiguration || r.buildConfiguration.buildDefinitionId === definitionId) unique.set(r.id, r);
    return [...unique.values()];
  }

  async #runsOfBuild(build: AzBuild): Promise<AzTestRun[]> {
    return (await this.#azure.get<AzList<AzTestRun>>('/test/runs', { buildUri: build.uri, includeRunDetails: true })).value;
  }

  #failedResults(runId: number): Promise<AzTestResult[]> {
    let cached = this.#failedByRun.get(runId);
    if (!cached) {
      cached = this.#azure.get<AzList<AzTestResult>>(`/test/Runs/${runId}/results`, { outcomes: 'Failed', $top: 200 }).then((r) => r.value);
      cached.catch(() => this.#failedByRun.delete(runId));
      this.#failedByRun.set(runId, cached);
    }
    return cached;
  }

  /** Build d'un des pipelines TNR configures, sinon 404 (pas de lecture d'un autre pipeline). */
  async #ownBuild(rawId: unknown): Promise<{ build: AzBuild; pipeline: string }> {
    const id = Number(rawId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new TnrQueryError('Identifiant de run invalide');
    const definitions = await this.#resolveDefinitions();
    let build: AzBuild;
    try {
      build = await this.#azure.get<AzBuild>(`/build/builds/${id}`);
    } catch (error) {
      if (error instanceof AzdoError && error.status === 404) throw new TnrNotFoundError(`Run ${id} introuvable`);
      throw error;
    }
    const pipeline = this.#pipelines.find((p) => definitions.get(p.name)?.id === build.definition.id);
    if (!pipeline) throw new TnrNotFoundError(`Le run ${id} n'appartient pas à un pipeline TNR suivi`);
    return { build, pipeline: pipeline.label };
  }

  /** Tests en echec et etapes en erreur d'un run, avec la fin de leurs logs. */
  async failures(rawBuildId: unknown): Promise<RunFailures> {
    const { build, pipeline } = await this.#ownBuild(rawBuildId);
    return this.#failures(build, pipeline);
  }

  /**
   * Prompt Claude Code pour un test en echec du run, designe par son job et son nom complet
   * (automatedTestName). Les captures sont facultatives : sans elles, le prompt reste utilisable.
   */
  async testPrompt(rawBuildId: unknown, rawJob: unknown, rawTest: unknown): Promise<TestPrompt> {
    if (typeof rawTest !== 'string' || !rawTest.trim()) throw new TnrQueryError('"test" est obligatoire (nom complet du test)');
    const job = typeof rawJob === 'string' ? rawJob : '';
    const { build, pipeline } = await this.#ownBuild(rawBuildId);
    const [failures, shots] = await Promise.all([this.#failures(build, pipeline), this.#shotSet(build.id).then((r) => r.set).catch(() => null)]);
    const matches = failures.tests.filter((t) => t.name === rawTest);
    const test = matches.find((t) => t.job === job) ?? matches[0];
    if (!test) throw new TnrNotFoundError('Test introuvable parmi les échecs de ce run');
    const names = new Set([(test.name.split('.').pop() ?? test.name).toLowerCase(), test.title.toLowerCase()]);
    const candidates = (shots?.shots ?? []).filter((s) => names.has(s.test.toLowerCase()));
    const sameJob = candidates.filter((s) => s.job !== null && s.job.toLowerCase() === test.job.toLowerCase());
    const web = buildWebUrl(build);
    return buildTestPrompt({
      label: pipeline,
      pipelineName: build.definition.name,
      build: {
        id: build.id,
        buildNumber: build.buildNumber,
        result: build.result ?? 'none',
        finishedAt: build.finishTime ?? null,
        webUrl: web,
        branch: build.sourceBranch?.replace(/^refs\/heads\//, '') || null,
        sha: build.sourceVersion ?? null,
        repository: build.repository ? { name: build.repository.name, url: build.repository.url ?? null } : null,
      },
      test,
      others: failures.tests.filter((t) => t !== test),
      othersTruncated: failures.testsTruncated,
      screenshots: (sameJob.length ? sameJob : candidates).map((s) => ({
        artifact: s.artifact,
        file: s.file,
        url: `${this.#cockpitUrl}/api/tnr/runs/${build.id}/screenshot?${new URLSearchParams({ artifact: s.artifact, file: s.file })}`,
      })),
      artifactsUrl: web ? `${web}&view=artifacts&pathAsName=false&type=publishedArtifacts` : null,
      generatedAt: new Date(this.#now()).toISOString(),
    });
  }

  async #failures(build: AzBuild, pipeline: string): Promise<RunFailures> {
    const azure = this.#azure;
    const web = buildWebUrl(build);
    const [runs, timeline, logs, artifacts] = await Promise.all([
      this.#runsOfBuild(build),
      azure.get<AzTimeline>(`/build/builds/${build.id}/timeline`).catch(() => ({ records: [] }) as AzTimeline),
      azure.get<AzList<AzBuildLog>>(`/build/builds/${build.id}/logs`).catch(() => ({ count: 0, value: [] }) as AzList<AzBuildLog>),
      azure.get<AzList<AzArtifact>>(`/build/builds/${build.id}/artifacts`).catch(() => ({ count: 0, value: [] }) as AzList<AzArtifact>),
    ]);

    const failedRuns = runs.filter((r) => countsOf(r).failed > 0).sort((a, b) => jobLabel(a.name).localeCompare(jobLabel(b.name), 'fr'));
    const tests = (
      await mapLimit(failedRuns, 4, async (r) =>
        (await this.#failedResults(r.id)).map((t) => ({
          job: jobLabel(r.name),
          title: t.testCaseTitle,
          name: t.automatedTestName ?? t.testCaseTitle,
          error: t.errorMessage ?? '',
          stack: t.stackTrace ?? '',
          durationMs: t.durationInMs ?? null,
          failingSince: t.failingSince ? { date: t.failingSince.date, buildNumber: t.failingSince.build?.number ?? null } : null,
          webUrl: testResultUrl(r.webAccessUrl, t.id),
        })),
      )
    ).flat();

    const lineCounts = new Map(logs.value.map((l) => [l.id, l.lineCount]));
    const steps: StepView[] = await mapLimit(pickSteps(timeline.records, this.#highlight, web), 4, async (step) => {
      const lineCount = step.logId === null ? null : (lineCounts.get(step.logId) ?? null);
      // La tache Verdict n'a pas besoin de son log : le message suffit.
      const wantsTail = step.logId !== null && !this.#highlight.test(step.name);
      const tail = wantsTail ? await this.#logLines(build.id, step.logId as number, lineCount, TAIL_LINES).then((l) => l.lines).catch(() => []) : [];
      return { ...step, lineCount, tail };
    });

    return {
      build: { id: build.id, buildNumber: build.buildNumber, pipeline, result: build.result ?? 'none', finishedAt: build.finishTime ?? null, webUrl: web },
      tests: tests.slice(0, MAX_FAILED_TESTS),
      testsTruncated: Math.max(0, tests.length - MAX_FAILED_TESTS),
      steps,
      artifacts: artifacts.value.map((a) => ({ name: a.name, webUrl: web ? `${web}&view=artifacts&pathAsName=false&type=publishedArtifacts` : null })),
    };
  }

  /** Log d'une etape (les MAX_LOG_LINES dernieres lignes au plus). */
  async log(rawBuildId: unknown, rawLogId: unknown): Promise<LogView> {
    const logId = Number(rawLogId);
    if (!Number.isSafeInteger(logId) || logId <= 0) throw new TnrQueryError('Identifiant de log invalide');
    const { build } = await this.#ownBuild(rawBuildId);
    const logs = await this.#azure.get<AzList<AzBuildLog>>(`/build/builds/${build.id}/logs`);
    const entry = logs.value.find((l) => l.id === logId);
    if (!entry) throw new TnrNotFoundError(`Log ${logId} introuvable pour le run ${build.id}`);
    const { lines, skipped } = await this.#logLines(build.id, logId, entry.lineCount, MAX_LOG_LINES);
    const timeline = await this.#azure.get<AzTimeline>(`/build/builds/${build.id}/timeline`).catch(() => ({ records: [] }) as AzTimeline);
    const record = timeline.records.find((r) => r.log?.id === logId);
    const job = record ? timeline.records.find((r) => r.type === 'Job' && r.id === record.parentId) : undefined;
    const web = buildWebUrl(build);
    return {
      buildId: build.id,
      logId,
      lines,
      lineCount: entry.lineCount,
      skipped,
      webUrl: web && record ? `${web}&view=logs${job ? `&j=${job.id}` : ''}&t=${record.id}` : web,
    };
  }

  async #logLines(buildId: number, logId: number, lineCount: number | null, max: number): Promise<{ lines: string[]; skipped: number }> {
    const startLine = lineCount && lineCount > max ? lineCount - max + 1 : undefined;
    const text = await this.#azure.text(`/build/builds/${buildId}/logs/${logId}`, startLine ? { startLine, endLine: lineCount ?? undefined } : {});
    const all = splitLog(text);
    const lines = all.slice(-max);
    return { lines, skipped: lineCount ? Math.max(0, lineCount - lines.length) : all.length - lines.length };
  }

  /**
   * Relance un pipeline suivi : nouveau run sur la branche du dernier run (sinon la branche par defaut).
   * Refusee si un run est deja en file ou en cours, ou si une relance du meme pipeline date de moins d'une minute.
   */
  async relaunch(rawLabel: unknown): Promise<RelaunchResult> {
    const pipeline = this.#pipelines.find((p) => p.label === rawLabel);
    if (!pipeline) throw new TnrNotFoundError('Pipeline TNR inconnu');
    if (!this.#queue) throw new AzdoError(this.#reader ? 'Relance non configuree.' : this.#problem, '');
    const now = this.#now();
    const last = this.#launches.get(pipeline.label);
    if (last !== undefined && now - last < 60_000) throw new TnrConflictError(`${pipeline.label} vient d'être relancé : un seul lancement par minute.`);
    this.#launches.set(pipeline.label, now);
    try {
      const def = (await this.#resolveDefinitions()).get(pipeline.name);
      if (!def) throw new TnrNotFoundError(`Pipeline « ${pipeline.name} » introuvable dans Azure DevOps`);
      const recent = (await this.#azure.get<AzList<AzBuild>>('/build/builds', { definitions: def.id, $top: 10, queryOrder: 'queueTimeDescending' })).value;
      const active = recent.find((b) => b.status !== 'completed');
      if (active) throw new TnrConflictError(`Un run ${pipeline.label} est déjà ${active.status === 'inProgress' ? 'en cours' : 'en file d’attente'} (#${active.buildNumber}).`);
      const branch = recent.find((b) => b.sourceBranch?.startsWith('refs/heads/'))?.sourceBranch ?? null;
      const build = await this.#queue.queue(def.id, branch);
      // La carte doit montrer le run en cours des le prochain affichage.
      this.#overview = null;
      return { label: pipeline.label, id: build.id, buildNumber: build.buildNumber, branch: branch?.replace(/^refs\/heads\//, '') ?? null, webUrl: buildWebUrl(build) };
    } catch (error) {
      // Rien n'a ete lance : on peut reessayer tout de suite.
      this.#launches.delete(pipeline.label);
      throw error;
    }
  }

  /** Liste des captures d'ecran d'un run (sans les images). */
  async screenshots(rawBuildId: unknown): Promise<RunScreenshots> {
    const { buildId, set } = await this.#shotSet(rawBuildId);
    return { buildId, shots: set.shots.map(({ data: _data, type: _type, ...shot }) => shot), problems: set.problems };
  }

  /** Une capture : elle doit figurer dans les artefacts de captures du run (pas d'acces libre aux artefacts). */
  async screenshot(rawBuildId: unknown, artifact: unknown, file: unknown): Promise<{ type: string; data: Buffer }> {
    const { set } = await this.#shotSet(rawBuildId);
    const shot = set.shots.find((s) => s.artifact === artifact && s.file === file);
    if (!shot) throw new TnrNotFoundError('Capture introuvable dans ce run');
    return { type: shot.type, data: shot.data };
  }

  async #shotSet(rawBuildId: unknown): Promise<{ buildId: number; set: ShotSet }> {
    const now = this.#now();
    const fresh = (e: { at: number; final: boolean } | undefined) => e && (e.final || now - e.at < this.#cacheMs);
    const id = Number(rawBuildId);
    const hit = Number.isSafeInteger(id) ? this.#shots.get(id) : undefined;
    // Un run deja en cache a deja ete verifie par #ownBuild : pas de relecture du build a chaque image.
    if (hit && fresh(hit)) return { buildId: id, set: await hit.value };
    const { build } = await this.#ownBuild(rawBuildId);
    let entry = this.#shots.get(build.id);
    if (!entry || !fresh(entry)) {
      entry = { at: now, final: build.status === 'completed', value: this.#loadShots(build) };
      const value = entry.value;
      value.catch(() => this.#shots.get(build.id)?.value === value && this.#shots.delete(build.id));
      this.#shots.delete(build.id);
      this.#shots.set(build.id, entry);
      while (this.#shots.size > SHOT_CACHE_RUNS) this.#shots.delete(this.#shots.keys().next().value as number);
    }
    return { buildId: build.id, set: await entry.value };
  }

  async #loadShots(build: AzBuild): Promise<ShotSet> {
    const artifacts = (await this.#azure.get<AzList<AzArtifact>>(`/build/builds/${build.id}/artifacts`)).value.filter((a) => this.#shotPattern.test(a.name));
    // Un artefact par job et par tentative ("-1", "-2"...) : seule la derniere tentative compte.
    const latest = new Map<string, { artifact: AzArtifact; job: string | null; attempt: number }>();
    for (const artifact of artifacts) {
      const { job, attempt } = screenshotArtifactJob(artifact.name);
      const key = job ?? artifact.name;
      if ((latest.get(key)?.attempt ?? -1) < attempt) latest.set(key, { artifact, job, attempt });
    }
    const problems: string[] = [];
    const shots = await mapLimit([...latest.values()], 2, async ({ artifact, job }): Promise<StoredShot[]> => {
      const declared = Number(artifact.resource?.properties?.artifactsize);
      if (declared > MAX_ARTIFACT_BYTES) {
        problems.push(`${artifact.name} : trop volumineux (${Math.round(declared / 1e6)} Mo), à ouvrir dans Azure.`);
        return [];
      }
      try {
        const zip = await this.#azure.zip(`/build/builds/${build.id}/artifacts`, { artifactName: artifact.name, $format: 'zip' }, MAX_ARTIFACT_BYTES);
        const out: StoredShot[] = [];
        for (const entry of listZip(zip)) {
          const file = entry.name.startsWith(`${artifact.name}/`) ? entry.name.slice(artifact.name.length + 1) : entry.name;
          const base = file.split('/').pop() ?? file;
          const type = IMAGE_TYPES[base.split('.').pop()?.toLowerCase() ?? ''];
          if (!type) continue;
          try {
            const data = readZipEntry(zip, entry, MAX_IMAGE_BYTES);
            if (!imageMatchesType(data, type)) {
              problems.push(`${artifact.name}/${file} : contenu qui n'est pas une image ${type.slice(6).toUpperCase()}, ignoré.`);
              continue;
            }
            out.push({ artifact: artifact.name, file, job, test: base.replace(/\.[^.]+$/, ''), bytes: data.length, type, data });
          } catch (error) {
            problems.push(`${artifact.name}/${file} : ${error instanceof ZipError ? error.message : 'image illisible'}`);
          }
        }
        return out;
      } catch (error) {
        problems.push(`${artifact.name} : ${error instanceof AzdoError || error instanceof ZipError ? error.message : 'lecture impossible'}`);
        return [];
      }
    });
    return {
      shots: shots.flat().sort((a, b) => (a.job ?? '').localeCompare(b.job ?? '', 'fr') || a.test.localeCompare(b.test, 'fr')),
      problems,
    };
  }
}
