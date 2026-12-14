import { mkdirSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';

function readArg(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1]) {
    return process.argv[idx + 1];
  }
  return fallback;
}

const targetUrl = readArg('--target-url', process.env.LOAD_TARGET_URL || 'http://127.0.0.1:3100');
const targetEnv = String(readArg('--target-env', process.env.LOAD_TARGET_ENV || 'local')).trim().toLowerCase();
const profileId = readArg('--profile', process.env.LOAD_PROFILE || 'smoke');
const maxVus = Number(readArg('--vus', process.env.LOAD_MAX_VUS || '10'));
const durationSeconds = Number(readArg('--duration', process.env.LOAD_DURATION_SECONDS || '20'));
const allowStaging =
  readArg('--allow-staging', process.env.ALLOW_STAGING_LOAD_TEST || 'false') === 'true';
const outDir = readArg('--out-dir', path.join(process.cwd(), 'load-tests', 'reports'));

if (targetEnv === 'production' || targetEnv === 'prod') {
  throw new Error('Load tests are strictly prohibited from targeting production environments.');
}
if (targetEnv !== 'local' && targetEnv !== 'ci_ephemeral' && targetEnv !== 'staging') {
  throw new Error(`Unsupported targetEnv "${targetEnv}".`);
}
const parsed = new URL(targetUrl.trim());
if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
  throw new Error(`Unsupported protocol ${parsed.protocol}`);
}
if (parsed.username || parsed.password) {
  throw new Error('Target URL must not contain credentials.');
}
if (/(^|\.)prod(\.|$)|(^|\.)production(\.|$)|^exam-portal\.vercel\.app$/i.test(parsed.hostname)) {
  throw new Error(`Protected production hostname rejected: ${parsed.hostname}`);
}
if (targetEnv === 'staging' && !allowStaging) {
  throw new Error('Staging target requires ALLOW_STAGING_LOAD_TEST=true.');
}
if (!['smoke', 'baseline_100', 'mvp_acceptance_500'].includes(profileId)) {
  throw new Error(`Unsupported Phase 5.1 profile "${profileId}".`);
}
if (!Number.isInteger(maxVus) || maxVus < 1 || maxVus > 500) {
  throw new Error(`maxVus must be 1..500 (received ${maxVus}).`);
}
if (!Number.isInteger(durationSeconds) || durationSeconds < 5 || durationSeconds > 900) {
  throw new Error(`durationSeconds must be 5..900 (received ${durationSeconds}).`);
}

let gitSha = 'unknown';
try {
  gitSha = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
} catch {
  // Ignore when git is unavailable
}

let k6Installed = false;
try {
  execSync('command -v k6', { stdio: 'ignore' });
  k6Installed = true;
} catch {
  k6Installed = false;
}

mkdirSync(outDir, { recursive: true });

const readinessArtifact = {
  generatedAtIso: new Date().toISOString(),
  gitSha,
  nodeVersion: process.version,
  profileId,
  targetEnv,
  targetOrigin: parsed.origin,
  maxVus,
  durationSeconds,
  k6Installed,
  openDecisionBlockers: ['OD-ARCH-01 / ADR-008', 'OD-TEST-01', 'OD-TEST-02', 'OD-ARCH-02'],
};

writeFileSync(
  path.join(outDir, 'load-readiness-check.json'),
  JSON.stringify(readinessArtifact, null, 2),
  'utf8'
);

const markdownSummary = [
  `# Load Test Preflight Summary (${profileId})`,
  '',
  `- **Git SHA:** \`${gitSha}\``,
  `- **Target Origin:** \`${parsed.origin}\` (\`env=${targetEnv}\`)`,
  `- **Bounded Parameters:** \`maxVus=${maxVus}\`, \`durationSeconds=${durationSeconds}\``,
  `- **k6 Binary Installed:** \`${k6Installed}\``,
  `- **Live Load Execution:** \`false\` (pending OD-TEST-01, OD-TEST-02, OD-ARCH-01)`,
  '',
  'Run `tests/integration/loadHarnessSimulation.test.ts` via `npm run test:load:smoke` for deterministic in-process Next.js route handler concurrency verification.',
].join('\n');

writeFileSync(path.join(outDir, 'load-readiness-summary.md'), markdownSummary, 'utf8');
console.log(`[load:smoke] Validated target=${parsed.origin} profile=${profileId} k6Installed=${k6Installed}`);
