import path from 'node:path';
import { createJiti } from 'jiti';

function readArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : undefined;
}

const baseUrl = readArg('--url') || process.env.STAGING_BASE_URL || '';
const expectedCommitSha = readArg('--commit-sha') || process.env.GIT_COMMIT_SHA;

if (!baseUrl) {
  console.error(
    'Usage: node scripts/verify-deployed-staging.mjs --url https://staging.example.org [--commit-sha <sha>]'
  );
  process.exit(1);
}

const jiti = createJiti(import.meta.url);
const { verifyDeployedStagingEndpoints } = jiti(
  path.resolve(process.cwd(), 'src/infrastructure/deployment/stagingVerifier.ts')
);

verifyDeployedStagingEndpoints({ baseUrl, expectedCommitSha })
  .then((result) => {
    console.log(JSON.stringify(result, null, 2));
  })
  .catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
