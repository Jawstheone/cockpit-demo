/** Formes (partielles) des reponses Azure DevOps utilisees, puis vues renvoyees au front. */
import type { Schedule } from './schedule.ts';

export interface AzList<T> {
  count: number;
  value: T[];
}

export type BuildResult = 'succeeded' | 'partiallySucceeded' | 'failed' | 'canceled' | 'none';
export type BuildStatus = 'inProgress' | 'completed' | 'cancelling' | 'postponed' | 'notStarted' | 'none';

export interface AzDefinitionRef {
  id: number;
  name: string;
}

export interface AzDefinition extends AzDefinitionRef {
  triggers?: Array<{ triggerType: string; schedules?: Schedule[] }>;
  _links?: { web?: { href: string } };
}

export interface AzBuild {
  id: number;
  buildNumber: string;
  status: BuildStatus;
  result?: BuildResult;
  reason: string;
  queueTime: string;
  startTime?: string;
  finishTime?: string;
  sourceBranch: string;
  sourceVersion?: string;
  uri: string;
  definition: AzDefinitionRef;
  requestedFor?: { displayName: string };
  repository?: { name: string; url?: string };
  _links?: { web?: { href: string } };
}

export interface AzChange {
  id: string;
  message: string;
  author?: { displayName: string };
  timestamp?: string;
}

export interface AzRunStatistic {
  outcome: string;
  count: number;
}

export interface AzTestRun {
  id: number;
  name: string;
  state: string;
  totalTests: number;
  passedTests: number;
  unanalyzedTests: number;
  notApplicableTests: number;
  incompleteTests: number;
  startedDate?: string;
  completedDate?: string;
  webAccessUrl?: string;
  runStatistics?: AzRunStatistic[];
  /** Present dans Runs - Query (pas dans Runs - List). */
  buildConfiguration?: { id: number; number: string; buildDefinitionId: number };
}

export interface AzTestResult {
  id: number;
  testCaseTitle: string;
  automatedTestName?: string;
  outcome: string;
  errorMessage?: string;
  stackTrace?: string;
  durationInMs?: number;
  completedDate?: string;
  failingSince?: { date: string; build?: { id: number; number: string } };
}

export interface AzTimelineRecord {
  id: string;
  parentId: string | null;
  type: string;
  name: string;
  order?: number;
  state?: string;
  result?: string | null;
  log?: { id: number } | null;
  errorCount?: number;
  warningCount?: number;
  issues?: Array<{ type: string; message: string }> | null;
}

export interface AzTimeline {
  records: AzTimelineRecord[];
}

export interface AzBuildLog {
  id: number;
  lineCount: number;
}

export interface AzArtifact {
  name: string;
  resource?: { type: string; downloadUrl?: string; properties?: { artifactsize?: string } };
}

/* --------------------------------- Vues --------------------------------- */

export interface PipelineSetting {
  /** Nom exact du pipeline dans Azure DevOps. */
  name: string;
  /** Libelle de la carte (STAGING, RECETTE, PROD...). */
  label: string;
}

export interface TestCounts {
  total: number;
  passed: number;
  failed: number;
  /** Ni reussis ni en echec : non executes, ignores, non concluants. */
  others: number;
}

export interface JobTests extends TestCounts {
  name: string;
  webUrl: string | null;
}

export interface TestsSummary extends TestCounts {
  /** passed / total (comme Azure : les "autres" comptent dans le total). Null sans test. */
  passRate: number | null;
  /** Du debut du premier run de tests a la fin du dernier (jobs en parallele). */
  durationMs: number | null;
  /** Meme mesure sur le run precedent qui a publie des tests. */
  previousDurationMs: number | null;
  jobs: JobTests[];
}

export interface RunView {
  id: number;
  buildNumber: string;
  result: BuildResult;
  reason: string;
  branch: string;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  webUrl: string | null;
  testsUrl: string | null;
  commit: { sha: string; message: string; author: string | null } | null;
  tests: TestsSummary | null;
}

export interface HistoryItem {
  id: number;
  buildNumber: string;
  result: BuildResult;
  finishedAt: string | null;
  webUrl: string | null;
  tests: TestCounts | null;
}

export interface FailingTest {
  name: string;
  title: string;
  failures: number;
  lastFailedAt: string;
  lastBuildNumber: string | null;
  jobs: string[];
}

export interface PipelineCard {
  label: string;
  name: string;
  definitionId: number | null;
  webUrl: string | null;
  schedule: { description: string; lastSlotAt: string | null; missed: boolean };
  /** Dernier run termine. */
  last: RunView | null;
  /** Run en cours, s'il y en a un. */
  running: { id: number; buildNumber: string; startedAt: string | null; webUrl: string | null } | null;
  /** Derniers runs termines, du plus recent au plus ancien. */
  history: HistoryItem[];
  /** Tests distincts en echec sur la periode, du plus frequent au moins frequent. */
  failing: { days: number; builds: number; tests: FailingTest[] };
  /** Erreur de lecture de ce pipeline (les autres cartes restent affichees). */
  error: string | null;
}

export interface TnrOverview {
  generatedAt: string;
  /** Relance possible depuis Cockpit (PAT configure ; le scope execute est verifie par Azure au lancement). */
  canRelaunch: boolean;
  pipelines: PipelineCard[];
}

/** Run mis en file par le bouton Relancer. */
export interface RelaunchResult {
  label: string;
  id: number;
  buildNumber: string;
  branch: string | null;
  webUrl: string | null;
}

export interface FailedTestView {
  job: string;
  title: string;
  name: string;
  error: string;
  stack: string;
  durationMs: number | null;
  failingSince: { date: string; buildNumber: string | null } | null;
  webUrl: string | null;
}

export interface StepView {
  id: string;
  job: string;
  name: string;
  result: string;
  issues: Array<{ type: 'error' | 'warning'; message: string }>;
  logId: number | null;
  lineCount: number | null;
  /** Dernieres lignes du log, horodatage retire. */
  tail: string[];
  webUrl: string | null;
}

export interface RunFailures {
  build: { id: number; buildNumber: string; pipeline: string; result: BuildResult; finishedAt: string | null; webUrl: string | null };
  tests: FailedTestView[];
  /** Tests en echec au-dela de la limite d'affichage. */
  testsTruncated: number;
  steps: StepView[];
  artifacts: Array<{ name: string; webUrl: string | null }>;
}

/** Capture d'ecran d'un test en echec, publiee par le pipeline dans un artefact. */
export interface Screenshot {
  artifact: string;
  file: string;
  /** Job tire du nom de l'artefact ("Defect_Screenshots-TNR_WBE2-1" -> "WBE2"), null si le nom ne suit pas ce modele. */
  job: string | null;
  /** Nom du fichier sans extension : c'est le nom de la methode de test. */
  test: string;
  bytes: number;
}

export interface RunScreenshots {
  buildId: number;
  shots: Screenshot[];
  /** Artefacts non lus (trop gros, illisibles), avec la raison. */
  problems: string[];
}

/** Prompt Claude Code pour un test en echec, genere a la demande. */
export interface TestPrompt {
  filename: string;
  text: string;
  pipeline: string;
  buildNumber: string;
  job: string;
  title: string;
  screenshots: number;
}

export interface LogView {
  buildId: number;
  logId: number;
  lines: string[];
  lineCount: number;
  /** Premieres lignes non renvoyees (log trop long). */
  skipped: number;
  webUrl: string | null;
}
