import path from 'node:path';
import { createJiti } from 'jiti';

const failIfBlocked = process.argv.includes('--fail-if-blocked');
const jiti = createJiti(import.meta.url);
const { evaluatePhase56ActivationReadiness } = jiti(
  path.resolve(process.cwd(), 'src/infrastructure/deployment/phase56Preflight.ts')
);

const result = evaluatePhase56ActivationReadiness({
  repoRoot: process.cwd(),
  hasGcpProjectApproval: process.env.STAGING_GCP_APPROVED === 'true',
  hasSupabaseProjectApproval: process.env.STAGING_SUPABASE_APPROVED === 'true',
  hasBillingBudgetApproval: process.env.STAGING_BUDGET_APPROVED === 'true',
  hasGithubStagingEnvironment: process.env.STAGING_GH_ENV_READY === 'true',
  migrationDbUrlSample: process.env.STAGING_MIGRATION_DB_URL,
  ingestionDbUrlSample: process.env.INGESTION_DATABASE_URL,
});

console.log(JSON.stringify(result, null, 2));

if (failIfBlocked && result.status !== 'READY_FOR_ACTIVATION') {
  process.exit(1);
}
