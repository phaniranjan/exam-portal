import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const workflowsDir = path.join(repoRoot, '.github/workflows');
const prWorkflowPath = path.join(workflowsDir, 'pr-validation.yml');
const postMergeWorkflowPath = path.join(workflowsDir, 'post-merge-regression.yml');
const nightlyWorkflowPath = path.join(workflowsDir, 'nightly-quality.yml');
const legacyCiPath = path.join(workflowsDir, 'ci.yml');
const pgScriptPath = path.join(repoRoot, 'scripts/ci-postgres-integration.sh');

function extractExecutedShellTargets(scriptContent: string): {
  psqlFiles: Set<string>;
  bashScripts: Set<string>;
} {
  // Strip comment lines first so commented-out paths never count as executed.
  const withoutComments = scriptContent
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join('\n')
    .replace(/\\\r?\n/g, ' ');

  const psqlFiles = new Set<string>();
  const bashScripts = new Set<string>();

  for (const statement of withoutComments.split(/\r?\n|;/)) {
    const trimmed = statement.trim();
    if (!trimmed) continue;

    if (/\bpsql\b/.test(trimmed)) {
      const fMatches = trimmed.matchAll(/(?:^|\s)-f\s+([^\s"'\\]+|"[^"]+"|'[^']+')/g);
      for (const m of fMatches) {
        psqlFiles.add(m[1]!.replace(/^["']|["']$/g, ''));
      }
    }

    const bashMatch = trimmed.match(/(?:^|\s)bash\s+([^\s"'\\]+|"[^"]+"|'[^']+')/);
    if (bashMatch) {
      bashScripts.add(bashMatch[1]!.replace(/^["']|["']$/g, ''));
    }
  }

  return { psqlFiles, bashScripts };
}

describe('PR #32 CI pipeline architecture & complete coverage contract (TDD)', () => {
  it('replaces monolithic ci.yml with pr-validation, post-merge-regression, and nightly-quality workflows', () => {
    expect(existsSync(legacyCiPath)).toBe(false);
    expect(existsSync(prWorkflowPath)).toBe(true);
    expect(existsSync(postMergeWorkflowPath)).toBe(true);
    expect(existsSync(nightlyWorkflowPath)).toBe(true);
    expect(existsSync(pgScriptPath)).toBe(true);
  });

  it('enforces least-privilege permissions, concurrency cancellation, no secrets on PRs, and no path filters', () => {
    const prYml = readFileSync(prWorkflowPath, 'utf8');
    const postYml = readFileSync(postMergeWorkflowPath, 'utf8');
    const nightlyYml = readFileSync(nightlyWorkflowPath, 'utf8');

    for (const yml of [prYml, postYml, nightlyYml]) {
      expect(yml).toMatch(/permissions:\s*\n\s+contents:\s*read/);
      expect(yml).toMatch(/concurrency:/);
      expect(yml).not.toMatch(/paths-ignore:|^\s+paths:/m);
      expect(yml).not.toMatch(/vercel|netlify|gh-pages|git push --force/i);
    }

    // PR validation triggers on pull_request -> main, cancels superseded runs, uses zero secrets
    expect(prYml).toMatch(/pull_request:\s*\n\s+branches:\s*\n\s+-\s*main/);
    expect(prYml).toMatch(/cancel-in-progress:\s*true/);
    expect(prYml).not.toMatch(/\$\{\{\s*secrets\./);

    // Post-merge triggers on push -> main and preserves regression completion
    expect(postYml).toMatch(/push:\s*\n\s+branches:\s*\n\s+-\s*main/);
    expect(postYml).toMatch(/cancel-in-progress:\s*false/);

    // Nightly triggers on both schedule and workflow_dispatch
    expect(nightlyYml).toMatch(/schedule:\s*\n\s+-\s*cron:/);
    expect(nightlyYml).toMatch(/workflow_dispatch:/);
  });

  it('configures all 6 independent PR jobs, pip/npm caching, smoke tests, and anti-skip branch-protection gate', () => {
    const prYml = readFileSync(prWorkflowPath, 'utf8');

    expect(prYml).toMatch(/name:\s*Static Checks/);
    expect(prYml).toMatch(/npm run typecheck/);
    expect(prYml).toMatch(/npm run lint/);

    expect(prYml).toMatch(/name:\s*Unit Tests/);
    expect(prYml).toMatch(/npm run test:run/);

    expect(prYml).toMatch(/name:\s*Build and Security/);
    expect(prYml).toMatch(/npm run build/);
    expect(prYml).toMatch(/npm run verify:bundle/);
    expect(prYml).toMatch(/@node-rs\/argon2/);

    expect(prYml).toMatch(/name:\s*PostgreSQL Migration & RLS Integration/);
    expect(prYml).toMatch(/image:\s*postgres:16/);
    expect(prYml).toMatch(/bash scripts\/ci-postgres-integration\.sh/);

    expect(prYml).toMatch(/name:\s*Python Ingestion Worker Tests/);
    expect(prYml).toMatch(/python-version:\s*"3\.12"/);
    expect(prYml).toMatch(/cache:\s*"pip"/);
    expect(prYml).toMatch(/cache-dependency-path:\s*"ingestion\/requirements\.txt"/);
    expect(prYml).toMatch(/pytest -v/);

    expect(prYml).toMatch(/name:\s*Critical Browser Smoke Tests/);
    expect(prYml).toMatch(/npx playwright install --with-deps chromium/);
    expect(prYml).toMatch(/npm run test:e2e:smoke/);

    // Rollup required check preserves branch protection without skipped-job bypass
    expect(prYml).toMatch(/name:\s*Typecheck, Lint, Test, and Build/);
    expect(prYml).toMatch(
      /needs:\s*\[static-checks,\s*unit-tests,\s*build-and-security,\s*browser-smoke-tests\]/
    );
    expect(prYml).toMatch(/if:\s*\$\{\{\s*always\(\)\s*\}\}/);
    expect(prYml).toMatch(/!= "success"/);
  });

  it('runs full Playwright E2E/axe suite and representative prod + full dependency audits in post-merge and nightly workflows', () => {
    const postYml = readFileSync(postMergeWorkflowPath, 'utf8');
    const nightlyYml = readFileSync(nightlyWorkflowPath, 'utf8');

    for (const yml of [postYml, nightlyYml]) {
      expect(yml).toMatch(/npm run build/);
      expect(yml).toMatch(/npx playwright install --with-deps chromium/);
      expect(yml).toMatch(/npm run test:e2e\b/);
      expect(yml).not.toMatch(/test:e2e:smoke|--grep @smoke/);
      expect(yml).toMatch(/actions\/upload-artifact@v4/);
      expect(yml).toMatch(/playwright-report/);
      expect(yml).toMatch(/test-results/);
    }

    expect(nightlyYml).toMatch(/bash scripts\/ci-postgres-integration\.sh/);
    expect(nightlyYml).toMatch(/pytest -v/);
    expect(nightlyYml).toMatch(/npm audit --omit=dev --audit-level=high/);
    expect(nightlyYml).toMatch(/npm audit --audit-level=high/);
    expect(nightlyYml).toMatch(/nightly-npm-audit-report/);
  });

  it('verifies shell syntax, exact migration/rollback parity, actual executed psql/bash commands, and E2E smoke subset', () => {
    // Validate shell script syntax directly via bash -n
    execFileSync('bash', ['-n', pgScriptPath]);

    // Ensure commented-out invocations are ignored by the parser
    const commentCheck = extractExecutedShellTargets(
      '# psql -f supabase/migrations/999_fake.sql\n# bash tests/db/fake.sh\n'
    );
    expect(commentCheck.psqlFiles.size).toBe(0);
    expect(commentCheck.bashScripts.size).toBe(0);

    const pgScript = readFileSync(pgScriptPath, 'utf8');
    const { psqlFiles, bashScripts } = extractExecutedShellTargets(pgScript);

    const migrations = readdirSync(path.join(repoRoot, 'supabase/migrations'))
      .filter((f) => f.endsWith('.sql'))
      .sort();
    const rollbacks = readdirSync(path.join(repoRoot, 'supabase/rollbacks'))
      .filter((f) => f.endsWith('.sql'))
      .sort();

    // Every migration 002+ must have an exact matching rollback file and vice versa
    const migrationNumbersForRollback = migrations
      .map((f) => f.match(/^(\d+)_/)?.[1])
      .filter((n): n is string => Boolean(n) && n !== '001');
    const rollbackNumbers = rollbacks.map((f) => f.match(/^(\d+)_/)?.[1]).filter(Boolean);
    expect(rollbackNumbers).toEqual(migrationNumbersForRollback);

    for (const file of migrations) {
      expect(psqlFiles.has(`supabase/migrations/${file}`)).toBe(true);
    }

    for (const file of rollbacks) {
      expect(psqlFiles.has(`supabase/rollbacks/${file}`)).toBe(true);
    }

    const dbSqlTests = readdirSync(path.join(repoRoot, 'tests/db')).filter(
      (f) => f.endsWith('_postgres_integration.sql') || (f.startsWith('test_') && f.endsWith('.sql'))
    );
    for (const file of dbSqlTests) {
      expect(psqlFiles.has(`tests/db/${file}`)).toBe(true);
    }

    const dbShellTests = readdirSync(path.join(repoRoot, 'tests/db')).filter(
      (f) => f.startsWith('test_') && f.endsWith('.sh')
    );
    for (const file of dbShellTests) {
      expect(bashScripts.has(`tests/db/${file}`)).toBe(true);
    }

    // Smoke suite must be a strict subset of the full E2E suite
    const e2eDir = path.join(repoRoot, 'e2e');
    const e2eFiles = readdirSync(e2eDir).filter((f) => f.endsWith('.spec.ts'));
    let totalTests = 0;
    let smokeAnnotatedTests = 0;
    for (const file of e2eFiles) {
      const content = readFileSync(path.join(e2eDir, file), 'utf8');
      totalTests += (content.match(/\btest\(/g) ?? []).length;
      smokeAnnotatedTests += (content.match(/@smoke/g) ?? []).length;
    }

    expect(totalTests).toBeGreaterThanOrEqual(6);
    expect(smokeAnnotatedTests).toBeGreaterThanOrEqual(2);
    expect(smokeAnnotatedTests).toBeLessThan(totalTests);
  });
});
