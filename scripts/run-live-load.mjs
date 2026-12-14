import { execSync } from 'node:child_process';
import path from 'node:path';
import { createJiti } from 'jiti';

function readArg(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1]) {
    return process.argv[idx + 1];
  }
  return fallback;
}

const runId = String(readArg('--run-id', process.env.LOAD_RUN_ID || 'p52_live_01')).trim();
const targetUrl = readArg('--target-url', process.env.LOAD_TARGET_URL || 'http://127.0.0.1:3100');
const targetEnv = String(readArg('--target-env', process.env.LOAD_TARGET_ENV || 'staging'))
  .trim()
  .toLowerCase();
const profileId = readArg('--profile', process.env.LOAD_PROFILE || 'smoke');
const networkMode = String(readArg('--network-mode', process.env.LOAD_NETWORK_MODE || 'shared_nat_school'))
  .trim()
  .toLowerCase();
const requestedVus = Number(readArg('--vus', process.env.LOAD_MAX_VUS || '10'));
const durationSeconds = Number(readArg('--duration', process.env.LOAD_DURATION_SECONDS || '20'));
const allowStaging =
  readArg('--allow-staging', process.env.ALLOW_STAGING_LOAD_TEST || 'false') === 'true';
const openDecisionsApproved =
  readArg('--open-decisions-approved', process.env.LOAD_OPEN_DECISIONS_APPROVED || 'false') === 'true';
const requireDbLifecycle =
  readArg('--require-db-lifecycle', process.env.LOAD_REQUIRE_DB_LIFECYCLE || 'false') === 'true' ||
  targetEnv === 'staging';
const includeQuestionBankInSeed =
  readArg('--seed-question-bank', process.env.LOAD_SEED_QUESTION_BANK || 'true') === 'true';
const dbUrl = String(
  readArg('--db-url', process.env.STAGING_LOAD_DB_URL || process.env.LOAD_DB_URL || '')
).trim();
const expectedDbName = String(
  readArg('--expected-db-name', process.env.LOAD_EXPECTED_DB_NAME || '')
).trim();
const operator = readArg('--operator', process.env.GITHUB_ACTOR || process.env.USER || 'local-operator');
const triggerSource = readArg(
  '--trigger-source',
  process.env.GITHUB_ACTIONS ? 'workflow_dispatch' : 'cli'
);
const outDir = readArg('--out-dir', path.join(process.cwd(), 'load-tests', 'reports'));

let gitSha = 'unknown';
try {
  gitSha = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
} catch {
  // Ignore when git metadata is unavailable
}

const jiti = createJiti(import.meta.url, {
  alias: {
    '@': process.cwd(),
  },
});

const { runLiveLoadValidation } = await jiti.import(
  path.resolve(process.cwd(), 'load-tests/lib/liveRunner.ts')
);
const { createPsqlDatabaseAdapter } = await jiti.import(
  path.resolve(process.cwd(), 'load-tests/lib/adapters.ts')
);

const controller = new AbortController();
const handleSignal = (sig) => {
  if (!controller.signal.aborted) {
    console.error(`[load:live] Signal ${sig} received; cancelling run and triggering cleanup...`);
    controller.abort(sig);
  }
};
process.on('SIGINT', handleSignal);
process.on('SIGTERM', handleSignal);

let pgAdapter;
if (dbUrl) {
  pgAdapter = createPsqlDatabaseAdapter({
    connectionString: dbUrl,
    ...(expectedDbName ? { expectedDatabaseName: expectedDbName } : {}),
  });
}

const result = await runLiveLoadValidation({
  runId,
  profileId,
  targetEnv,
  targetUrl,
  requestedVus,
  networkMode,
  allowStagingRun: allowStaging,
  openDecisionsApproved,
  requireFullLifecycle: requireDbLifecycle,
  includeQuestionBankInSeed,
  operator,
  triggerSource,
  gitSha,
  durationSeconds,
  outDir,
  abortSignal: controller.signal,
  pgAdapter,
});

process.off('SIGINT', handleSignal);
process.off('SIGTERM', handleSignal);

console.log(
  `[load:live] status=${result.sloEvaluation.overallStatus} executed=${result.executed} cleanup=${result.cleanupStatus} runId=${result.runId} mode=${result.environmentModeLabel} report=${result.jsonReportPath}`
);

const successStatuses = new Set(['PASS', 'PARTIAL_UNMEASURED']);
if (!result.executed || !successStatuses.has(result.sloEvaluation.overallStatus)) {
  process.exit(1);
}
