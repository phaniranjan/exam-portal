import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { auditStagingIamPosture } from '@/src/infrastructure/deployment/gcpIamAudit';
import { verifyDeployedStagingEndpoints } from '@/src/infrastructure/deployment/stagingVerifier';
import { evaluatePhase56ActivationReadiness } from '@/src/infrastructure/deployment/phase56Preflight';

const repoRoot = process.cwd();

async function listen(srv: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  return (srv.address() as { port: number }).port;
}

async function closeServer(srv: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve, reject) => srv.close((err) => (err ? reject(err) : resolve())));
}

describe('Phase 5.6 live cloud staging activation readiness & guards (TDD)', () => {
  it('exposes npm scripts phase55:staging:validate and phase56:preflight cleanly', () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.['phase55:staging:validate']).toBe(
      'node scripts/run-phase55-staging-validation.mjs'
    );
    expect(pkg.scripts?.['phase56:preflight']).toBe('node scripts/phase56-preflight.mjs');
    expect(existsSync(path.join(repoRoot, 'scripts/phase56-preflight.mjs'))).toBe(true);
  });

  it('rejects /api/ready HTTP 200 status=ready when databaseReachable or required readiness checks are false', async () => {
    const dbDownServer = createServer((req, res) => {
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('x-frame-options', 'DENY');
      res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
      res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
      res.setHeader('cross-origin-opener-policy', 'same-origin');
      res.setHeader('content-security-policy', "frame-ancestors 'none'");
      res.setHeader('cache-control', 'no-store');

      if (req.url === '/api/health') {
        res.statusCode = 200;
        res.end(JSON.stringify({ status: 'ok', commitSha: '7ef8302' }));
        return;
      }
      if (req.url === '/api/ready') {
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            status: 'ready',
            checks: {
              supabaseConfigured: true,
              serviceRoleConfigured: true,
              studentSessionConfigured: true,
              databaseReachable: false,
            },
          })
        );
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    const port = await listen(dbDownServer);
    try {
      await expect(
        verifyDeployedStagingEndpoints({
          baseUrl: `http://127.0.0.1:${port}`,
          expectedCommitSha: '7ef8302',
        })
      ).rejects.toThrow(/databaseReachable/i);
    } finally {
      await closeServer(dbDownServer);
    }
  });

  it('tracks organization/folder ancestor IAM audit status accurately and rejects inherited ancestor drift', () => {
    const baseInput = {
      projectId: 'exam-portal-stg-01',
      projectNumber: '123456789012',
      githubRepo: 'phaniranjan/exam-portal',
      region: 'asia-south1',
      artifactRepo: 'exam-portal-staging',
      approvedProjectAdmins: ['user:owner@example.org'],
      projectPolicy: {
        bindings: [{ role: 'roles/owner', members: ['user:owner@example.org'] }],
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

    // 1. Omitted ancestorPolicies -> UNVERIFIED_LIMITATION (never pretends inherited IAM is verified)
    const uninspected = auditStagingIamPosture(baseInput, { mode: 'postProvision' });
    expect(uninspected.passed).toBe(true);
    expect(uninspected.ancestorAuditStatus).toBe('UNVERIFIED_LIMITATION');

    // 2. Clean inspectable folder/org policies -> INSPECTED_PASS
    const cleanAncestry = auditStagingIamPosture(
      {
        ...baseInput,
        ancestorPolicies: [
          {
            resource: 'folders/999000111',
            inspectable: true,
            policy: {
              bindings: [{ role: 'roles/billing.viewer', members: ['group:finops@example.org'] }],
            },
          },
        ],
      },
      { mode: 'postProvision' }
    );
    expect(cleanAncestry.passed).toBe(true);
    expect(cleanAncestry.ancestorAuditStatus).toBe('INSPECTED_PASS');

    // 3. Inherited org/folder excess role (e.g. secretAccessor or run.admin or allUsers) -> INSPECTED_FAIL
    const badAncestry = auditStagingIamPosture(
      {
        ...baseInput,
        ancestorPolicies: [
          {
            resource: 'organizations/888777666',
            inspectable: true,
            policy: {
              bindings: [
                {
                  role: 'roles/secretmanager.secretAccessor',
                  members: ['group:all-devs@example.org'],
                },
              ],
            },
          },
        ],
      },
      { mode: 'postProvision' }
    );
    expect(badAncestry.passed).toBe(false);
    expect(badAncestry.ancestorAuditStatus).toBe('INSPECTED_FAIL');
    expect(badAncestry.findings.some((f) => f.resource === 'organizations/888777666')).toBe(true);
  });

  it('evaluates live staging preflight fail-closed as BLOCKED against current unprovisioned repo and rejects secret leaks/reused DB roles', () => {
    const blockedCurrent = evaluatePhase56ActivationReadiness({
      repoRoot,
      hasGcpProjectApproval: false,
      hasSupabaseProjectApproval: false,
      hasBillingBudgetApproval: false,
      hasGithubStagingEnvironment: false,
    });
    expect(blockedCurrent.status).toBe('BLOCKED');
    expect(blockedCurrent.evidenceLevel).toBe('NONE_LIVE_BLOCKED');
    expect(blockedCurrent.missingPrerequisites.length).toBeGreaterThanOrEqual(4);

    // Even if approvals exist, empty allowlists or identical migration/ingestion DB URIs must remain BLOCKED without leaking secrets
    const sensitiveDbSecret = 'postgresql://supersecretuser:TOP_SECRET_PASS_991@db.stg.supabase.co:5432/postgres?sslmode=require';
    const reusedDbFail = evaluatePhase56ActivationReadiness({
      repoRoot,
      hasGcpProjectApproval: true,
      hasSupabaseProjectApproval: true,
      hasBillingBudgetApproval: true,
      hasGithubStagingEnvironment: true,
      approvedWebOrigins: ['https://staging.example.org'],
      approvedWorkerOrigins: ['https://worker-staging.example.org'],
      approvedTelemetryOrigins: ['https://telemetry-staging.example.org'],
      approvedDbHosts: ['db.stg.supabase.co'],
      migrationDbUrlSample: sensitiveDbSecret,
      ingestionDbUrlSample: sensitiveDbSecret,
    });
    expect(reusedDbFail.status).toBe('BLOCKED');
    const serialized = JSON.stringify(reusedDbFail);
    expect(serialized).not.toContain('TOP_SECRET_PASS_991');

    // Ready ONLY when all approvals, non-prod allowlists, and distinct DB roles are supplied
    const readyRes = evaluatePhase56ActivationReadiness({
      repoRoot,
      hasGcpProjectApproval: true,
      hasSupabaseProjectApproval: true,
      hasBillingBudgetApproval: true,
      hasGithubStagingEnvironment: true,
      approvedWebOrigins: ['https://staging.example.org'],
      approvedWorkerOrigins: ['https://worker-staging.example.org'],
      approvedTelemetryOrigins: ['https://telemetry-staging.example.org'],
      approvedDbHosts: ['db.stg.supabase.co'],
      migrationDbUrlSample: 'postgresql://migrator:pass1@db.stg.supabase.co:5432/postgres?sslmode=require',
      ingestionDbUrlSample: 'postgresql://ingestor:pass2@db.stg.supabase.co:5432/postgres?sslmode=require',
    });
    expect(readyRes.status).toBe('READY_FOR_ACTIVATION');
    expect(readyRes.missingPrerequisites).toEqual([]);

    // CLI script against current repo prints BLOCKED cleanly and exits non-zero under --fail-if-blocked
    const cliOut = execFileSync('node', [path.join(repoRoot, 'scripts/phase56-preflight.mjs')], {
      encoding: 'utf8',
    });
    expect(JSON.parse(cliOut).status).toBe('BLOCKED');
    expect(() =>
      execFileSync('node', [path.join(repoRoot, 'scripts/phase56-preflight.mjs'), '--fail-if-blocked'], {
        stdio: 'pipe',
      })
    ).toThrow();
  });
});
