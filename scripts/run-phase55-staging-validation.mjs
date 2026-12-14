import path from 'node:path';
import { createJiti } from 'jiti';

function readArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : undefined;
}

const webBaseUrl = readArg('--url') || process.env.STAGING_BASE_URL || '';
if (!webBaseUrl) {
  console.error(
    'Usage: node scripts/run-phase55-staging-validation.mjs --url https://staging.example.org [--worker-url ...] [--telemetry-url ...] [--commit-sha <sha>]'
  );
  process.exit(1);
}

const jiti = createJiti(import.meta.url);
const { runPhase55StagingActivationValidation } = jiti(
  path.resolve(process.cwd(), 'src/infrastructure/deployment/stagingActivationSuite.ts')
);

runPhase55StagingActivationValidation({
  webBaseUrl,
  workerBaseUrl: readArg('--worker-url') || process.env.STAGING_WORKER_URL,
  workerAuthBearerToken: process.env.STAGING_WORKER_AUTH_TOKEN,
  telemetryWebhookUrl: readArg('--telemetry-url') || process.env.OBSERVABILITY_WEBHOOK_URL,
  telemetryBearerToken: process.env.OBSERVABILITY_BEARER_TOKEN,
  expectedCommitSha: readArg('--commit-sha') || process.env.GIT_COMMIT_SHA,
  allowLoopbackTestOnly: process.argv.includes('--allow-loopback-test-only'),
})
  .then((result) => {
    console.log(JSON.stringify(result, null, 2));
  })
  .catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
