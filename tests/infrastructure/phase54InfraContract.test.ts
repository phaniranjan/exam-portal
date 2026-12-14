import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();

describe('Phase 5.4 staging provisioning, containers, migrations & CI/CD contracts (TDD)', () => {
  it('defines portable non-root multi-stage Dockerfiles and reproducible staging compose without hardcoded secrets', () => {
    const webDockerfile = readFileSync(path.join(repoRoot, 'Dockerfile'), 'utf8');
    expect(webDockerfile).toContain('NEXT_OUTPUT_MODE=standalone');
    expect(webDockerfile).toContain('npm run verify:bundle');
    expect(webDockerfile).toContain('USER nextjs');
    expect(webDockerfile).toContain('/api/health');

    const workerDockerfile = readFileSync(path.join(repoRoot, 'ingestion/Dockerfile'), 'utf8');
    expect(workerDockerfile).toContain('poppler-utils');
    expect(workerDockerfile).toContain('USER worker');
    expect(workerDockerfile).toContain('8081');

    const composeYml = readFileSync(
      path.join(repoRoot, 'infra/staging/docker-compose.staging.yml'),
      'utf8'
    );
    expect(composeYml).toContain('ALLOW_UNAUTHENTICATED_DEMO: "false"');
    expect(composeYml).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}|postgres:\/\/postgres:[^$\s]/);

    const stagingEnvExample = readFileSync(path.join(repoRoot, '.env.staging.example'), 'utf8');
    expect(stagingEnvExample).toContain('APP_ENV=staging');
    expect(stagingEnvExample).toContain('EXAM_PORTAL_TRUSTED_PROXY_MODE=none');
    expect(stagingEnvExample).toContain('ALLOW_UNAUTHENTICATED_DEMO=false');
  });

  it('provides a fail-closed controlled migration script and PG16 integration drill with valid shell syntax', () => {
    const migScriptPath = path.join(repoRoot, 'scripts/apply-staging-migrations.sh');
    const migBatchPath = path.join(repoRoot, 'scripts/build-staging-migration-batch.mjs');
    const migTestPath = path.join(repoRoot, 'tests/db/test_phase5_4_migrations_and_config.sh');
    const dbAllowlistPath = path.join(repoRoot, 'infra/staging/approved-db-targets.json');
    expect(existsSync(migScriptPath)).toBe(true);
    expect(existsSync(migBatchPath)).toBe(true);
    expect(existsSync(migTestPath)).toBe(true);
    expect(existsSync(dbAllowlistPath)).toBe(true);

    execFileSync('bash', ['-n', migScriptPath], { stdio: 'pipe' });
    execFileSync('bash', ['-n', migTestPath], { stdio: 'pipe' });

    const migScript = readFileSync(migScriptPath, 'utf8');
    const migBatch = readFileSync(migBatchPath, 'utf8');
    expect(migScript).toContain('schema_migrations');
    expect(migScript).toContain('ON_ERROR_STOP=1');
    expect(migScript).toContain('approved-db-targets.json');
    expect(migScript).toContain('build-staging-migration-batch.mjs');
    expect(migBatch).toContain('pg_try_advisory_lock');
    expect(migBatch).toContain('migrationSqlValidator');
    expect(migScript).toMatch(/prod|production/);

    const dbAllowlist = JSON.parse(readFileSync(dbAllowlistPath, 'utf8')) as {
      approvedStagingDbTargets: unknown[];
    };
    expect(Array.isArray(dbAllowlist.approvedStagingDbTargets)).toBe(true);
    expect(dbAllowlist.approvedStagingDbTargets).toEqual([]);
  });

  it('configures manual staging CI/CD deployment with complete GCP WIF auth, pinned Secret Manager versions, worker port, and verification', () => {
    const deployYmlPath = path.join(repoRoot, '.github/workflows/deploy-staging.yml');
    expect(existsSync(deployYmlPath)).toBe(true);
    const deployYml = readFileSync(deployYmlPath, 'utf8');

    expect(deployYml).toMatch(/workflow_dispatch:/);
    expect(deployYml).not.toMatch(/^\s+push:/m);
    expect(deployYml).toContain('environment: staging');
    expect(deployYml).toContain('google-github-actions/auth@v2');
    expect(deployYml).toContain('google-github-actions/setup-gcloud@v2');
    expect(deployYml).toContain('gcloud auth configure-docker');
    expect(deployYml).toContain('STAGING_GCP_WORKLOAD_IDENTITY_PROVIDER');
    expect(deployYml).toContain('STAGING_GCP_SERVICE_ACCOUNT');
    expect(deployYml).toContain('--port=3000');
    expect(deployYml).toContain('--port=8081');
    expect(deployYml).toContain('--set-secrets');
    expect(deployYml).toContain('--set-env-vars');
    expect(deployYml).not.toContain(':latest');
    expect(deployYml).toContain('STAGING_SECRET_VER_');
    expect(deployYml).toMatch(/\^\[1-9\]\[0-9\]\*\$/);
    expect(deployYml).toContain('scripts/validate-staging-env.mjs');
    expect(deployYml).toContain('scripts/apply-staging-migrations.sh');
    expect(deployYml).toContain('scripts/verify-deployed-staging.mjs');
    expect(deployYml).toContain('GIT_COMMIT_SHA');
    expect(deployYml).toMatch(/Refusing.*production/i);
  });
});
