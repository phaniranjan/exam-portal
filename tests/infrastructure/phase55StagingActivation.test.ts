import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { verifyDeployedStagingEndpoints } from '@/src/infrastructure/deployment/stagingVerifier';
import { runPhase55StagingActivationValidation } from '@/src/infrastructure/deployment/stagingActivationSuite';

const repoRoot = process.cwd();

function buildSafeWebServer(overrides: {
  commitSha?: string | null;
  readyStatus?: number;
  readyJson?: Record<string, unknown>;
  healthDelayMs?: number;
  healthExtraJson?: Record<string, unknown>;
  mocksStatus?: number;
  mocksExtraBody?: string;
} = {}) {
  return createServer((req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
    res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('cross-origin-opener-policy', 'same-origin');
    res.setHeader('content-security-policy', "frame-ancestors 'none'");
    res.setHeader('cache-control', 'no-store');

    if (req.url === '/api/health') {
      const send = () => {
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            status: 'ok',
            service: 'exam-portal',
            environment: 'staging',
            commitSha: overrides.commitSha === undefined ? 'abc9876' : overrides.commitSha,
            ...(overrides.healthExtraJson ?? {}),
          })
        );
      };
      if (overrides.healthDelayMs) {
        setTimeout(send, overrides.healthDelayMs);
      } else {
        send();
      }
      return;
    }

    if (req.url === '/api/ready') {
      res.statusCode = overrides.readyStatus ?? 200;
      res.end(
        JSON.stringify(
          overrides.readyJson ?? {
            status: 'ready',
            checks: {
              supabaseConfigured: true,
              serviceRoleConfigured: true,
              studentSessionConfigured: true,
              databaseReachable: true,
            },
          }
        )
      );
      return;
    }

    if (req.url === '/api/submit-test' && req.method === 'POST') {
      res.statusCode = req.headers.origin === 'https://evil.example' ? 403 : 401;
      res.end(JSON.stringify({ error: 'blocked' }));
      return;
    }

    if (req.url === '/api/student/dashboard' || req.url === '/api/admin/dashboard') {
      res.statusCode = 401;
      res.end(JSON.stringify({ error: 'Authentication required.' }));
      return;
    }

    if (req.url === '/api/student/mocks') {
      res.statusCode = overrides.mocksStatus ?? 401;
      res.end(overrides.mocksExtraBody ?? JSON.stringify({ error: 'Authentication required.' }));
      return;
    }

    res.statusCode = 404;
    res.end();
  });
}

function buildSafeWorkerServer(overrides: {
  readyHttpStatus?: number;
  readyPayload?: Record<string, unknown>;
  healthPayload?: Record<string, unknown>;
} = {}) {
  return createServer((req, res) => {
    res.setHeader('cache-control', 'no-store');
    if (req.url === '/health') {
      res.statusCode = 200;
      res.end(
        JSON.stringify(
          overrides.healthPayload ?? {
            status: 'ok',
            ready: true,
            service: 'exam-portal-ingestion-worker',
            commitSha: 'abc9876',
            cyclesCompleted: 3,
            jobsProcessed: 0,
            consecutiveFailures: 0,
            hasError: false,
          }
        )
      );
      return;
    }
    if (req.url === '/ready') {
      res.statusCode = overrides.readyHttpStatus ?? 200;
      res.end(
        JSON.stringify(
          overrides.readyPayload ?? {
            status: 'ok',
            ready: true,
            service: 'exam-portal-ingestion-worker',
            commitSha: 'abc9876',
            cyclesCompleted: 3,
            jobsProcessed: 0,
            consecutiveFailures: 0,
            hasError: false,
          }
        )
      );
      return;
    }
    res.statusCode = 404;
    res.end();
  });
}

async function listen(srv: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  return (srv.address() as { port: number }).port;
}

async function closeServer(srv: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve, reject) => srv.close((err) => (err ? reject(err) : resolve())));
}

