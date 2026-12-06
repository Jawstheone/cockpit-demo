/**
 * Faux Azure DevOps pour l'onglet TNR : tests et mode MOCK (npm run dev:mock).
 * Deux pipelines inspires des vrais : STAGING (4 jobs, lun.-ven. 03:00) et PROD (1 job, toutes les heures).
 */
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';
import { AzdoError, type AzdoReader } from './azdo.ts';
import type { BuildQueue } from './queue.ts';
import type { AzBuild, AzTestResult, AzTestRun, AzTimelineRecord } from './types.ts';

export const FIXTURE_PIPELINES = [
  { name: 'Playwright-TNR-STAGING', label: 'STAGING' },
  { name: 'Playwright-TNR-PROD', label: 'PROD' },
];

const WEB = 'https://dev.azure.com/org/proj/_build/results?buildId=';
const RUN_WEB = 'https://dev.azure.com/org/proj/_TestManagement/Runs?runId=';
const weekdays = 31;

const DEFINITIONS = [
  { id: 427, name: 'Playwright-TNR-STAGING', schedules: [{ startHours: 3, startMinutes: 0, daysToBuild: weekdays, timeZoneId: 'Romance Standard Time' }] },
  {
    id: 425,
    name: 'Playwright-TNR-PROD',
    schedules: Array.from({ length: 11 }, (_, i) => ({ startHours: 9 + i, startMinutes: 0, daysToBuild: weekdays, timeZoneId: 'Romance Standard Time' })),
  },
];

const iso = (ms: number) => new Date(ms).toISOString();

function build(id: number, definitionId: number, number: string, queuedAt: number, result: AzBuild['result'], minutes: number, status: AzBuild['status'] = 'completed'): AzBuild {
  return {
    id,
    buildNumber: number,
    status,
    result: status === 'completed' ? result : 'none',
    reason: 'schedule',
    queueTime: iso(queuedAt),
    startTime: iso(queuedAt + 20_000),
    finishTime: status === 'completed' ? iso(queuedAt + minutes * 60_000) : undefined,
    sourceBranch: 'refs/heads/main',
    sourceVersion: 'abc1234def',
    uri: `vstfs:///Build/Build/${id}`,
    definition: { id: definitionId, name: DEFINITIONS.find((d) => d.id === definitionId)?.name ?? '' },
    requestedFor: { displayName: 'Microsoft.VisualStudio.Services.TFS' },
    repository: { name: 'PlaywrightTests', url: 'https://dev.azure.com/org/Brand%20Sites/_git/PlaywrightTests' },
    _links: { web: { href: `${WEB}${id}` } },
  };
}

function run(id: number, b: AzBuild, name: string, counts: { passed: number; failed: number; others: number }, startOffsetMin: number, minutes: number): AzTestRun {
  const start = Date.parse(b.startTime ?? b.queueTime) + startOffsetMin * 60_000;
  return {
    id,
    name,
    state: 'Completed',
    totalTests: counts.passed + counts.failed + counts.others,
    passedTests: counts.passed,
    unanalyzedTests: counts.failed,
    notApplicableTests: counts.others,
    incompleteTests: 0,
    startedDate: iso(start),
    completedDate: iso(start + minutes * 60_000),
    webAccessUrl: `${RUN_WEB}${id}&_a=runCharts`,
    runStatistics: [
      { outcome: 'Passed', count: counts.passed },
      ...(counts.failed ? [{ outcome: 'Failed', count: counts.failed }] : []),
      ...(counts.others ? [{ outcome: 'NotExecuted', count: counts.others }] : []),
    ],
    buildConfiguration: { id: b.id, number: b.buildNumber, buildDefinitionId: b.definition.id },
  };
}

function failure(id: number, title: string, at: string, error: string, since?: { date: string; number: string }): AzTestResult {
  return {
    id,
    testCaseTitle: title,
    automatedTestName: `Playwright.Tests.Tests.${title}`,
    outcome: 'Failed',
    errorMessage: error,
    stackTrace: `   at Playwright.Tests.Tests.${title}() in \\Playwright.Tests\\Tests\\LoginTests.cs:line 42`,
    durationInMs: 115_740,
    completedDate: at,
    failingSince: since ? { date: since.date, build: { id: 1, number: since.number } } : undefined,
  };
}

