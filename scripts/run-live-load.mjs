import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';

function readArg(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1]) {
    return process.argv[idx + 1];
  }
  return fallback;
}

const policyPath = path.join(process.cwd(), 'load-tests', 'config', 'approved-targets.json');
const targetPolicy = JSON.parse(readFileSync(policyPath, 'utf8'));

const runId = String(readArg('--run-id', process.env.LOAD_RUN_ID || 'p52_live_01')).trim();
const targetUrl = readArg('--target-url', process.env.LOAD_TARGET_URL || 'http://127.0.0.1:3100');
const targetEnv = String(readArg('--target-env', process.env.LOAD_TARGET_ENV || 'staging')).trim().toLowerCase();
const profileId = readArg('--profile', process.env.LOAD_PROFILE || 'smoke');
const networkMode = String(readArg('--network-mode', process.env.LOAD_NETWORK_MODE || 'shared_nat_school'))
  .trim()
  .toLowerCase();
const maxVus = Number(readArg('--vus', process.env.LOAD_MAX_VUS || '10'));
const durationSeconds = Number(readArg('--duration', process.env.LOAD_DURATION_SECONDS || '20'));
const allowStaging =
  readArg('--allow-staging', process.env.ALLOW_STAGING_LOAD_TEST || 'false') === 'true';
const operator = readArg('--operator', process.env.GITHUB_ACTOR || process.env.USER || 'local-operator');
const outDir = readArg('--out-dir', path.join(process.cwd(), 'load-tests', 'reports'));

if (!/^[a-z0-9][a-z0-9_-]{1,18}[a-z0-9]$/.test(runId) || /(__|--)/.test(runId)) {
  throw new Error(
    `Invalid --run-id "${runId}": expected 3-20 lowercase [a-z0-9_-] chars without repeated separators.`
  );
}
if (targetEnv === 'production' || targetEnv === 'prod') {
  throw new Error('Load tests are strictly prohibited from targeting production environments.');
}
if (targetEnv !== 'local' && targetEnv !== 'ci_ephemeral' && targetEnv !== 'staging') {
  throw new Error(`Unsupported targetEnv "${targetEnv}".`);
}
if (networkMode !== 'shared_nat_school' && networkMode !== 'distributed_clients') {
  throw new Error(`Unsupported networkMode "${networkMode}".`);
}
if (!['smoke', 'baseline_100', 'mvp_acceptance_500'].includes(profileId)) {
  throw new Error(`Unsupported Phase 5.2 profile "${profileId}".`);
}
if (!Number.isInteger(maxVus) || maxVus < 1 || maxVus > 500) {
  throw new Error(`maxVus must be 1..500 (received ${maxVus}).`);
}
if (!Number.isInteger(durationSeconds) || durationSeconds < 5 || durationSeconds > 900) {
  throw new Error(`durationSeconds must be 5..900 (received ${durationSeconds}).`);
}

const parsed = new URL(targetUrl.trim());
if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
  throw new Error(`Unsupported protocol ${parsed.protocol}`);
}
if (parsed.username || parsed.password) {
  throw new Error('Target URL must not contain credentials.');
}
for (const pat of targetPolicy.protectedProductionPatterns) {
  if (new RegExp(pat, 'i').test(parsed.hostname)) {
    throw new Error(`Protected production hostname rejected: ${parsed.hostname}`);
  }
}

let gitSha = 'unknown';
try {
  gitSha = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
} catch {
  // Ignore when git is unavailable
}

mkdirSync(outDir, { recursive: true });

const approvedStagingOrigins = (targetPolicy.approvedStagingTargets || []).map((t) =>
  String(t.origin || '').trim().replace(/\/+$/, '')
);

const blockers = [];
if (targetEnv === 'staging') {
  if (!allowStaging) blockers.push('ALLOW_STAGING_LOAD_TEST_FALSE');
  if (!approvedStagingOrigins.includes(parsed.origin)) {
    blockers.push('OD-TEST-02', 'OD-ARCH-01', 'OD-TEST-01', 'OD-PRD-01');
  }
}

if (targetEnv !== 'staging' && !targetPolicy.approvedLocalOrigins.includes(parsed.origin)) {
  throw new Error(`Target origin "${parsed.origin}" is not in approvedLocalOrigins.`);
}

if (blockers.length > 0) {
  const blockedArtifact = {
    runId,
    generatedAtIso: new Date().toISOString(),
    gitSha,
    operator,
    profileId,
    networkMode,
    targetEnv,
    targetOrigin: parsed.origin,
    executed: false,
    overallStatus: 'BLOCKED',
    blockers,
    cleanupVerified: true,
    reason: 'Staging execution failed closed because no approved staging target is configured in load-tests/config/approved-targets.json (OD-TEST-02 / OD-ARCH-01 / OD-TEST-01 open).',
  };
  writeFileSync(
    path.join(outDir, `load-validation-${runId}.json`),
    JSON.stringify(blockedArtifact, null, 2),
    'utf8'
  );
  writeFileSync(
    path.join(outDir, `load-validation-${runId}.md`),
    [
      `# Live Load Validation Report (${runId})`,
      '',
      `- **Overall Status:** \`BLOCKED\``,
      `- **Executed:** \`false\``,
      `- **Profile:** \`${profileId}\``,
      `- **Target Origin:** \`${parsed.origin}\` (\`env=${targetEnv}\`)`,
      `- **Operator:** \`${operator}\``,
      `- **Blockers:** ${blockers.join(', ')}`,
    ].join('\n'),
    'utf8'
  );
  console.log(`[load:live] BLOCKED runId=${runId} blockers=${blockers.join(',')}`);
  process.exit(0);
}

console.log(
  `[load:live] Preflight ready runId=${runId} target=${parsed.origin} profile=${profileId} mode=${networkMode}; execute live HTTP harness or k6 with verified seed/cleanup hooks.`
);