describe('Phase 5.5 cloud staging provisioning & activation validation (TDD)', () => {
  it('defines secret-free staging inventory & approved service targets allowlist', () => {
    const invPath = path.join(repoRoot, 'infra/staging/staging-inventory.json');
    const svcPolicyPath = path.join(repoRoot, 'infra/staging/approved-service-targets.json');
    expect(existsSync(invPath)).toBe(true);
    expect(existsSync(svcPolicyPath)).toBe(true);

    const inv = JSON.parse(readFileSync(invPath, 'utf8')) as {
      resources: Array<{ resourceName: string; region: string; status: string; cleanupProcedure: string }>;
    };
    expect(inv.resources.length).toBeGreaterThanOrEqual(6);
    for (const r of inv.resources) {
      expect(['asia-south1', 'ap-south-1']).toContain(r.region);
      expect(['BLOCKED', 'NOT_APPROVED']).toContain(r.status);
    }

    const svcPolicy = JSON.parse(readFileSync(svcPolicyPath, 'utf8')) as {
      approvedWorkerTargets: unknown[];
      approvedTelemetryTargets: unknown[];
      protectedTargetPatterns: string[];
    };
    expect(svcPolicy.approvedWorkerTargets).toEqual([]);
    expect(svcPolicy.approvedTelemetryTargets).toEqual([]);
    expect(svcPolicy.protectedTargetPatterns.length).toBeGreaterThan(0);
  });

  it('provision-staging.sh avoids eval, enforces region & prod guards, binds exact WIF repo+staging principal, and verifies idempotency & errors via mock gcloud', () => {
    const scriptPath = path.join(repoRoot, 'infra/gcp/provision-staging.sh');
    execFileSync('bash', ['-n', scriptPath], { stdio: 'pipe' });

    const scriptSrc = readFileSync(scriptPath, 'utf8');
    expect(scriptSrc).not.toMatch(/^\s*eval\b/m);
    expect(scriptSrc).toContain('roles/iam.workloadIdentityUser');
    expect(scriptSrc).toContain('assertion.environment==\'staging\'');
    expect(scriptSrc).toContain('attribute.repo_env');
    // Least-privilege separation: web & worker have distinct secret bindings; deployer scoped on AR repo + runtime SAs
    expect(scriptSrc).toContain('exam-portal-staging-deployer');
    expect(scriptSrc).toContain('exam-portal-staging-web-rt');
    expect(scriptSrc).toContain('exam-portal-staging-worker-rt');
    expect(scriptSrc).toContain('gcloud artifacts repositories add-iam-policy-binding');
    expect(scriptSrc).not.toMatch(/projects add-iam-policy-binding.*roles\/artifactregistry\.writer/);
    expect(scriptSrc).not.toMatch(/projects add-iam-policy-binding.*roles\/secretmanager/);
    expect(scriptSrc).not.toContain('principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${WIF_POOL}/*');

    // Rejects production project ID and unapproved region
    expect(() =>
      execFileSync('bash', [scriptPath, '--dry-run', '--project-id', 'exam-portal-prod-1', '--github-repo', 'phaniranjan/exam-portal'], {
        stdio: 'pipe',
      })
    ).toThrow();
    expect(() =>
      execFileSync(
        'bash',
        [scriptPath, '--dry-run', '--project-id', 'exam-portal-stg-01', '--region', 'us-central1', '--github-repo', 'phaniranjan/exam-portal'],
        { stdio: 'pipe' }
      )
    ).toThrow();

    // Test retry idempotency, permission error failure (Case 12 & 13), and WIF attribute validation with mock gcloud
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'p55-gcloud-'));
    try {
      const stateFile = path.join(tmpDir, 'gcloud_state.txt');
      const mockGcloud = path.join(tmpDir, 'gcloud');
      writeFileSync(
        mockGcloud,
        `#!/usr/bin/env bash
set -euo pipefail
STATE="${stateFile}"
CMD="$*"
if [ "\${MOCK_GCLOUD_MODE:-ok}" = "perm_denied" ] && [[ "$CMD" == *"artifacts repositories describe"* ]]; then
  echo "ERROR: (gcloud.artifacts.repositories.describe) PERMISSION_DENIED: Caller does not have permission" >&2
  exit 1
fi
if [ "\${MOCK_GCLOUD_MODE:-ok}" = "bad_wif" ] && [[ "$CMD" == *"providers describe"* ]]; then
  echo '{"state":"ACTIVE","oidc":{"issuerUri":"https://token.actions.githubusercontent.com"},"attributeCondition":"assertion.repository==\\u0027other/repo\\u0027","attributeMapping":{"google.subject":"assertion.sub","attribute.repository":"assertion.repository","attribute.environment":"assertion.environment","attribute.repo_env":"assertion.repository+\\u0027:\\u0027+assertion.environment"}}'
  exit 0
fi
if [ "\${MOCK_GCLOUD_MODE:-ok}" = "wif_wrong_issuer" ] && [[ "$CMD" == *"providers describe"* ]]; then
  echo '{"state":"ACTIVE","oidc":{"issuerUri":"https://evil-oidc.example.com"},"attributeCondition":"assertion.repository==\\u0027phaniranjan/exam-portal\\u0027 && assertion.environment==\\u0027staging\\u0027","attributeMapping":{"google.subject":"assertion.sub","attribute.repository":"assertion.repository","attribute.environment":"assertion.environment","attribute.repo_env":"assertion.repository+\\u0027:\\u0027+assertion.environment"}}'
  exit 0
fi
if [ "\${MOCK_GCLOUD_MODE:-ok}" = "wif_missing_repo_env" ] && [[ "$CMD" == *"providers describe"* ]]; then
  echo '{"state":"ACTIVE","oidc":{"issuerUri":"https://token.actions.githubusercontent.com"},"attributeCondition":"assertion.repository==\\u0027phaniranjan/exam-portal\\u0027 && assertion.environment==\\u0027staging\\u0027","attributeMapping":{"google.subject":"assertion.sub","attribute.repository":"assertion.repository","attribute.environment":"assertion.environment"}}'
  exit 0
fi
if [ "\${MOCK_GCLOUD_MODE:-ok}" = "wif_bad_repo_mapping" ] && [[ "$CMD" == *"providers describe"* ]]; then
  echo '{"state":"ACTIVE","oidc":{"issuerUri":"https://token.actions.githubusercontent.com"},"attributeCondition":"assertion.repository==\\u0027phaniranjan/exam-portal\\u0027 && assertion.environment==\\u0027staging\\u0027","attributeMapping":{"google.subject":"assertion.sub","attribute.repository":"assertion.actor","attribute.environment":"assertion.environment","attribute.repo_env":"assertion.repository+\\u0027:\\u0027+assertion.environment"}}'
  exit 0
fi
if [ "\${MOCK_GCLOUD_MODE:-ok}" = "wif_broad_substring" ] && [[ "$CMD" == *"providers describe"* ]]; then
  echo '{"state":"ACTIVE","oidc":{"issuerUri":"https://token.actions.githubusercontent.com"},"attributeCondition":"assertion.repository==\\u0027phaniranjan/exam-portal\\u0027 && assertion.environment==\\u0027staging\\u0027 || assertion.repository==\\u0027evil/repo\\u0027","attributeMapping":{"google.subject":"assertion.sub","attribute.repository":"assertion.repository","attribute.environment":"assertion.environment","attribute.repo_env":"assertion.repository+\\u0027:\\u0027+assertion.environment"}}'
  exit 0
fi
if [ "\${MOCK_GCLOUD_MODE:-ok}" = "wif_inactive" ] && [[ "$CMD" == *"providers describe"* ]]; then
  echo '{"state":"DISABLED","oidc":{"issuerUri":"https://token.actions.githubusercontent.com"},"attributeCondition":"assertion.repository==\\u0027phaniranjan/exam-portal\\u0027 && assertion.environment==\\u0027staging\\u0027","attributeMapping":{"google.subject":"assertion.sub","attribute.repository":"assertion.repository","attribute.environment":"assertion.environment","attribute.repo_env":"assertion.repository+\\u0027:\\u0027+assertion.environment"}}'
  exit 0
fi
if [[ "$CMD" == "projects describe "* ]]; then
  echo "123456789012"
  exit 0
fi
if [[ "$CMD" == *"artifacts repositories describe"* ]]; then
  if grep -qxF "ar_created" "$STATE" 2>/dev/null; then
    echo "DOCKER"
    exit 0
  fi
  echo "NOT_FOUND: repository not found" >&2
  exit 1
fi
if [[ "$CMD" == *"artifacts repositories create"* ]]; then
  echo "ar_created" >> "$STATE"
  exit 0
fi
if [[ "$CMD" == *"iam service-accounts describe "* ]]; then
  SA="$(printf '%s' "$CMD" | awk '{print $4}')"
  if grep -qxF "sa_\${SA}" "$STATE" 2>/dev/null; then
    exit 0
  fi
  echo "NOT_FOUND: service account does not exist" >&2
  exit 1
fi
if [[ "$CMD" == *"iam service-accounts create "* ]]; then
  echo "sa_$(printf '%s' "$CMD" | awk '{print $4}')@exam-portal-stg-01.iam.gserviceaccount.com" >> "$STATE"
  exit 0
fi
if [[ "$CMD" == *"workload-identity-pools describe "* ]]; then
  if grep -qxF "wif_pool" "$STATE" 2>/dev/null; then
    echo "ACTIVE"
    exit 0
  fi
  echo "NOT_FOUND: pool not found" >&2
  exit 1
fi
if [[ "$CMD" == *"workload-identity-pools create "* ]]; then
  echo "wif_pool" >> "$STATE"
  exit 0
fi
if [[ "$CMD" == *"providers describe "* ]]; then
  if grep -qxF "wif_provider" "$STATE" 2>/dev/null; then
    echo '{"state":"ACTIVE","oidc":{"issuerUri":"https://token.actions.githubusercontent.com"},"attributeCondition":"assertion.repository==\\u0027phaniranjan/exam-portal\\u0027 && assertion.environment==\\u0027staging\\u0027","attributeMapping":{"google.subject":"assertion.sub","attribute.repository":"assertion.repository","attribute.environment":"assertion.environment","attribute.repo_env":"assertion.repository+\\u0027:\\u0027+assertion.environment"}}'
    exit 0
  fi
  echo "NOT_FOUND: provider not found" >&2
  exit 1
fi
if [[ "$CMD" == *"run services describe "* ]]; then
  echo "NOT_FOUND: Cloud Run service not yet created" >&2
  exit 1
fi
if [[ "$CMD" == *"providers create-oidc "* ]]; then
  echo "wif_provider" >> "$STATE"
  exit 0
fi
if [[ "$CMD" == *"secrets describe "* ]]; then
  SEC="$(printf '%s' "$CMD" | awk '{print $3}')"
  if grep -qxF "sec_\${SEC}" "$STATE" 2>/dev/null; then
    exit 0
  fi
  echo "NOT_FOUND: secret not found" >&2
  exit 1
fi
if [[ "$CMD" == *"secrets create "* ]]; then
  SEC="$(printf '%s' "$CMD" | awk '{print $3}')"
  echo "sec_\${SEC}" >> "$STATE"
  exit 0
fi
exit 0
`,
        'utf8'
      );
      chmodSync(mockGcloud, 0o755);

      const mockEnv = { ...process.env, PATH: `${tmpDir}:${process.env.PATH ?? ''}` };

      // Case 12: PERMISSION_DENIED must fail closed immediately (not masked by || true)
      expect(() =>
        execFileSync(
          'bash',
          [scriptPath, '--project-id', 'exam-portal-stg-01', '--github-repo', 'phaniranjan/exam-portal', '--region', 'asia-south1'],
          { env: { ...mockEnv, MOCK_GCLOUD_MODE: 'perm_denied' }, stdio: 'pipe' }
        )
      ).toThrow();

      // Case 13: First run creates all resources; second run verifies existing resources idempotently
      execFileSync(
        'bash',
        [scriptPath, '--project-id', 'exam-portal-stg-01', '--github-repo', 'phaniranjan/exam-portal', '--region', 'asia-south1'],
        { env: mockEnv, stdio: 'pipe' }
      );
      const secondOut = execFileSync(
        'bash',
        [scriptPath, '--project-id', 'exam-portal-stg-01', '--github-repo', 'phaniranjan/exam-portal', '--region', 'asia-south1'],
        { env: mockEnv, encoding: 'utf8' }
      );
      expect(secondOut).toContain('verified');

      // Case 14: Reject wrong issuer, missing repo_env, bad repository mapping, broad/substring condition, inactive state, and wrong --project-number
      for (const badWifMode of [
        'bad_wif',
        'wif_wrong_issuer',
        'wif_missing_repo_env',
        'wif_bad_repo_mapping',
        'wif_broad_substring',
        'wif_inactive',
      ]) {
        expect(() =>
          execFileSync(
            'bash',
            [scriptPath, '--project-id', 'exam-portal-stg-01', '--github-repo', 'phaniranjan/exam-portal', '--region', 'asia-south1'],
            { env: { ...mockEnv, MOCK_GCLOUD_MODE: badWifMode }, stdio: 'pipe' }
          )
        ).toThrow();
      }

      // Reject supplied --project-number mismatch against actual resolved project number
      expect(() =>
        execFileSync(
          'bash',
          [
            scriptPath,
            '--project-id',
            'exam-portal-stg-01',
            '--project-number',
            '999999999999',
            '--github-repo',
            'phaniranjan/exam-portal',
            '--region',
            'asia-south1',
          ],
          { env: mockEnv, stdio: 'pipe' }
        )
      ).toThrow();

      // Accept matching supplied --project-number with valid existing WIF provider
      const retryMatchedOut = execFileSync(
        'bash',
        [
          scriptPath,
          '--project-id',
          'exam-portal-stg-01',
          '--project-number',
          '123456789012',
          '--github-repo',
          'phaniranjan/exam-portal',
          '--region',
          'asia-south1',
        ],
        { env: mockEnv, encoding: 'utf8' }
      );
      expect(retryMatchedOut).toContain('verified');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 20_000);

  it('resolves deployed commit_sha from checked-out git HEAD (never GITHUB_SHA) across branch and explicit SHA refs', () => {
    const workflowPath = path.join(repoRoot, '.github/workflows/deploy-staging.yml');
    const resolveScriptPath = path.join(repoRoot, 'scripts/resolve-deploy-commit.sh');
    expect(existsSync(resolveScriptPath)).toBe(true);
    execFileSync('bash', ['-n', resolveScriptPath], { stdio: 'pipe' });

    const workflowSrc = readFileSync(workflowPath, 'utf8');
    expect(workflowSrc).toContain('scripts/resolve-deploy-commit.sh');
    expect(workflowSrc).not.toMatch(/commit_sha=\$\{?GITHUB_SHA\}?/);
    expect(workflowSrc).not.toMatch(/github\.sha/);
    expect(workflowSrc).toContain('steps.meta.outputs.commit_sha');
    expect(workflowSrc).toContain('steps.meta.outputs.short_sha');
    expect(workflowSrc).toContain('staging-deployment-traceability.json');
    expect(workflowSrc).toContain('actions/upload-artifact@v4');

    const tmpGitDir = mkdtempSync(path.join(os.tmpdir(), 'p55-gitsha-'));
    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: tmpGitDir, stdio: 'pipe' });
      execFileSync('git', ['config', 'user.email', 'ci@example.org'], { cwd: tmpGitDir, stdio: 'pipe' });
      execFileSync('git', ['config', 'user.name', 'CI Test'], { cwd: tmpGitDir, stdio: 'pipe' });

      writeFileSync(path.join(tmpGitDir, 'file.txt'), 'commit-a\n', 'utf8');
      execFileSync('git', ['add', '.'], { cwd: tmpGitDir, stdio: 'pipe' });
      execFileSync('git', ['commit', '-m', 'commit A'], { cwd: tmpGitDir, stdio: 'pipe' });
      const commitA = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: tmpGitDir, encoding: 'utf8' }).trim();

      execFileSync('git', ['checkout', '-b', 'release-candidate'], { cwd: tmpGitDir, stdio: 'pipe' });
      writeFileSync(path.join(tmpGitDir, 'file.txt'), 'commit-b\n', 'utf8');
      execFileSync('git', ['add', '.'], { cwd: tmpGitDir, stdio: 'pipe' });
      execFileSync('git', ['commit', '-m', 'commit B'], { cwd: tmpGitDir, stdio: 'pipe' });
      const commitB = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: tmpGitDir, encoding: 'utf8' }).trim();

      const fakeWorkflowEventSha = 'f'.repeat(40);
      const ghOutputBranch = path.join(tmpGitDir, 'gh_out_branch.txt');
      execFileSync('bash', [resolveScriptPath, ghOutputBranch], {
        cwd: tmpGitDir,
        env: { ...process.env, GITHUB_SHA: fakeWorkflowEventSha },
        stdio: 'pipe',
      });
      const branchOut = readFileSync(ghOutputBranch, 'utf8');
      expect(branchOut).toContain(`commit_sha=${commitB}`);
      expect(branchOut).toContain(`short_sha=${commitB.slice(0, 7)}`);
      expect(branchOut).not.toContain(fakeWorkflowEventSha);

      // Explicit commit SHA checkout (detached HEAD on commitA)
      execFileSync('git', ['checkout', commitA], { cwd: tmpGitDir, stdio: 'pipe' });
      const ghOutputSha = path.join(tmpGitDir, 'gh_out_sha.txt');
      execFileSync('bash', [resolveScriptPath, ghOutputSha], {
        cwd: tmpGitDir,
        env: { ...process.env, GITHUB_SHA: fakeWorkflowEventSha },
        stdio: 'pipe',
      });
      const shaOut = readFileSync(ghOutputSha, 'utf8');
      expect(shaOut).toContain(`commit_sha=${commitA}`);
      expect(shaOut).toContain(`short_sha=${commitA.slice(0, 7)}`);
      expect(shaOut).not.toContain(commitB);
      expect(shaOut).not.toContain(fakeWorkflowEventSha);
    } finally {
      rmSync(tmpGitDir, { recursive: true, force: true });
    }
  }, 15_000);

  it('binds and verifies private worker roles/run.invoker strictly for deployer on first deploy and repeat runs', async () => {
    const bindScriptPath = path.join(repoRoot, 'scripts/bind-staging-worker-invoker.sh');
    const provisionPath = path.join(repoRoot, 'infra/gcp/provision-staging.sh');
    const workflowPath = path.join(repoRoot, '.github/workflows/deploy-staging.yml');

    expect(existsSync(bindScriptPath)).toBe(true);
    execFileSync('bash', ['-n', bindScriptPath], { stdio: 'pipe' });

    const workflowSrc = readFileSync(workflowPath, 'utf8');
    expect(workflowSrc).toContain('scripts/bind-staging-worker-invoker.sh');
    expect(workflowSrc).toContain('--no-allow-unauthenticated');
    expect(workflowSrc).toContain('gcloud auth print-identity-token --audiences=');

    const provisionSrc = readFileSync(provisionPath, 'utf8');
    expect(provisionSrc).toContain('bind-staging-worker-invoker.sh');

    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'p55-worker-invoker-'));
    const workerServer = buildSafeWorkerServer();
    const workerPort = await listen(workerServer);
    try {
      const stateFile = path.join(tmpDir, 'worker_iam_state.txt');
      const bindCallsFile = path.join(tmpDir, 'bind_calls.log');
      const mockGcloud = path.join(tmpDir, 'gcloud');

      writeFileSync(
        mockGcloud,
        `#!/usr/bin/env bash
set -euo pipefail
CMD="$*"
if [[ "$CMD" == "projects describe "* ]]; then
  echo "123456789012"
  exit 0
fi
if [[ "$CMD" == *"run services describe exam-portal-ingestion-staging"* ]]; then
  if ! grep -qxF "worker_deployed" "${stateFile}" 2>/dev/null; then
    echo "NOT_FOUND: Cloud Run service not found" >&2
    exit 1
  fi
  if [[ "$CMD" == *"serviceAccountName"* ]]; then
    echo "exam-portal-staging-worker-rt@exam-portal-stg-01.iam.gserviceaccount.com"
  else
    echo "https://exam-portal-ingestion-staging-12345.asia-south1.run.app"
  fi
  exit 0
fi
if [[ "$CMD" == *"run services get-iam-policy exam-portal-ingestion-staging"* ]]; then
  MODE="\${MOCK_IAM_MODE:-normal}"
  if [ "$MODE" = "public_invoker" ]; then
    echo '{"bindings":[{"role":"roles/run.invoker","members":["allUsers","serviceAccount:exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com"]}]}'
    exit 0
  fi
  if [ "$MODE" = "verify_missing" ] || [ "$MODE" = "bind_fail" ]; then
    echo '{"bindings":[]}'
    exit 0
  fi
  if grep -qxF "invoker_bound" "${stateFile}" 2>/dev/null; then
    echo '{"bindings":[{"role":"roles/run.invoker","members":["serviceAccount:exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com"]}]}'
  else
    echo '{"bindings":[]}'
  fi
  exit 0
fi
if [[ "$CMD" == *"run services add-iam-policy-binding exam-portal-ingestion-staging"* ]]; then
  if [ "\${MOCK_IAM_MODE:-normal}" = "bind_fail" ]; then
    echo "PERMISSION_DENIED: cannot update IAM policy" >&2
    exit 1
  fi
  echo "$CMD" >> "${bindCallsFile}"
  echo "invoker_bound" >> "${stateFile}"
  exit 0
fi
if [[ "$CMD" == *"artifacts repositories describe"* ]]; then
  if grep -qxF "ar_created" "${stateFile}" 2>/dev/null; then echo "DOCKER"; exit 0; fi
  echo "NOT_FOUND" >&2; exit 1
fi
if [[ "$CMD" == *"artifacts repositories create"* ]]; then echo "ar_created" >> "${stateFile}"; exit 0; fi
if [[ "$CMD" == *"iam service-accounts describe "* ]]; then
  SA="$(printf '%s' "$CMD" | awk '{print $4}')"
  if grep -qxF "sa_\${SA}" "${stateFile}" 2>/dev/null; then exit 0; fi
  echo "NOT_FOUND" >&2; exit 1
fi
if [[ "$CMD" == *"iam service-accounts create "* ]]; then
  echo "sa_$(printf '%s' "$CMD" | awk '{print $4}')@exam-portal-stg-01.iam.gserviceaccount.com" >> "${stateFile}"
  exit 0
fi
if [[ "$CMD" == *"workload-identity-pools describe "* ]]; then
  if grep -qxF "wif_pool" "${stateFile}" 2>/dev/null; then echo "ACTIVE"; exit 0; fi
  echo "NOT_FOUND" >&2; exit 1
fi
if [[ "$CMD" == *"workload-identity-pools create "* ]]; then echo "wif_pool" >> "${stateFile}"; exit 0; fi
if [[ "$CMD" == *"providers describe "* ]]; then
  if grep -qxF "wif_provider" "${stateFile}" 2>/dev/null; then
    echo '{"state":"ACTIVE","oidc":{"issuerUri":"https://token.actions.githubusercontent.com"},"attributeCondition":"assertion.repository==\\u0027phaniranjan/exam-portal\\u0027 && assertion.environment==\\u0027staging\\u0027","attributeMapping":{"google.subject":"assertion.sub","attribute.repository":"assertion.repository","attribute.environment":"assertion.environment","attribute.repo_env":"assertion.repository+\\u0027:\\u0027+assertion.environment"}}'
    exit 0
  fi
  echo "NOT_FOUND" >&2; exit 1
fi
if [[ "$CMD" == *"providers create-oidc "* ]]; then echo "wif_provider" >> "${stateFile}"; exit 0; fi
if [[ "$CMD" == *"secrets describe "* ]]; then
  SEC="$(printf '%s' "$CMD" | awk '{print $3}')"
  if grep -qxF "sec_\${SEC}" "${stateFile}" 2>/dev/null; then exit 0; fi
  echo "NOT_FOUND" >&2; exit 1
fi
if [[ "$CMD" == *"secrets create "* ]]; then
  SEC="$(printf '%s' "$CMD" | awk '{print $3}')"
  echo "sec_\${SEC}" >> "${stateFile}"; exit 0
fi
exit 0
`,
        'utf8'
      );
      chmodSync(mockGcloud, 0o755);

      const envWithMock = { ...process.env, PATH: `${tmpDir}:${process.env.PATH ?? ''}` };

      // 1. First deployment pre-provisioning: worker does NOT exist yet -> succeeds without broad/public grants
      execFileSync(
        'bash',
        [provisionPath, '--project-id', 'exam-portal-stg-01', '--github-repo', 'phaniranjan/exam-portal', '--region', 'asia-south1'],
        { env: envWithMock, stdio: 'pipe' }
      );
      expect(existsSync(bindCallsFile)).toBe(false);

      // 2. Worker deployed -> bind-staging-worker-invoker binds deployer roles/run.invoker and verifies policy
      appendFileSync(stateFile, 'worker_deployed\n', 'utf8');
      const firstBindOut = execFileSync(
        'bash',
        [
          bindScriptPath,
          '--project-id',
          'exam-portal-stg-01',
          '--region',
          'asia-south1',
          '--deployer-sa',
          'exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com',
        ],
        { env: envWithMock, encoding: 'utf8' }
      );
      expect(firstBindOut).toContain('https://exam-portal-ingestion-staging-12345.asia-south1.run.app');
      expect(readFileSync(bindCallsFile, 'utf8').trim().split('\n')).toHaveLength(1);

      // 3. Authenticated probe succeeds with bearer token after binding
      const webSrv = buildSafeWebServer();
      const telSrv = createServer((_req, res) => {
        res.statusCode = 202;
        res.end('ok');
      });
      const [webPort, telPort] = await Promise.all([listen(webSrv), listen(telSrv)]);
      try {
        const probeRes = await runPhase55StagingActivationValidation({
          profile: 'FULL_STAGING',
          webBaseUrl: `http://127.0.0.1:${webPort}`,
          workerBaseUrl: `http://127.0.0.1:${workerPort}`,
          workerAuthBearerToken: 'oidc-identity-token-for-worker',
          telemetryWebhookUrl: `http://127.0.0.1:${telPort}/ingest`,
          expectedCommitSha: 'abc9876',
          allowLoopbackTestOnly: true,
        });
        expect(probeRes.passed).toBe(true);
        expect(probeRes.checks.workerReady).toBe(true);
      } finally {
        await Promise.all([closeServer(webSrv), closeServer(telSrv)]);
      }

      // 4. Repeat deployment is idempotent and does NOT add duplicate bindings
      const repeatOut = execFileSync(
        'bash',
        [
          bindScriptPath,
          '--project-id',
          'exam-portal-stg-01',
          '--region',
          'asia-south1',
          '--deployer-sa',
          'exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com',
        ],
        { env: envWithMock, encoding: 'utf8' }
      );
      expect(repeatOut).toContain('VERIFIED');
      expect(readFileSync(bindCallsFile, 'utf8').trim().split('\n')).toHaveLength(1);

      // 5. Failure to create or verify binding (public allUsers, missing deployer, or bind failure) MUST fail closed
      for (const failMode of ['public_invoker', 'verify_missing', 'bind_fail']) {
        expect(() =>
          execFileSync(
            'bash',
            [
              bindScriptPath,
              '--project-id',
              'exam-portal-stg-01',
              '--region',
              'asia-south1',
              '--deployer-sa',
              'exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com',
            ],
            { env: { ...envWithMock, MOCK_IAM_MODE: failMode }, stdio: 'pipe' }
          )
        ).toThrow();
      }
    } finally {
      await closeServer(workerServer);
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 20_000);

  it('fixes commitShaMatched in stagingVerifier and rejects negative/unapproved web, worker, telemetry, leak, and timeout scenarios', async () => {
    const webOk = buildSafeWebServer();
    const webNoSha = buildSafeWebServer({ commitSha: null });
    const webSlow = buildSafeWebServer({ healthDelayMs: 300 });
    const webLeakyMocks = buildSafeWebServer({
      mocksStatus: 200,
      mocksExtraBody: JSON.stringify({ items: [{ id: '1', correct_option: 'SECRET_ANSWER_LEAK' }] }),
    });
    const workerNotReady = buildSafeWorkerServer({
      readyHttpStatus: 200,
      readyPayload: {
        status: 'ok',
        ready: false,
        service: 'exam-portal-ingestion-worker',
        cyclesCompleted: 1,
        jobsProcessed: 0,
        consecutiveFailures: 1,
        hasError: false,
      },
    });
    const workerLeakyReady = buildSafeWorkerServer({
      readyHttpStatus: 200,
      readyPayload: {
        status: 'ok',
        ready: true,
        service: 'exam-portal-ingestion-worker',
        lastJobId: 'job-secret-99',
        lastErrorDiagnostic: 'secret diagnostic',
      },
    });
    const workerOk = buildSafeWorkerServer();
    const receivedTel: Array<{ auth?: string; body: string }> = [];
    const telOk = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c.toString()));
      req.on('end', () => {
        receivedTel.push({ auth: req.headers.authorization, body });
        res.statusCode = 202;
        res.end('ok');
      });
    });

    const [
      webOkPort,
      webNoShaPort,
      webSlowPort,
      webLeakyPort,
      wNotReadyPort,
      wLeakyPort,
      wOkPort,
      telPort,
    ] = await Promise.all([
      listen(webOk),
      listen(webNoSha),
      listen(webSlow),
      listen(webLeakyMocks),
      listen(workerNotReady),
      listen(workerLeakyReady),
      listen(workerOk),
      listen(telOk),
    ]);

    try {
      // commitShaMatched must be false when expectedCommitSha is omitted
      const noShaVerify = await verifyDeployedStagingEndpoints({
        baseUrl: `http://127.0.0.1:${webOkPort}`,
      });
      expect(noShaVerify.commitShaMatched).toBe(false);

      // 1. Worker /ready returns 200 with ready: false -> must FAIL
      await expect(
        runPhase55StagingActivationValidation({
          profile: 'FULL_STAGING',
          webBaseUrl: `http://127.0.0.1:${webOkPort}`,
          workerBaseUrl: `http://127.0.0.1:${wNotReadyPort}`,
          telemetryWebhookUrl: `http://127.0.0.1:${telPort}/ingest`,
          expectedCommitSha: 'abc9876',
          allowLoopbackTestOnly: true,
        })
      ).rejects.toThrow(/ready.*false|not ready/i);

      // 2. Worker /ready contains disallowed diagnostic fields -> must FAIL
      await expect(
        runPhase55StagingActivationValidation({
          profile: 'FULL_STAGING',
          webBaseUrl: `http://127.0.0.1:${webOkPort}`,
          workerBaseUrl: `http://127.0.0.1:${wLeakyPort}`,
          telemetryWebhookUrl: `http://127.0.0.1:${telPort}/ingest`,
          expectedCommitSha: 'abc9876',
          allowLoopbackTestOnly: true,
        })
      ).rejects.toThrow(/forbidden|disallowed|lastJobId|sensitive/i);

      // 3 & 4. Unapproved remote worker URL & HTTP worker URL (even with allowLoopbackTestOnly: true) -> must FAIL
      await expect(
        runPhase55StagingActivationValidation({
          profile: 'FULL_STAGING',
          webBaseUrl: `http://127.0.0.1:${webOkPort}`,
          workerBaseUrl: 'https://unapproved-worker.run.app',
          telemetryWebhookUrl: `http://127.0.0.1:${telPort}/ingest`,
          expectedCommitSha: 'abc9876',
          allowLoopbackTestOnly: true,
        })
      ).rejects.toThrow(/worker.*allowlist|approved/i);

      await expect(
        runPhase55StagingActivationValidation({
          profile: 'FULL_STAGING',
          webBaseUrl: `http://127.0.0.1:${webOkPort}`,
          workerBaseUrl: 'http://worker.staging.example.org',
          telemetryWebhookUrl: `http://127.0.0.1:${telPort}/ingest`,
          expectedCommitSha: 'abc9876',
          allowLoopbackTestOnly: true,
        })
      ).rejects.toThrow(/https|allowlist|approved/i);

      // 5, 6 & 7. Unapproved telemetry host / HTTP telemetry URL must fail BEFORE sending bearer token
      const beforeUnapprovedTelCount = receivedTel.length;
      await expect(
        runPhase55StagingActivationValidation({
          profile: 'FULL_STAGING',
          webBaseUrl: `http://127.0.0.1:${webOkPort}`,
          workerBaseUrl: `http://127.0.0.1:${wOkPort}`,
          telemetryWebhookUrl: 'https://unapproved-telemetry.example.org/hook',
          telemetryBearerToken: 'must-never-leak-token',
          expectedCommitSha: 'abc9876',
          allowLoopbackTestOnly: true,
        })
      ).rejects.toThrow(/telemetry.*allowlist|approved/i);
      expect(receivedTel).toHaveLength(beforeUnapprovedTelCount);

      await expect(
        runPhase55StagingActivationValidation({
          profile: 'FULL_STAGING',
          webBaseUrl: `http://127.0.0.1:${webOkPort}`,
          workerBaseUrl: `http://127.0.0.1:${wOkPort}`,
          telemetryWebhookUrl: 'http://telemetry.staging.example.org/hook',
          telemetryBearerToken: 'must-never-leak-token',
          expectedCommitSha: 'abc9876',
          allowLoopbackTestOnly: true,
        })
      ).rejects.toThrow(/https|allowlist|approved/i);

      // 8. Web URL with embedded credentials -> must FAIL
      await expect(
        runPhase55StagingActivationValidation({
          profile: 'WEB_ONLY',
          webBaseUrl: `http://user:secretpass@127.0.0.1:${webOkPort}`,
          allowLoopbackTestOnly: true,
        })
      ).rejects.toThrow(/credentials/i);

      // 9. Missing expected commit SHA in FULL_STAGING -> must FAIL
      await expect(
        runPhase55StagingActivationValidation({
          profile: 'FULL_STAGING',
          webBaseUrl: `http://127.0.0.1:${webOkPort}`,
          workerBaseUrl: `http://127.0.0.1:${wOkPort}`,
          telemetryWebhookUrl: `http://127.0.0.1:${telPort}/ingest`,
          allowLoopbackTestOnly: true,
        })
      ).rejects.toThrow(/expectedCommitSha/i);

      // 10. Commit SHA mismatch -> must FAIL
      await expect(
        runPhase55StagingActivationValidation({
          profile: 'FULL_STAGING',
          webBaseUrl: `http://127.0.0.1:${webNoShaPort}`,
          workerBaseUrl: `http://127.0.0.1:${wOkPort}`,
          telemetryWebhookUrl: `http://127.0.0.1:${telPort}/ingest`,
          expectedCommitSha: 'abc9876',
          allowLoopbackTestOnly: true,
        })
      ).rejects.toThrow(/commitSha mismatch/i);

      // 11. Endpoint timeout -> must FAIL cleanly
      await expect(
        runPhase55StagingActivationValidation({
          profile: 'WEB_ONLY',
          webBaseUrl: `http://127.0.0.1:${webSlowPort}`,
          allowLoopbackTestOnly: true,
          timeoutMs: 50,
        })
      ).rejects.toThrow(/timeout|aborted/i);

      // Structured sensitive leakage check must reject correct_option WITHOUT echoing secret value
      let leakErrMsg = '';
      try {
        await runPhase55StagingActivationValidation({
          profile: 'WEB_ONLY',
          webBaseUrl: `http://127.0.0.1:${webLeakyPort}`,
          allowLoopbackTestOnly: true,
        });
      } catch (err) {
        leakErrMsg = err instanceof Error ? err.message : String(err);
      }
      expect(leakErrMsg).toMatch(/forbidden|sensitive|correct_option/i);
      expect(leakErrMsg).not.toContain('SECRET_ANSWER_LEAK');

      // 15 & 16. Local loopback produces LOCAL_LOOPBACK_TEST (never LIVE_CLOUD_STAGING), and missing worker fails FULL_STAGING
      await expect(
        runPhase55StagingActivationValidation({
          profile: 'FULL_STAGING',
          webBaseUrl: `http://127.0.0.1:${webOkPort}`,
          expectedCommitSha: 'abc9876',
          allowLoopbackTestOnly: true,
        })
      ).rejects.toThrow(/FULL_STAGING.*workerBaseUrl/i);

      const webOnlyRes = await runPhase55StagingActivationValidation({
        profile: 'WEB_ONLY',
        webBaseUrl: `http://127.0.0.1:${webOkPort}`,
        allowLoopbackTestOnly: true,
      });
      expect(webOnlyRes.passed).toBe(true);
      expect(webOnlyRes.profile).toBe('WEB_ONLY');
      expect(webOnlyRes.evidenceLevel).toBe('LOCAL_LOOPBACK_TEST');
      expect(webOnlyRes.commitShaMatched).toBe(false);

      const fullRes = await runPhase55StagingActivationValidation({
        profile: 'FULL_STAGING',
        webBaseUrl: `http://127.0.0.1:${webOkPort}`,
        workerBaseUrl: `http://127.0.0.1:${wOkPort}`,
        telemetryWebhookUrl: `http://127.0.0.1:${telPort}/ingest`,
        telemetryBearerToken: 'test-tel-tok',
        expectedCommitSha: 'abc9876',
        allowLoopbackTestOnly: true,
      });
      expect(fullRes.passed).toBe(true);
      expect(fullRes.profile).toBe('FULL_STAGING');
      expect(fullRes.evidenceLevel).toBe('LOCAL_LOOPBACK_TEST');
      expect(fullRes.commitShaMatched).toBe(true);
      expect(fullRes.checks.workerReady).toBe(true);
      expect(fullRes.checks.telemetryTestEventAccepted).toBe(true);
    } finally {
      await Promise.all([
        closeServer(webOk),
        closeServer(webNoSha),
        closeServer(webSlow),
        closeServer(webLeakyMocks),
        closeServer(workerNotReady),
        closeServer(workerLeakyReady),
        closeServer(workerOk),
        closeServer(telOk),
      ]);
    }
  }, 15_000);
});
