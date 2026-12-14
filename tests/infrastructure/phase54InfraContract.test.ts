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
    const migTestPath = path.join(repoRoot, 'tests/db/test_phase5_4_migrations_and_config.sh');
    expect(existsSync(migScriptPath)).toBe(true);
    expect(existsSync(migTestPath)).toBe(true);

    execFileSync('bash', ['-n', migScriptPath], { stdio: 'pipe' });
    execFileSync('bash', ['-n', migTestPath], { stdio: 'pipe' });

    const migScript = readFileSync(migScriptPath, 'utf8');
    expect(migScript).toContain('schema_migrations');
    expect(migScript).toContain('ON_ERROR_STOP=1');
    expect(migScript).toMatch(/prod|production/);
  });

  it('configures manual staging CI/CD deployment with production blocks, commit SHA traceability, and verification', () => {
    const deployYmlPath = path.join(repoRoot, '.github/workflows/deploy-staging.yml');
    expect(existsSync(deployYmlPath)).toBe(true);
    const deployYml = readFileSync(deployYmlPath, 'utf8');

    expect(deployYml).toMatch(/workflow_dispatch:/);
    expect(deployYml).not.toMatch(/^\s+push:/m);
    expect(deployYml).toContain('environment: staging');
    expect(deployYml).toContain('scripts/validate-staging-env.mjs');
    expect(deployYml).toContain('scripts/apply-staging-migrations.sh');
    expect(deployYml).toContain('scripts/verify-deployed-staging.mjs');
    expect(deployYml).toContain('GIT_COMMIT_SHA');
    expect(deployYml).toMatch(/Refusing.*production/i);
  });
});
