import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import {
  exportOperationalEventIfConfigured,
  recordOperationalEvent,
  resetObservabilityCountersForTests,
} from '@/lib/operationalObservability';
import {
  evaluateOperationalAlerts,
  parseAlertRulesConfig,
} from '@/src/infrastructure/observability/alertRules';
import { verifyDeployedStagingEndpoints } from '@/src/infrastructure/deployment/stagingVerifier';

afterEach(() => {
  resetObservabilityCountersForTests();
  delete process.env.OBSERVABILITY_WEBHOOK_URL;
  delete process.env.OBSERVABILITY_BEARER_TOKEN;
});

describe('Phase 5.4 observability export, alert evaluation & staging verification (TDD)', () => {
  it('forwards strictly redacted telemetry payloads to configured external sink without leaking secrets or PINs', async () => {
    const received: Array<{ auth?: string; body: string }> = [];
    let notifyFirstRequest: (() => void) | undefined;
    const firstRequestPromise = new Promise<void>((resolve) => {
      notifyFirstRequest = resolve;
    });
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        received.push({ auth: req.headers.authorization, body });
        notifyFirstRequest?.();
        res.statusCode = 202;
        res.end('ok');
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    try {
      process.env.OBSERVABILITY_WEBHOOK_URL = `http://127.0.0.1:${port}/events`;
      process.env.OBSERVABILITY_BEARER_TOKEN = 'obs-test-bearer';

      const event = recordOperationalEvent({
        category: 'auth_failure',
        route: '/api/auth/student/login',
        detail:
          'pin="482915" SUPABASE_SERVICE_ROLE_KEY=eyJhbGciOiJIUzI1NiJ9.payload.sig postgres://postgres:secret@db:5432/postgres',
      });
      await firstRequestPromise;

      expect(received).toHaveLength(1);
      expect(received[0]!.auth).toBe('Bearer obs-test-bearer');
      expect(received[0]!.body).not.toContain('482915');
      expect(received[0]!.body).not.toContain('payload.sig');
      expect(received[0]!.body).not.toContain('secret@db');
      expect(received[0]!.body).toContain('auth_failure');

      const manualDelivered = await exportOperationalEventIfConfigured(event);
      expect(manualDelivered).toBe(true);
      expect(received).toHaveLength(2);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });

  it('evaluates alert threshold rules cleanly across warning/critical states', () => {
    const rulesPath = path.join(process.cwd(), 'infra/observability/alert-rules.json');
    expect(existsSync(rulesPath)).toBe(true);
    const rules = parseAlertRulesConfig(JSON.parse(readFileSync(rulesPath, 'utf8')));

    const healthy = evaluateOperationalAlerts(rules, {
      readyOk: true,
      serverErrorCount: 0,
      authFailureCount: 2,
      rateLimitHitCount: 1,
      syncConflictOrExpiryCount: 0,
      workerConsecutiveFailures: 0,
    });
    expect(healthy.triggeredAlerts).toEqual([]);

    const incident = evaluateOperationalAlerts(rules, {
      readyOk: false,
      serverErrorCount: 8,
      authFailureCount: 35,
      rateLimitHitCount: 25,
      syncConflictOrExpiryCount: 3,
      workerConsecutiveFailures: 4,
    });
    expect(incident.triggeredAlerts.map((a) => a.id)).toEqual(
      expect.arrayContaining([
        'readiness_unavailable',
        'server_5xx_spike',
        'auth_failure_burst',
        'ingestion_worker_degraded',
      ])
    );
  });

  it('verifies deployed staging HTTP endpoints fail-closed across health, ready, headers, CSRF, auth, and commit SHA', async () => {
    const appServer = createServer((req, res) => {
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('x-frame-options', 'DENY');
      res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
      res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
      res.setHeader('cross-origin-opener-policy', 'same-origin');
      res.setHeader('content-security-policy', "frame-ancestors 'none'");
      res.setHeader('cache-control', 'no-store');

      if (req.url === '/api/health') {
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            status: 'ok',
            service: 'exam-portal',
            environment: 'staging',
            commitSha: 'abc1234',
          })
        );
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
      if (req.url === '/api/student/dashboard' || req.url === '/api/admin/dashboard') {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: 'Authentication required.' }));
        return;
      }
      res.statusCode = 200;
      res.end('ok');
    });

    await new Promise<void>((resolve) => appServer.listen(0, '127.0.0.1', resolve));
    const port = (appServer.address() as { port: number }).port;

    try {
      const report = await verifyDeployedStagingEndpoints({
        baseUrl: `http://127.0.0.1:${port}`,
        expectedCommitSha: 'abc1234',
      });
      expect(report.passed).toBe(true);
      expect(report.commitShaMatched).toBe(true);

      await expect(
        verifyDeployedStagingEndpoints({
          baseUrl: `http://127.0.0.1:${port}`,
          expectedCommitSha: 'wrong-sha',
        })
      ).rejects.toThrow(/commitSha mismatch/i);
    } finally {
      await new Promise<void>((resolve, reject) =>
        appServer.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});