/** PNG uni avec un bandeau, assez grand pour ressembler a une capture d'ecran. */
export function fakePng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const band = y < height / 8;
    for (let x = 0; x < width; x++) {
      const at = y * (width * 3 + 1) + 1 + x * 3;
      rows.set(band ? [40, 40, 48] : rgb, at);
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** Archive zip (deflate, avec "data descriptor" comme celles d'Azure DevOps). */
export function makeZip(files: Record<string, Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x08, 6); // tailles dans le data descriptor
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(nameBuf.length, 26);
    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc, 4);
    descriptor.writeUInt32LE(packed.length, 8);
    descriptor.writeUInt32LE(data.length, 12);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x08, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, packed, descriptor);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + packed.length + 16;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

export interface FakeAzure {
  reader: AzdoReader;
  /** Chemins appeles, pour verifier le cache. */
  calls: string[];
  builds: AzBuild[];
  /** Relances : le run mis en file apparait en cours dans les builds. */
  queue: BuildQueue;
  queued: Array<{ definitionId: number; sourceBranch: string | null }>;
}

/**
 * Donnees relatives a `now` : le dernier STAGING a tourne ce matin (3 echecs dans le job Other),
 * le precedent hier (2 echecs dont Login_Ok), PROD a reussi et un run PROD est en cours.
 */
