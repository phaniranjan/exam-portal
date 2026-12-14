import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runPhase55StagingActivationValidation } from '@/src/infrastructure/deployment/stagingActivationSuite';

const repoRoot = process.cwd();

describe('Phase 5.5 cloud staging provisioning & activation validation (TDD)', () => {
  it('defines a secret-free staging cloud inventory with explicit cost, region, status, and cleanup contracts', () => {
    const invPath = path.join(repoRoot, 'infra/staging/staging-inventory.json');
    expect(existsSync(invPath)).toBe(true);
    const inv = JSON.parse(readFileSync(invPath, 'utf8')) as {
      resources: Array<{
        resourceName: string;
        category: string;
        provider: string;
        region: string;
        purpose: string;
        owner: string;
        estimatedMonthlyCostUsd: string;
        status: string;
        cleanupProcedure: string;
      }>;
    };

    expect(inv.resources.length).toBeGreaterThanOrEqual(6);
    for (const r of inv.resources) {
      expect(r.resourceName.trim().length).toBeGreaterThan(0);
      expect(r.region.trim().length).toBeGreaterThan(0);
      expect(['asia-south1', 'ap-south-1']).toContain(r.region);
      expect(r.cleanupProcedure.trim().length).toBeGreaterThan(0);
      expect(['BLOCKED', 'NOT_APPROVED']).toContain(r.status);
    }
    const raw = JSON.stringify(inv);
    expect(raw).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}|postgres:\/\/|service_role_key=/i);
  });

  it('validates GCP staging provisioning script syntax, production guard, WIF scoping, and Secret Manager resources in dry-run mode', () => {
    const scriptPath = path.join(repoRoot, 'infra/gcp/provision-staging.sh');
    expect(existsSync(scriptPath)).toBe(true);
    execFileSync('bash', ['-n', scriptPath], { stdio: 'pipe' });

    expect(() =>
      execFileSync(
        'bash',
        [scriptPath, '--dry-run', '--project-id', 'exam-portal-prod', '--github-repo', 'phaniranjan/exam-portal'],
        { stdio: 'pipe' }
      )
    ).toThrow();

    const out = execFileSync(
      'bash',
      [
        scriptPath,
        '--dry-run',
        '--project-id',
        'exam-portal-staging-01',
        '--github-repo',
        'phaniranjan/exam-portal',
        '--region',
        'asia-south1',
      ],
      { encoding: 'utf8' }
    );
    expect(out).toContain('exam-portal-staging-01');
    expect(out).toContain('asia-south1');
    expect(out).toContain('assertion.environment==\'staging\'');
    expect(out).toContain('staging-supabase-service-role-key');
    expect(out).toContain('staging-student-session-secret');
    expect(out).toContain('staging-ingestion-database-url');
    expect(out).toContain('roles/run.developer');
  });

  it('fails closed when approvedStagingTargets is empty unless loopback test flag is explicitly enabled', async () => {
    await expect(
      runPhase55StagingActivationValidation({
        webBaseUrl: 'https://staging.example.org',
        expectedCommitSha: '4f029e8',
      })
    ).rejects.toThrow(/approvedStagingTargets|allowlist/i);

    await expect(
      runPhase55StagingActivationValidation({
        webBaseUrl: 'https://exam-portal.in',
        allowLoopbackTestOnly: true,
      })
    ).rejects.toThrow(/protected production/i);
  });

  it('validates web, worker minimal health probe, and controlled telemetry webhook delivery over loopback without claiming cloud evidence', async () => {
    const receivedTelemetry: string[] = [];

    const webServer = createServer((req, res) => {
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('x-frame-options', 'DENY');
      res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
      res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
      res.setHeader('cross-origin-opener-policy', 'same-origin');
      res.setHeader('content-security-policy', "frame-ancestors 'none'");
      res.setHeader('cache-control', 'no-store');

      if (req.url === '/api/health') {
        res.statusCode = 200;
        res.end(JSON.stringify({ status: 'ok', service: 'exam-portal', environment: 'staging', commitSha: 'abc9876' }));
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
              databaseReachable: true,
            },
          })
        );
        return;
      }
      if (req.url === '/api/submit-test' && req.method === 'POST') {
        res.statusCode = req.headers.origin === 'https://evil.example' ? 403 : 401;
        res.end(JSON.stringify({ error: 'blocked' }));
        return;
      }
      if (
        req.url === '/api/student/dashboard' ||
        req.url === '/api/admin/dashboard' ||
        req.url === '/api/student/mocks'
      ) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: 'Authentication required.' }));
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    const workerServer = createServer((req, res) => {
      res.setHeader('cache-control', 'no-store');
      if (req.url === '/health' || req.url === '/ready') {
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            status: 'ok',
            ready: true,
            service: 'exam-portal-ingestion-worker',
            commitSha: 'abc9876',
            cyclesCompleted: 3,
            jobsProcessed: 0,
            consecutiveFailures: 0,
            hasError: false,
          })
        );
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    const telemetryServer = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        receivedTelemetry.push(body);
        res.statusCode = 202;
        res.end('accepted');
      });
    });

    await Promise.all([
      new Promise<void>((r) => webServer.listen(0, '127.0.0.1', r)),
      new Promise<void>((r) => workerServer.listen(0, '127.0.0.1', r)),
      new Promise<void>((r) => telemetryServer.listen(0, '127.0.0.1', r)),
    ]);

    const webPort = (webServer.address() as { port: number }).port;
    const workerPort = (workerServer.address() as { port: number }).port;
    const telPort = (telemetryServer.address() as { port: number }).port;

    try {
      const result = await runPhase55StagingActivationValidation({
        webBaseUrl: `http://127.0.0.1:${webPort}`,
        workerBaseUrl: `http://127.0.0.1:${workerPort}`,
        telemetryWebhookUrl: `http://127.0.0.1:${telPort}/ingest`,
        telemetryBearerToken: 'test-tel-tok',
        expectedCommitSha: 'abc9876',
        allowLoopbackTestOnly: true,
      });

      expect(result.passed).toBe(true);
      expect(result.evidenceLevel).toBe('LOCAL_LOOPBACK_TEST');
      expect(result.checks.workerReady).toBe(true);
      expect(result.checks.workerMinimalPayloadClean).toBe(true);
      expect(result.checks.telemetryTestEventAccepted).toBe(true);
      expect(result.checks.unauthenticatedMocksStatus).toBe(401);
      expect(receivedTelemetry).toHaveLength(1);
      expect(receivedTelemetry[0]).not.toContain('test-tel-tok');
    } finally {
      await Promise.all([
        new Promise<void>((res, rej) => webServer.close((e) => (e ? rej(e) : res()))),
        new Promise<void>((res, rej) => workerServer.close((e) => (e ? rej(e) : res()))),
        new Promise<void>((res, rej) => telemetryServer.close((e) => (e ? rej(e) : res()))),
      ]);
    }
  });
});
