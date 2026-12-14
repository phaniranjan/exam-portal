import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { verifyDeployedStagingEndpoints } from '@/src/infrastructure/deployment/stagingVerifier';
import { runPhase55StagingActivationValidation } from '@/src/infrastructure/deployment/stagingActivationSuite';
import { auditStagingIamPosture } from '@/src/infrastructure/deployment/gcpIamAudit';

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

function writeStatefulMockGcloud(tmpDir: string, options: {
  readonly stateFile: string;
  readonly iamFile: string;
  readonly bindCallsFile?: string;
  readonly skipWorkerBootstrapDeploy?: boolean;
}): string {
  const mockGcloud = path.join(tmpDir, 'gcloud');

  writeFileSync(
    mockGcloud,
    `#!/usr/bin/env bash
set -euo pipefail
STATE="${options.stateFile}"
IAM_FILE="${options.iamFile}"
CMD="$*"

add_iam() {
  local line="$1|$2|$3"
  grep -qxF "$line" "$IAM_FILE" 2>/dev/null || printf '%s\n' "$line" >> "$IAM_FILE"
}

get_iam() {
  local target="$1"
  if [ ! -f "$IAM_FILE" ]; then echo '{"bindings":[]}'; return 0; fi
  awk -F'|' -v tgt="$target" '
    $1 == tgt {
      if (!($2 in seen)) { roles[++rc] = $2; seen[$2] = 1 }
      m[$2] = (m[$2] ? m[$2] "," : "") "\\"" $3 "\\""
    }
    END {
      printf "{\\"bindings\\":["
      for (i = 1; i <= rc; i++) {
        r = roles[i]
        printf "%s{\\"role\\":\\"%s\\",\\"members\\":[%s]}", (i > 1 ? "," : ""), r, m[r]
      }
      print "]}"
    }
  ' "$IAM_FILE"
}

get_flag_val() {
  local prefix="$1"
  for a in "\${ARGS[@]}"; do
    case "$a" in
      \${prefix}=*) printf '%s' "\${a#*=}"; return 0 ;;
    esac
  done
  return 1
}

ARGS=("$@")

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
if [[ "$CMD" == "projects get-iam-policy "* ]]; then
  echo '{"bindings":[{"role":"roles/owner","members":["user:owner@example.org"]}]}'
  exit 0
fi

if [[ "$CMD" == "artifacts repositories describe "* ]]; then
  if grep -qxF "ar_created" "$STATE" 2>/dev/null; then echo "DOCKER"; exit 0; fi
  echo "NOT_FOUND: repository not found" >&2; exit 1
fi
if [[ "$CMD" == "artifacts repositories create "* ]]; then echo "ar_created" >> "$STATE"; exit 0; fi
if [[ "$CMD" == "artifacts repositories get-iam-policy "* ]]; then
  if ! grep -qxF "ar_created" "$STATE" 2>/dev/null; then echo "NOT_FOUND" >&2; exit 1; fi
  get_iam "ar:\${ARGS[3]}"
  exit 0
fi
if [[ "$CMD" == "artifacts repositories add-iam-policy-binding "* ]]; then
  ROLE="$(get_flag_val --role)"; MEMBER="$(get_flag_val --member)"
  add_iam "ar:\${ARGS[3]}" "$ROLE" "$MEMBER"
  exit 0
fi

if [[ "$CMD" == "iam service-accounts describe "* ]]; then
  SA="\${ARGS[3]}"
  if grep -qxF "sa_\${SA}" "$STATE" 2>/dev/null; then exit 0; fi
  echo "NOT_FOUND: SA not found" >&2; exit 1
fi
if [[ "$CMD" == "iam service-accounts create "* ]]; then
  echo "sa_\${ARGS[3]}@exam-portal-stg-01.iam.gserviceaccount.com" >> "$STATE"
  exit 0
fi
if [[ "$CMD" == "iam service-accounts get-iam-policy "* ]]; then
  SA="\${ARGS[3]}"
  if ! grep -qxF "sa_\${SA}" "$STATE" 2>/dev/null; then echo "NOT_FOUND" >&2; exit 1; fi
  get_iam "sa:\${SA}"
  exit 0
fi
if [[ "$CMD" == "iam service-accounts add-iam-policy-binding "* ]]; then
  SA="\${ARGS[3]}"; ROLE="$(get_flag_val --role)"; MEMBER="$(get_flag_val --member)"
  add_iam "sa:\${SA}" "$ROLE" "$MEMBER"
  exit 0
fi

if [[ "$CMD" == "iam workload-identity-pools describe "* ]]; then
  if grep -qxF "wif_pool" "$STATE" 2>/dev/null; then echo "ACTIVE"; exit 0; fi
  echo "NOT_FOUND: pool not found" >&2; exit 1
fi
if [[ "$CMD" == "iam workload-identity-pools create "* ]]; then echo "wif_pool" >> "$STATE"; exit 0; fi
if [[ "$CMD" == "iam workload-identity-pools providers describe "* ]]; then
  if grep -qxF "wif_provider" "$STATE" 2>/dev/null; then
    echo '{"state":"ACTIVE","oidc":{"issuerUri":"https://token.actions.githubusercontent.com"},"attributeCondition":"assertion.repository==\\u0027phaniranjan/exam-portal\\u0027 && assertion.environment==\\u0027staging\\u0027","attributeMapping":{"google.subject":"assertion.sub","attribute.repository":"assertion.repository","attribute.environment":"assertion.environment","attribute.repo_env":"assertion.repository+\\u0027:\\u0027+assertion.environment"}}'
    exit 0
  fi
  echo "NOT_FOUND: provider not found" >&2; exit 1
fi
if [[ "$CMD" == "iam workload-identity-pools providers create-oidc "* ]]; then echo "wif_provider" >> "$STATE"; exit 0; fi

if [[ "$CMD" == "secrets describe "* ]]; then
  SEC="\${ARGS[2]}"
  if grep -qxF "sec_\${SEC}" "$STATE" 2>/dev/null; then exit 0; fi
  echo "NOT_FOUND: secret not found" >&2; exit 1
fi
if [[ "$CMD" == "secrets create "* ]]; then echo "sec_\${ARGS[2]}" >> "$STATE"; exit 0; fi
if [[ "$CMD" == "secrets get-iam-policy "* ]]; then
  SEC="\${ARGS[2]}"
  if ! grep -qxF "sec_\${SEC}" "$STATE" 2>/dev/null; then echo "NOT_FOUND" >&2; exit 1; fi
  get_iam "sec:\${SEC}"
  exit 0
fi
if [[ "$CMD" == "secrets add-iam-policy-binding "* ]]; then
  SEC="\${ARGS[2]}"; ROLE="$(get_flag_val --role)"; MEMBER="$(get_flag_val --member)"
  add_iam "sec:\${SEC}" "$ROLE" "$MEMBER"
  exit 0
fi

if [[ "$CMD" == "run deploy "* ]]; then
  SVC="\${ARGS[2]}"
  echo "cr_\${SVC}" >> "$STATE"
  SA="$(get_flag_val --service-account || true)"
  if [ -n "$SA" ]; then echo "cr_sa_\${SVC}=\${SA}" >> "$STATE"; fi
  for a in "\${ARGS[@]}"; do
    if [ "$a" = "--allow-unauthenticated" ]; then
      add_iam "cr:\${SVC}" "roles/run.invoker" "allUsers"
    fi
  done
  exit 0
fi
if [[ "$CMD" == "run services describe "* ]]; then
  SVC="\${ARGS[3]}"
  if ! grep -qxF "cr_\${SVC}" "$STATE" 2>/dev/null; then
    echo "NOT_FOUND: Cloud Run service not found" >&2; exit 1
  fi
  if [[ "$CMD" == *"serviceAccountName"* ]]; then
    if [ "$SVC" = "exam-portal-ingestion-staging" ]; then
      echo "exam-portal-staging-worker-rt@exam-portal-stg-01.iam.gserviceaccount.com"
    else
      echo "exam-portal-staging-web-rt@exam-portal-stg-01.iam.gserviceaccount.com"
    fi
  else
    echo "https://\${SVC}-12345.asia-south1.run.app"
  fi
  exit 0
fi
if [[ "$CMD" == "run services get-iam-policy "* ]]; then
  SVC="\${ARGS[3]}"
  MODE="\${MOCK_IAM_MODE:-normal}"
  if [ "$SVC" = "exam-portal-ingestion-staging" ]; then
    if [ "$MODE" = "public_invoker" ]; then
      echo '{"bindings":[{"role":"roles/run.invoker","members":["allUsers","serviceAccount:exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com"]}]}'
      exit 0
    fi
    if [ "$MODE" = "verify_missing" ] || [ "$MODE" = "bind_fail" ]; then
      echo '{"bindings":[]}'
      exit 0
    fi
  fi
  if ! grep -qxF "cr_\${SVC}" "$STATE" 2>/dev/null; then
    echo "NOT_FOUND: Cloud Run service not found" >&2; exit 1
  fi
  get_iam "cr:\${SVC}"
  exit 0
fi
if [[ "$CMD" == "run services add-iam-policy-binding "* ]]; then
  SVC="\${ARGS[3]}"; ROLE="$(get_flag_val --role)"; MEMBER="$(get_flag_val --member)"
  if [ "$SVC" = "exam-portal-ingestion-staging" ] && [ "$ROLE" = "roles/run.invoker" ]; then
    if [ "\${MOCK_IAM_MODE:-normal}" = "bind_fail" ]; then
      echo "PERMISSION_DENIED: cannot update IAM policy" >&2; exit 1
    fi
    ${options.bindCallsFile ? `echo "$CMD" >> "${options.bindCallsFile}"` : ''}
  fi
  add_iam "cr:\${SVC}" "$ROLE" "$MEMBER"
  exit 0
fi
exit 0
`,
    'utf8'
  );
  chmodSync(mockGcloud, 0o755);
  return mockGcloud;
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
    // Least-privilege separation: web & worker have distinct secret bindings; deployer scoped on AR repo, runtime SAs, and Cloud Run services (never project-wide run.developer or tokenCreator)
    expect(scriptSrc).toContain('exam-portal-staging-deployer');
    expect(scriptSrc).toContain('exam-portal-staging-web-rt');
    expect(scriptSrc).toContain('exam-portal-staging-worker-rt');
    expect(scriptSrc).toContain('gcloud artifacts repositories add-iam-policy-binding');
    expect(scriptSrc).toContain('gcloud run services add-iam-policy-binding');
    expect(scriptSrc).toContain('scripts/audit-staging-iam.mjs');
    expect(scriptSrc).not.toMatch(/projects add-iam-policy-binding.*roles\/run\.developer/);
    expect(scriptSrc).not.toMatch(/projects add-iam-policy-binding.*roles\/artifactregistry\.writer/);
    expect(scriptSrc).not.toMatch(/projects add-iam-policy-binding.*roles\/secretmanager/);
    expect(scriptSrc).not.toMatch(/add-iam-policy-binding.*roles\/iam\.serviceAccountTokenCreator/);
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

    // Test retry idempotency, permission error failure, WIF attribute validation, and IAM audit with stateful mock gcloud
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'p55-gcloud-'));
    try {
      const stateFile = path.join(tmpDir, 'gcloud_state.txt');
      const iamFile = path.join(tmpDir, 'gcloud_iam.txt');
      writeStatefulMockGcloud(tmpDir, { stateFile, iamFile });

      const mockEnv = { ...process.env, PATH: `${tmpDir}:${process.env.PATH ?? ''}` };

      // Case 12: PERMISSION_DENIED must fail closed immediately (not masked by || true)
      expect(() =>
        execFileSync(
          'bash',
          [scriptPath, '--project-id', 'exam-portal-stg-01', '--github-repo', 'phaniranjan/exam-portal', '--region', 'asia-south1', '--approved-admin', 'user:owner@example.org'],
          { env: { ...mockEnv, MOCK_GCLOUD_MODE: 'perm_denied' }, stdio: 'pipe' }
        )
      ).toThrow();

      // Case 13: First run creates all resources; second run verifies existing resources idempotently
      execFileSync(
        'bash',
        [scriptPath, '--project-id', 'exam-portal-stg-01', '--github-repo', 'phaniranjan/exam-portal', '--region', 'asia-south1', '--approved-admin', 'user:owner@example.org'],
        { env: mockEnv, stdio: 'pipe' }
      );
      const secondOut = execFileSync(
        'bash',
        [scriptPath, '--project-id', 'exam-portal-stg-01', '--github-repo', 'phaniranjan/exam-portal', '--region', 'asia-south1', '--approved-admin', 'user:owner@example.org'],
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
            [scriptPath, '--project-id', 'exam-portal-stg-01', '--github-repo', 'phaniranjan/exam-portal', '--region', 'asia-south1', '--approved-admin', 'user:owner@example.org'],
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
            '--approved-admin',
            'user:owner@example.org',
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
          '--approved-admin',
          'user:owner@example.org',
        ],
        { env: mockEnv, encoding: 'utf8' }
      );
      expect(retryMatchedOut).toContain('verified');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 45_000);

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
    expect(workflowSrc).toContain('--verify-only');
    expect(workflowSrc).not.toContain('--allow-unauthenticated');
    expect(workflowSrc).not.toContain('--no-allow-unauthenticated');
    expect(workflowSrc).not.toContain('add-iam-policy-binding');
    expect(workflowSrc).toContain('gcloud auth print-identity-token --audiences=');

    const provisionSrc = readFileSync(provisionPath, 'utf8');
    expect(provisionSrc).toContain('bind-staging-worker-invoker.sh');
    expect(provisionSrc).toContain('--no-allow-unauthenticated');

    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'p55-worker-invoker-'));
    const workerServer = buildSafeWorkerServer();
    const workerPort = await listen(workerServer);
    try {
      const stateFile = path.join(tmpDir, 'worker_iam_state.txt');
      const iamFile = path.join(tmpDir, 'worker_iam_bindings.txt');
      const bindCallsFile = path.join(tmpDir, 'bind_calls.log');
      writeStatefulMockGcloud(tmpDir, { stateFile, iamFile, bindCallsFile });

      const envWithMock = { ...process.env, PATH: `${tmpDir}:${process.env.PATH ?? ''}` };

      // 1. Before worker bootstrap exists, bind-staging-worker-invoker fails closed (NOT_FOUND)
      expect(() =>
        execFileSync(
          'bash',
          [
            bindScriptPath,
            '--verify-only',
            '--project-id',
            'exam-portal-stg-01',
            '--region',
            'asia-south1',
            '--deployer-sa',
            'exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com',
          ],
          { env: envWithMock, stdio: 'pipe' }
        )
      ).toThrow();

      // 2. Owner bootstrap via provision-staging.sh creates worker (--no-allow-unauthenticated) and binds deployer roles/run.invoker strictly
      execFileSync(
        'bash',
        [provisionPath, '--project-id', 'exam-portal-stg-01', '--github-repo', 'phaniranjan/exam-portal', '--region', 'asia-south1', '--approved-admin', 'user:owner@example.org'],
        { env: envWithMock, stdio: 'pipe' }
      );
      expect(readFileSync(bindCallsFile, 'utf8').trim().split('\n')).toHaveLength(1);

      const verifyBindOut = execFileSync(
        'bash',
        [
          bindScriptPath,
          '--verify-only',
          '--project-id',
          'exam-portal-stg-01',
          '--region',
          'asia-south1',
          '--deployer-sa',
          'exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com',
        ],
        { env: envWithMock, encoding: 'utf8' }
      );
      expect(verifyBindOut).toContain('https://exam-portal-ingestion-staging-12345.asia-south1.run.app');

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

  it('audits resource-level & inherited project IAM drift fail-closed (unexpected principals, public access, excess secrets, conditional abuse, pre-mutation block)', () => {
    const baseInput = {
      projectId: 'exam-portal-stg-01',
      projectNumber: '123456789012',
      githubRepo: 'phaniranjan/exam-portal',
      region: 'asia-south1',
      artifactRepo: 'exam-portal-staging',
      approvedProjectAdmins: ['user:owner@example.org'],
      projectPolicy: {
        bindings: [
          { role: 'roles/owner', members: ['user:owner@example.org'] },
          {
            role: 'roles/secretmanager.serviceAgent',
            members: ['serviceAccount:service-123456789012@gcp-sa-secretmanager.iam.gserviceaccount.com'],
          },
          {
            role: 'roles/artifactregistry.serviceAgent',
            members: ['serviceAccount:service-123456789012@gcp-sa-artifactregistry.iam.gserviceaccount.com'],
          },
          {
            role: 'roles/run.serviceAgent',
            members: ['serviceAccount:service-123456789012@serverless-robot-prod.iam.gserviceaccount.com'],
          },
          {
            role: 'roles/editor',
            members: ['serviceAccount:123456789012@cloudservices.gserviceaccount.com'],
          },
        ],
      },
      artifactRepoPolicy: {
        bindings: [
          {
            role: 'roles/artifactregistry.writer',
            members: ['serviceAccount:exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com'],
          },
        ],
      },
      serviceAccountPolicies: {
        deployer: {
          bindings: [
            {
              role: 'roles/iam.workloadIdentityUser',
              members: [
                'principalSet://iam.googleapis.com/projects/123456789012/locations/global/workloadIdentityPools/github-staging-pool/attribute.repo_env/phaniranjan/exam-portal:staging',
              ],
            },
          ],
        },
        webRuntime: {
          bindings: [
            {
              role: 'roles/iam.serviceAccountUser',
              members: ['serviceAccount:exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com'],
            },
          ],
        },
        workerRuntime: {
          bindings: [
            {
              role: 'roles/iam.serviceAccountUser',
              members: ['serviceAccount:exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com'],
            },
          ],
        },
      },
      secretPolicies: {
        'staging-supabase-service-role-key': {
          bindings: [
            {
              role: 'roles/secretmanager.secretAccessor',
              members: [
                'serviceAccount:exam-portal-staging-web-rt@exam-portal-stg-01.iam.gserviceaccount.com',
                'serviceAccount:exam-portal-staging-worker-rt@exam-portal-stg-01.iam.gserviceaccount.com',
              ],
            },
          ],
        },
        'staging-student-session-secret': {
          bindings: [
            {
              role: 'roles/secretmanager.secretAccessor',
              members: ['serviceAccount:exam-portal-staging-web-rt@exam-portal-stg-01.iam.gserviceaccount.com'],
            },
          ],
        },
        'staging-observability-bearer-token': {
          bindings: [
            {
              role: 'roles/secretmanager.secretAccessor',
              members: ['serviceAccount:exam-portal-staging-web-rt@exam-portal-stg-01.iam.gserviceaccount.com'],
            },
          ],
        },
        'staging-ingestion-database-url': {
          bindings: [
            {
              role: 'roles/secretmanager.secretAccessor',
              members: ['serviceAccount:exam-portal-staging-worker-rt@exam-portal-stg-01.iam.gserviceaccount.com'],
            },
          ],
        },
        'staging-gemini-api-key': {
          bindings: [
            {
              role: 'roles/secretmanager.secretAccessor',
              members: ['serviceAccount:exam-portal-staging-worker-rt@exam-portal-stg-01.iam.gserviceaccount.com'],
            },
          ],
        },
      },
      cloudRunPolicies: {
        web: {
          bindings: [
            { role: 'roles/run.invoker', members: ['allUsers'] },
            {
              role: 'roles/run.developer',
              members: ['serviceAccount:exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com'],
            },
          ],
        },
        worker: {
          bindings: [
            {
              role: 'roles/run.invoker',
              members: ['serviceAccount:exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com'],
            },
            {
              role: 'roles/run.developer',
              members: ['serviceAccount:exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com'],
            },
          ],
        },
      },
    };

    // 1. Clean baseline with exact Google-managed service agents & temporary shared key passes and documents org/folder boundary
    const cleanRes = auditStagingIamPosture(baseInput, { mode: 'postProvision' });
    expect(cleanRes.passed).toBe(true);
    expect(cleanRes.findings).toEqual([]);
    expect(cleanRes.scopeBoundary).toMatch(/organization.*folder|org.*folder/i);

    // 2. Unexpected principal on Artifact Registry
    const unexpectedAr = auditStagingIamPosture(
      {
        ...baseInput,
        artifactRepoPolicy: {
          bindings: [
            {
              role: 'roles/artifactregistry.writer',
              members: [
                'serviceAccount:exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com',
                'user:stranger@example.org',
              ],
            },
          ],
        },
      },
      { mode: 'preMutation' }
    );
    expect(unexpectedAr.passed).toBe(false);
    expect(unexpectedAr.findings[0]?.member).toBe('user:stranger@example.org');

    // 3. Public access on private worker service
    const publicWorker = auditStagingIamPosture(
      {
        ...baseInput,
        cloudRunPolicies: {
          ...baseInput.cloudRunPolicies,
          worker: {
            bindings: [{ role: 'roles/run.invoker', members: ['allUsers'] }],
          },
        },
      },
      { mode: 'preMutation' }
    );
    expect(publicWorker.passed).toBe(false);
    expect(publicWorker.findings.some((f) => f.member === 'allUsers')).toBe(true);

    // 4. Excess secret access (worker granted student-session secret)
    const excessSecret = auditStagingIamPosture(
      {
        ...baseInput,
        secretPolicies: {
          ...baseInput.secretPolicies,
          'staging-student-session-secret': {
            bindings: [
              {
                role: 'roles/secretmanager.secretAccessor',
                members: [
                  'serviceAccount:exam-portal-staging-web-rt@exam-portal-stg-01.iam.gserviceaccount.com',
                  'serviceAccount:exam-portal-staging-worker-rt@exam-portal-stg-01.iam.gserviceaccount.com',
                ],
              },
            ],
          },
        },
      },
      { mode: 'preMutation' }
    );
    expect(excessSecret.passed).toBe(false);
    expect(excessSecret.findings.some((f) => f.resource.includes('staging-student-session-secret'))).toBe(true);

    // 5. Inherited project-level secretAccessor & run.developer drift
    const inheritedProjectDrift = auditStagingIamPosture(
      {
        ...baseInput,
        projectPolicy: {
          bindings: [
            ...(baseInput.projectPolicy.bindings ?? []),
            { role: 'roles/secretmanager.secretAccessor', members: ['serviceAccount:other-sa@exam-portal-stg-01.iam.gserviceaccount.com'] },
            { role: 'roles/run.developer', members: ['serviceAccount:exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com'] },
          ],
        },
      },
      { mode: 'preMutation' }
    );
    expect(inheritedProjectDrift.passed).toBe(false);
    expect(inheritedProjectDrift.findings.length).toBeGreaterThanOrEqual(2);

    // 6. Unexpected conditional binding on sensitive secret role must NOT bypass audit
    const conditionalSecretDrift = auditStagingIamPosture(
      {
        ...baseInput,
        projectPolicy: {
          bindings: [
            ...(baseInput.projectPolicy.bindings ?? []),
            {
              role: 'roles/secretmanager.secretAccessor',
              members: ['user:temp-contractor@example.org'],
              condition: { title: 'temp-debug', expression: 'request.time < timestamp("2027-01-01T00:00:00Z")' },
            },
          ],
        },
      },
      { mode: 'preMutation' }
    );
    expect(conditionalSecretDrift.passed).toBe(false);
    expect(conditionalSecretDrift.findings.some((f) => f.member === 'user:temp-contractor@example.org')).toBe(true);

    // 6b. Reject unexpected Google-managed service-agent roles (e.g. cloudsql.client, arbitrary .serviceAgent, or wrong agent->role pair)
    const unexpectedAgentRole = auditStagingIamPosture(
      {
        ...baseInput,
        projectPolicy: {
          bindings: [
            ...(baseInput.projectPolicy.bindings ?? []),
            {
              role: 'roles/cloudsql.client',
              members: ['serviceAccount:service-123456789012@serverless-robot-prod.iam.gserviceaccount.com'],
            },
            {
              role: 'roles/compute.serviceAgent',
              members: ['serviceAccount:service-123456789012@gcp-sa-secretmanager.iam.gserviceaccount.com'],
            },
            {
              role: 'roles/run.serviceAgent',
              members: ['serviceAccount:service-123456789012@gcp-sa-secretmanager.iam.gserviceaccount.com'],
            },
          ],
        },
      },
      { mode: 'preMutation' }
    );
    expect(unexpectedAgentRole.passed).toBe(false);
    expect(unexpectedAgentRole.findings.length).toBeGreaterThanOrEqual(3);

    // 6c. Reject unexpected condition on an otherwise allowed Google-managed service-agent binding (project & resource level)
    const unexpectedAgentCondition = auditStagingIamPosture(
      {
        ...baseInput,
        projectPolicy: {
          bindings: [
            { role: 'roles/owner', members: ['user:owner@example.org'] },
            {
              role: 'roles/secretmanager.serviceAgent',
              members: ['serviceAccount:service-123456789012@gcp-sa-secretmanager.iam.gserviceaccount.com'],
              condition: { title: 'unexpected-cond', expression: 'request.time < timestamp("2099-01-01T00:00:00Z")' },
            },
          ],
        },
        secretPolicies: {
          ...baseInput.secretPolicies,
          'staging-gemini-api-key': {
            bindings: [
              {
                role: 'roles/secretmanager.secretAccessor',
                members: ['serviceAccount:exam-portal-staging-worker-rt@exam-portal-stg-01.iam.gserviceaccount.com'],
              },
              {
                role: 'roles/secretmanager.serviceAgent',
                members: ['serviceAccount:service-123456789012@gcp-sa-secretmanager.iam.gserviceaccount.com'],
                condition: { title: 'unexpected-secret-cond', expression: 'true' },
              },
            ],
          },
        },
      },
      { mode: 'preMutation' }
    );
    expect(unexpectedAgentCondition.passed).toBe(false);
    expect(unexpectedAgentCondition.findings.length).toBeGreaterThanOrEqual(2);

    // 6d. Explicit project-admin allowlist: reject unlisted owners, arbitrary editors/viewers, service accounts on primitive roles, or conditional owners
    const unapprovedEmptyAdminList = auditStagingIamPosture(
      {
        ...baseInput,
        approvedProjectAdmins: [],
      },
      { mode: 'preMutation' }
    );
    expect(unapprovedEmptyAdminList.passed).toBe(false);
    expect(unapprovedEmptyAdminList.findings.some((f) => f.role === 'roles/owner' && f.member === 'user:owner@example.org')).toBe(true);

    const rogueOwnerAndEditor = auditStagingIamPosture(
      {
        ...baseInput,
        projectPolicy: {
          bindings: [
            { role: 'roles/owner', members: ['user:owner@example.org', 'user:rogue-owner@example.org'] },
            { role: 'roles/editor', members: ['user:rogue-editor@example.org', 'serviceAccount:extra-sa@exam-portal-stg-01.iam.gserviceaccount.com'] },
            { role: 'roles/viewer', members: ['user:unexpected-viewer@example.org'] },
          ],
        },
      },
      { mode: 'preMutation' }
    );
    expect(rogueOwnerAndEditor.passed).toBe(false);
    expect(rogueOwnerAndEditor.findings.some((f) => f.member === 'user:rogue-owner@example.org')).toBe(true);
    expect(rogueOwnerAndEditor.findings.some((f) => f.member === 'user:rogue-editor@example.org')).toBe(true);
    expect(rogueOwnerAndEditor.findings.some((f) => f.member === 'serviceAccount:extra-sa@exam-portal-stg-01.iam.gserviceaccount.com')).toBe(true);
    expect(rogueOwnerAndEditor.findings.some((f) => f.member === 'user:unexpected-viewer@example.org')).toBe(true);

    // Even an approved admin cannot hold roles/editor unconditionally unless permitted (only roles/owner permitted), and serviceAccount cannot be passed as an approved human admin
    const serviceAccountAsAdmin = auditStagingIamPosture(
      {
        ...baseInput,
        approvedProjectAdmins: ['serviceAccount:bot@exam-portal-stg-01.iam.gserviceaccount.com'],
      },
      { mode: 'preMutation' }
    );
    expect(serviceAccountAsAdmin.passed).toBe(false);

    // 6e. Strict deny-by-default direct project IAM audit: reject non-allowlisted predefined & custom project roles and conditional bindings
    for (const unexpectedRole of [
      'roles/compute.admin',
      'roles/storage.admin',
      'roles/container.admin',
      'roles/serviceusage.serviceUsageAdmin',
      'projects/exam-portal-stg-01/roles/customStagingOperator',
    ]) {
      const unexpectedRes = auditStagingIamPosture(
        {
          ...baseInput,
          projectPolicy: {
            bindings: [
              ...(baseInput.projectPolicy.bindings ?? []),
              { role: unexpectedRole, members: ['user:operator@example.org'] },
            ],
          },
        },
        { mode: 'preMutation' }
      );
      expect(unexpectedRes.passed).toBe(false);
      expect(
        unexpectedRes.findings.some((f) => f.role === unexpectedRole && f.member === 'user:operator@example.org')
      ).toBe(true);
    }

    const unexpectedConditionalProjectRole = auditStagingIamPosture(
      {
        ...baseInput,
        projectPolicy: {
          bindings: [
            ...(baseInput.projectPolicy.bindings ?? []),
            {
              role: 'roles/logging.viewer',
              members: ['user:owner@example.org'],
              condition: { title: 'temp-read', expression: 'request.time < timestamp("2027-01-01T00:00:00Z")' },
            },
          ],
        },
      },
      { mode: 'preMutation' }
    );
    expect(unexpectedConditionalProjectRole.passed).toBe(false);
    expect(
      unexpectedConditionalProjectRole.findings.some(
        (f) => f.role === 'roles/logging.viewer' && f.conditionTitle === 'temp-read'
      )
    ).toBe(true);

    // Conditional approved owner MUST still fail
    const conditionalOwner = auditStagingIamPosture(
      {
        ...baseInput,
        projectPolicy: {
          bindings: [
            {
              role: 'roles/owner',
              members: ['user:owner@example.org'],
              condition: { title: 'cond-owner', expression: 'true' },
            },
          ],
        },
      },
      { mode: 'preMutation' }
    );
    expect(conditionalOwner.passed).toBe(false);

    // 7. End-to-end pre-mutation failure in provision-staging.sh (unapproved owner, inherited run.developer, or unexpected roles/compute.admin / storage.admin) MUST abort BEFORE mutating IAM
    const provisionPath = path.join(repoRoot, 'infra/gcp/provision-staging.sh');
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'p55-iam-audit-'));
    try {
      const iamMutationsFile = path.join(tmpDir, 'iam_mutations.log');
      const mockGcloud = path.join(tmpDir, 'gcloud');
      writeFileSync(
        mockGcloud,
        `#!/usr/bin/env bash
set -euo pipefail
CMD="$*"
if [[ "$CMD" == "projects describe "* ]]; then echo "123456789012"; exit 0; fi
if [[ "$CMD" == "projects get-iam-policy "* ]]; then
  if [ "\${MOCK_AUDIT_MODE:-clean}" = "inherited_run_dev" ]; then
    echo '{"bindings":[{"role":"roles/run.developer","members":["serviceAccount:exam-portal-staging-deployer@exam-portal-stg-01.iam.gserviceaccount.com"]}]}'
  elif [ "\${MOCK_AUDIT_MODE:-clean}" = "unexpected_compute_admin" ]; then
    echo '{"bindings":[{"role":"roles/owner","members":["user:owner@example.org"]},{"role":"roles/compute.admin","members":["user:owner@example.org"]}]}'
  else
    echo '{"bindings":[{"role":"roles/owner","members":["user:owner@example.org"]}]}'
  fi
  exit 0
fi
if [[ "$CMD" == *"add-iam-policy-binding"* ]]; then
  echo "$CMD" >> "${iamMutationsFile}"
  exit 0
fi
if [[ "$CMD" == *"get-iam-policy"* ]]; then
  echo '{"bindings":[]}'
  exit 0
fi
if [[ "$CMD" == *"describe "* ]]; then
  echo "NOT_FOUND: not found" >&2
  exit 1
fi
exit 0
`,
        'utf8'
      );
      chmodSync(mockGcloud, 0o755);

      // Without --approved-admin, existing user:owner@example.org MUST be rejected before any IAM mutation
      expect(() =>
        execFileSync(
          'bash',
          [provisionPath, '--project-id', 'exam-portal-stg-01', '--github-repo', 'phaniranjan/exam-portal', '--region', 'asia-south1'],
          {
            env: { ...process.env, PATH: `${tmpDir}:${process.env.PATH ?? ''}`, MOCK_AUDIT_MODE: 'clean' },
            stdio: 'pipe',
          }
        )
      ).toThrow();
      expect(existsSync(iamMutationsFile)).toBe(false);

      for (const badAuditMode of ['inherited_run_dev', 'unexpected_compute_admin']) {
        expect(() =>
          execFileSync(
            'bash',
            [provisionPath, '--project-id', 'exam-portal-stg-01', '--github-repo', 'phaniranjan/exam-portal', '--region', 'asia-south1', '--approved-admin', 'user:owner@example.org'],
            {
              env: { ...process.env, PATH: `${tmpDir}:${process.env.PATH ?? ''}`, MOCK_AUDIT_MODE: badAuditMode },
              stdio: 'pipe',
            }
          )
        ).toThrow();
        expect(existsSync(iamMutationsFile)).toBe(false);
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 20_000);
});