export function fakeAzure(now: number, { stagingLate = false } = {}): FakeAzure {
  const day = 86_400_000;
  // Creneau de 03:00 Paris le plus recent (02:00 UTC en hiver), un jour ouvre.
  const today3 = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate(), 2, 0);
  const sLast = stagingLate ? today3 - day : today3;
  const s1 = build(1001, 427, '20261201.1', sLast, 'partiallySucceeded', 16);
  const s0 = build(1000, 427, '20261130.1', sLast - day, 'partiallySucceeded', 17);
  const p1 = build(2001, 425, '20261201.8', now - 70 * 60_000, 'succeeded', 5);
  const p0 = build(2000, 425, '20261201.7', now - 130 * 60_000, 'failed', 5);
  const pRunning = build(2002, 425, '20261201.9', now - 5 * 60_000, 'none', 0, 'inProgress');
  const builds = [pRunning, p1, p0, s1, s0];

  const runs: AzTestRun[] = [
    run(11, s1, 'TNR Playwright - staging WBE1', { passed: 4, failed: 0, others: 8 }, 1, 3),
    run(12, s1, 'TNR Playwright - staging Other', { passed: 15, failed: 3, others: 22 }, 1, 9),
    run(9, s0, 'TNR Playwright - staging WBE1', { passed: 4, failed: 0, others: 8 }, 1, 4),
    run(10, s0, 'TNR Playwright - staging Other', { passed: 16, failed: 2, others: 22 }, 1, 10),
    run(21, p1, 'TNR Playwright - production', { passed: 6, failed: 0, others: 3 }, 0, 2.25),
    run(20, p0, 'TNR Playwright - production', { passed: 5, failed: 1, others: 3 }, 0, 2.6),
  ];
  const results: Record<number, AzTestResult[]> = {
    12: [
      failure(101, 'Login_Ok', runs[1]!.completedDate!, "The Element 'Titre' Key : title has not the expected text after 100 seconds waiting !", { date: iso(now - 9 * day), number: '20261122.1' }),
      failure(102, 'Login_Remember_Ok', runs[1]!.completedDate!, 'Timeout 30000ms exceeded | pipe'),
      failure(103, 'CheckHrefLangAndCanonicalInSourcePages', runs[1]!.completedDate!, 'Multiple failures or warnings in test:\r\n  1) hreflang x-default is wrong'),
    ],
    10: [failure(91, 'Login_Ok', runs[3]!.completedDate!, 'Timeout'), failure(92, 'Product_List_Ok', runs[3]!.completedDate!, 'No product button enabled')],
    20: [failure(201, 'Tunnel_Public_Rate_GuestUser', runs[5]!.completedDate!, 'Payment frame not found')],
  };

  const timeline: AzTimelineRecord[] = [
    { id: 'job-other', parentId: 'phase-other', type: 'Job', name: 'TNR Playwright Other', result: 'succeededWithIssues', order: 1 },
    { id: 'build-other', parentId: 'job-other', type: 'Task', name: 'dotnet build', result: 'succeeded', order: 3, log: { id: 19 }, issues: [{ type: 'warning', message: 'Warning NU1603: Faker.NETCore' }] },
    {
      id: 'run-other',
      parentId: 'job-other',
      type: 'Task',
      name: 'Run Playwright Tests',
      result: 'succeededWithIssues',
      order: 5,
      log: { id: 48 },
      issues: [
        { type: 'error', message: 'Test Run Failed.' },
        { type: 'warning', message: 'Vstest failed with error.' },
      ],
    },
    { id: 'verdict-other', parentId: 'job-other', type: 'Task', name: 'Verdict (rouge si plus de 25 % de KO)', result: 'succeededWithIssues', order: 8, log: { id: 51 }, issues: [{ type: 'warning', message: 'Bilan : 15 OK, 3 KO, 22 ignoré(s) - 16.7 % de KO (seuil rouge : plus de 25 %).' }] },
    { id: 'job-wbe1', parentId: 'phase-wbe1', type: 'Job', name: 'TNR Playwright WBE1', result: 'succeeded', order: 2 },
    { id: 'run-wbe1', parentId: 'job-wbe1', type: 'Task', name: 'Run Playwright Tests', result: 'succeeded', order: 5, log: { id: 27 }, issues: [] },
  ];
  const log48 = Array.from({ length: 120 }, (_, i) => `2026-12-01T02:15:${String(i % 60).padStart(2, '0')}.4606064Z ligne ${i + 1}`)
    .concat(['2026-12-01T02:15:46.0381366Z ##[error]Vstest failed with error. Check logs for failures.'])
    .join('\r\n');

  // Captures du job Other du dernier STAGING : une par test en echec, plus un fichier qui n'est pas une image.
  const zips: Record<string, Buffer> = {
    'Defect_Screenshots-TNR_Other-1': makeZip({ 'Defect_Screenshots-TNR_Other-1/Login_Ok.png': fakePng(64, 40, [200, 80, 80]) }),
    'Defect_Screenshots-TNR_Other-2': makeZip({
      'Defect_Screenshots-TNR_Other-2/Login_Ok.png': fakePng(640, 400, [232, 236, 244]),
      'Defect_Screenshots-TNR_Other-2/Login_Remember_Ok.png': fakePng(640, 400, [244, 236, 226]),
      'Defect_Screenshots-TNR_Other-2/Banner_Displayed.png': fakePng(640, 400, [226, 240, 230]),
      'Defect_Screenshots-TNR_Other-2/trace.txt': Buffer.from('pas une image'),
      // Du HTML deguise en image : jamais servi.
      'Defect_Screenshots-TNR_Other-2/Fake.png': Buffer.from('<html><script>alert(1)</script></html>'),
    }),
  };

  const calls: string[] = [];
  const respond = (path: string, query: Record<string, unknown>): unknown => {
    let m: RegExpMatchArray | null;
    if (path === '/build/definitions') {
      const d = DEFINITIONS.filter((x) => x.name === query.name);
      return { count: d.length, value: d.map((x) => ({ id: x.id, name: x.name })) };
    }
    if ((m = path.match(/^\/build\/definitions\/(\d+)$/))) {
      const d = DEFINITIONS.find((x) => x.id === Number(m![1]));
      if (!d) throw new AzdoError('Introuvable', path, 404);
      return { id: d.id, name: d.name, triggers: [{ triggerType: 'continuousIntegration' }, { triggerType: 'schedule', schedules: d.schedules }], _links: { web: { href: `https://dev.azure.com/org/proj/_build?definitionId=${d.id}` } } };
    }
    if (path === '/build/builds') {
      const list = builds.filter((b) => b.definition.id === Number(query.definitions)).sort((a, b) => b.queueTime.localeCompare(a.queueTime));
      return { count: list.length, value: list };
    }
    if ((m = path.match(/^\/build\/builds\/(\d+)$/))) {
      const b = builds.find((x) => x.id === Number(m![1]));
      if (!b) throw new AzdoError('Introuvable', path, 404);
      return b;
    }
    if ((m = path.match(/^\/build\/builds\/(\d+)\/changes$/))) {
      // Comme Azure : un run planifie sans nouveau commit n'a pas de changes.
      return Number(m[1]) === 1001 ? { count: 1, value: [{ id: 'abc1234def', message: 'Readable error messages when the page hangs\n\nDetails', author: { displayName: 'Aziz B.' } }] } : { count: 0, value: [] };
    }
    if ((m = path.match(/^\/build\/builds\/(\d+)\/timeline$/))) return { records: Number(m[1]) === 1001 ? timeline : [] };
    if ((m = path.match(/^\/build\/builds\/(\d+)\/logs$/))) return { count: 3, value: Number(m[1]) === 1001 ? [{ id: 48, lineCount: 121 }, { id: 51, lineCount: 13 }, { id: 27, lineCount: 30 }] : [] };
    if ((m = path.match(/^\/build\/builds\/(\d+)\/artifacts$/))) {
      // Le job Other a ete relance : seule la tentative 2 compte.
      const names = Number(m[1]) === 1001 ? Object.keys(zips) : [];
      return { count: names.length, value: names.map((name) => ({ name, resource: { type: 'PipelineArtifact', properties: { artifactsize: String(zips[name]!.length) } } })) };
    }
    if (path === '/test/runs' && query.buildUri) {
      const id = Number(String(query.buildUri).split('/').pop());
      return { count: 0, value: runs.filter((r) => r.buildConfiguration?.id === id).map(({ buildConfiguration: _omit, ...r }) => r) };
    }
    if (path === '/test/runs') {
      const min = Date.parse(String(query.minLastUpdatedDate));
      const max = Date.parse(String(query.maxLastUpdatedDate));
      if (max - min > 7 * day) throw new AzdoError('Fenetre de plus de 7 jours', path, 400);
      const list = runs.filter((r) => r.buildConfiguration?.buildDefinitionId === Number(query.buildDefIds) && Date.parse(r.completedDate!) >= min && Date.parse(r.completedDate!) <= max);
      return { count: list.length, value: list };
    }
    if ((m = path.match(/^\/test\/Runs\/(\d+)\/results$/))) return { count: 0, value: results[Number(m[1])] ?? [] };
    throw new AzdoError(`Route non simulee : ${path}`, path, 404);
  };

  const reader: AzdoReader = {
    async get<T>(path: string, query: Record<string, unknown> = {}) {
      calls.push(path);
      return respond(path, query) as T;
    },
    async page<T>(path: string, query: Record<string, unknown> = {}) {
      calls.push(path);
      return { data: respond(path, query) as T, continuationToken: null };
    },
    async text(path: string, query: Record<string, unknown> = {}) {
      calls.push(path);
      const m = path.match(/\/logs\/(\d+)$/);
      if (m && Number(m[1]) === 48) {
        const lines = log48.split('\r\n');
        const start = Number(query.startLine ?? 1);
        return lines.slice(start - 1).join('\r\n');
      }
      return '2026-12-01T02:15:00.0000000Z ##[section]Starting\n';
    },
    async zip(path: string, query: Record<string, unknown>) {
      calls.push(`${path}?${String(query.artifactName)}`);
      const zip = zips[String(query.artifactName)];
      if (!zip) throw new AzdoError(`Introuvable dans Azure DevOps : ${path}`, path, 404);
      return zip;
    },
  };
  const queued: FakeAzure['queued'] = [];
  const queue: BuildQueue = {
    async queue(definitionId, sourceBranch) {
      queued.push({ definitionId, sourceBranch });
      const id = Math.max(...builds.map((b) => b.id)) + 1;
      const b = build(id, definitionId, `20261201.${10 + queued.length}`, Date.now(), 'none', 0, 'notStarted');
      b.reason = 'manual';
      b.startTime = undefined; // pas encore pris par un agent
      builds.unshift(b);
      return b;
    },
  };
  return { reader, calls, builds, queue, queued };
}
