import { execFile } from 'node:child_process';
import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  createInProcessSimulationWorld,
  type InProcessSimulationWorld,
} from '@/load-tests/lib/inProcessWorld';
import {
  assertLoadArtifactSafe,
  type SyntheticCleanupVerificationCounts,
} from '@/load-tests/lib/fixtures';
import { PartialSeedFailureError, runLiveLoadValidation } from '@/load-tests/lib/liveRunner';
import { createPsqlDatabaseAdapter } from '@/load-tests/lib/adapters';
import { assertNoAnswerKeyLeak } from '@/src/application/dto/serverAssertions';

const ZERO_CLEANUP_COUNTS: SyntheticCleanupVerificationCounts = {
  remaining_profiles: 0,
  remaining_user_roles: 0,
  remaining_credentials: 0,
  remaining_auth_sessions: 0,
  remaining_consent_records: 0,
  remaining_guardian_student_links: 0,
  remaining_exams: 0,
  remaining_subjects: 0,
  remaining_exam_sections: 0,
  remaining_test_papers: 0,
  remaining_passages: 0,
  remaining_questions: 0,
  remaining_test_paper_questions: 0,
  remaining_user_attempts: 0,
  immutable_question_versions: 0,
  immutable_question_answer_keys: 0,
  immutable_attempt_evaluations: 0,
  immutable_attempt_evaluation_items: 0,
  immutable_practice_sessions: 0,
  immutable_practice_session_items: 0,
};

const execFileAsync = promisify(execFile);

let activeWorld: InProcessSimulationWorld | null = null;
let injectFirstSyncConflict = false;
const injectedConflictAttemptIds = new Set<string>();

vi.mock('@/lib/supabaseServer', () => ({
  isSupabaseServerConfigured: () => true,
  isServiceRoleConfigured: () => true,
  createPublicServerSupabaseClient: vi.fn(),
  createPrivilegedServiceRoleClient: vi.fn(),
  createUserScopedSupabaseClient: vi.fn(),
  extractBearerToken: () => null,
}));

vi.mock('@/src/infrastructure/supabase/studentAuthRepository', () => ({
  createStudentAuthService: () => activeWorld!.studentAuthService,
}));

vi.mock('@/src/infrastructure/supabase/studentDashboardRepository', () => ({
  createStudentDashboardService: () => activeWorld!.studentDashboardService,
}));

vi.mock('@/src/infrastructure/supabase/studentMocksRepository', () => ({
  createStudentMocksService: () => activeWorld!.studentMocksService,
}));

vi.mock('@/src/infrastructure/supabase/attemptSubmissionRepository', () => ({
  createSubmissionServiceForUser: () => activeWorld!.attemptSubmissionService,
}));

vi.mock('@/src/infrastructure/supabase/studentPracticeSessionRepository', () => ({
  createStudentPracticeSessionServiceForUser: () => activeWorld!.practiceSessionService,
}));

vi.mock('@/src/infrastructure/supabase/studentResultsRepository', () => ({
  createStudentResultsServiceForUser: () => activeWorld!.studentResultsService,
}));

import { POST as loginPost } from '@/app/api/auth/student/login/route';
import { GET as dashboardGet } from '@/app/api/student/dashboard/route';
import { GET as mocksGet } from '@/app/api/student/mocks/route';
import { GET as mockDetailGet } from '@/app/api/student/mocks/[paperId]/route';
import { POST as attemptsPost } from '@/app/api/attempts/route';
import { PATCH as syncAttemptPatch } from '@/app/api/attempts/[attemptId]/sync/route';
import { POST as submitAttemptPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { GET as attemptResultGet } from '@/app/api/student/results/[attemptId]/route';
import { POST as practiceStartPost } from '@/app/api/student/practice-sessions/route';
import { GET as practiceSessionGet } from '@/app/api/student/practice-sessions/[sessionId]/route';
import { PATCH as practiceSyncPatch } from '@/app/api/student/practice-sessions/[sessionId]/sync/route';
import { POST as practiceSubmitPost } from '@/app/api/student/practice-sessions/[sessionId]/submit/route';

async function startLiveNextHttpServer(originPlaceholder: { origin: string }): Promise<{
  server: http.Server;
  baseUrl: string;
}> {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', originPlaceholder.origin);
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string') headers.set(k, v);
        else if (Array.isArray(v)) headers.set(k, v.join(', '));
      }

      const nextReq = new NextRequest(url.toString(), {
        method: req.method ?? 'GET',
        headers,
        ...(rawBody && req.method !== 'GET' ? { body: rawBody } : {}),
      });

      const pathname = url.pathname;
      let nextRes: Response;
      if (req.method === 'POST' && pathname === '/api/auth/student/login') {
        nextRes = await loginPost(nextReq);
      } else if (req.method === 'GET' && pathname === '/api/student/dashboard') {
        nextRes = await dashboardGet(nextReq);
      } else if (req.method === 'GET' && pathname === '/api/student/mocks') {
        nextRes = await mocksGet(nextReq);
      } else if (req.method === 'GET' && /^\/api\/student\/mocks\/([^/]+)$/.test(pathname)) {
        const paperId = decodeURIComponent(
          pathname.match(/^\/api\/student\/mocks\/([^/]+)$/)![1]!
        );
        nextRes = await mockDetailGet(nextReq, { params: Promise.resolve({ paperId }) });
      } else if (req.method === 'POST' && pathname === '/api/attempts') {
        nextRes = await attemptsPost(nextReq);
      } else if (req.method === 'PATCH' && /^\/api\/attempts\/([^/]+)\/sync$/.test(pathname)) {
        const attemptId = decodeURIComponent(
          pathname.match(/^\/api\/attempts\/([^/]+)\/sync$/)![1]!
        );
        if (injectFirstSyncConflict && !injectedConflictAttemptIds.has(attemptId)) {
          injectedConflictAttemptIds.add(attemptId);
          nextRes = new Response(JSON.stringify({ error: 'Simulated transient sync conflict' }), {
            status: 409,
            headers: { 'content-type': 'application/json' },
          });
        } else {
          nextRes = await syncAttemptPatch(nextReq, { params: Promise.resolve({ attemptId }) });
        }
      } else if (req.method === 'POST' && /^\/api\/attempts\/([^/]+)\/submit$/.test(pathname)) {
        const attemptId = decodeURIComponent(
          pathname.match(/^\/api\/attempts\/([^/]+)\/submit$/)![1]!
        );
        nextRes = await submitAttemptPost(nextReq, { params: Promise.resolve({ attemptId }) });
      } else if (req.method === 'GET' && /^\/api\/student\/results\/([^/]+)$/.test(pathname)) {
        const attemptId = decodeURIComponent(
          pathname.match(/^\/api\/student\/results\/([^/]+)$/)![1]!
        );
        nextRes = await attemptResultGet(nextReq, { params: Promise.resolve({ attemptId }) });
      } else if (req.method === 'POST' && pathname === '/api/student/practice-sessions') {
        nextRes = await practiceStartPost(nextReq);
      } else if (
        req.method === 'GET' &&
        /^\/api\/student\/practice-sessions\/([^/]+)$/.test(pathname)
      ) {
        const sessionId = decodeURIComponent(
          pathname.match(/^\/api\/student\/practice-sessions\/([^/]+)$/)![1]!
        );
        nextRes = await practiceSessionGet(nextReq, { params: Promise.resolve({ sessionId }) });
      } else if (
        req.method === 'PATCH' &&
        /^\/api\/student\/practice-sessions\/([^/]+)\/sync$/.test(pathname)
      ) {
        const sessionId = decodeURIComponent(
          pathname.match(/^\/api\/student\/practice-sessions\/([^/]+)\/sync$/)![1]!
        );
        nextRes = await practiceSyncPatch(nextReq, { params: Promise.resolve({ sessionId }) });
      } else if (
        req.method === 'POST' &&
        /^\/api\/student\/practice-sessions\/([^/]+)\/submit$/.test(pathname)
      ) {
        const sessionId = decodeURIComponent(
          pathname.match(/^\/api\/student\/practice-sessions\/([^/]+)\/submit$/)![1]!
        );
        nextRes = await practiceSubmitPost(nextReq, { params: Promise.resolve({ sessionId }) });
      } else if (req.method === 'GET' && pathname === '/api/student/analytics/unified') {
        nextRes = new Response(
          JSON.stringify({
            summary: { totalCompleted: 1, mockCount: 0, practiceCount: 1 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      } else {
        nextRes = new Response(JSON.stringify({ error: `Not found: ${pathname}` }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      }

      res.statusCode = nextRes.status;
      const anyHeaders = nextRes.headers as unknown as { getSetCookie?: () => string[] };
      const setCookies =
        typeof anyHeaders.getSetCookie === 'function' ? anyHeaders.getSetCookie() : [];
      if (setCookies.length > 0) {
        res.setHeader('set-cookie', setCookies);
      }
      nextRes.headers.forEach((v, k) => {
        if (k.toLowerCase() !== 'set-cookie') {
          res.setHeader(k, v);
        }
      });
      const text = await nextRes.text();
      res.end(text);
    } catch (err) {
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Internal error' }));
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Expected TCP port address');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  originPlaceholder.origin = baseUrl;
  return { server, baseUrl };
}

describe('Phase 5.2 Live Staging Runner, Lifecycle, Cancellation & Fail-Closed Gates (TDD)', () => {
  const originalEnv = { ...process.env };
  let tempReportDir = '';
  let runningServer: http.Server | null = null;

  beforeEach(() => {
    tempReportDir = mkdtempSync(path.join(tmpdir(), 'p52-live-'));
    injectFirstSyncConflict = false;
    injectedConflictAttemptIds.clear();
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://load-smoke-staging.supabase.local';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'load-smoke-anon-key';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'load-smoke-service-role-secret-only';
    process.env.STUDENT_SESSION_SECRET = 'phase5-load-test-session-secret-min-32-chars!!';
    process.env.EXAM_PORTAL_ALLOW_PROVISIONAL_ONBOARDING = 'true';
    process.env.EXAM_PORTAL_TRUSTED_PROXY_MODE = 'xff_rightmost';
    process.env.EXAM_PORTAL_TRUSTED_PROXY_HOPS = '1';
  });

  afterEach(async () => {
    if (runningServer) {
      await new Promise<void>((resolve) => runningServer!.close(() => resolve()));
      runningServer = null;
    }
    if (tempReportDir) {
      rmSync(tempReportDir, { recursive: true, force: true });
    }
    activeWorld = null;
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('executes genuine local TCP HTTP validation across Scenarios A-E with retries, resume parity, seed/cleanup verification, and redacted reports', async () => {
    const originHolder = { origin: 'http://127.0.0.1:3100' };
    const { server, baseUrl } = await startLiveNextHttpServer(originHolder);
    runningServer = server;
    process.env.APP_ORIGIN = baseUrl;
    injectFirstSyncConflict = true;

    activeWorld = await createInProcessSimulationWorld({
      studentCount: 10,
      questionCount: 10,
      targetClass: 6,
      runPrefix: 'p52http',
    });

    const lifecycleLog: string[] = [];
    const result = await runLiveLoadValidation({
      runId: 'p52http',
      profileId: 'smoke',
      targetEnv: 'local',
      targetUrl: baseUrl,
      networkMode: 'distributed_clients',
      operator: 'vitest-ci',
      triggerSource: 'local_test',
      outDir: tempReportDir,
      paperId: activeWorld.paperFixture.paperId,
      subjectId: activeWorld.paperFixture.subjectId,
      questionCount: 10,
      syncWavesPerStudent: 2,
      stagingAllowlistOverride: [baseUrl],
      localAllowlistOverride: [baseUrl],
      forceExpiryForAttempt: (attemptId) => activeWorld!.forceAttemptExpiry(attemptId),
      onPayloadInspected: (label, payload) => {
        if (!label.startsWith('postSubmit')) {
          assertNoAnswerKeyLeak(payload, label);
        }
      },
      lifecycleHooks: {
        seed: async (ctx) => {
          lifecycleLog.push(`seed:${ctx.manifest.runId}`);
        },
        collectPgTelemetry: async () => {
          lifecycleLog.push('pg');
          return {
            activeConnections: 6,
            longRunningQueries: 0,
            lockWaits: 0,
            duplicateActiveAttempts: 0,
            duplicateEvaluations: 0,
            duplicateActivePracticeSessions: 0,
          };
        },
        cleanup: async (ctx) => {
          lifecycleLog.push(`cleanup:${ctx.manifest.runId}`);
        },
        verifyCleanup: async (): Promise<SyntheticCleanupVerificationCounts> => {
          lifecycleLog.push('verify');
          return ZERO_CLEANUP_COUNTS;
        },
      },
    });

    expect(result.executed).toBe(true);
    expect(result.cleanupStatus).toBe('VERIFIED');
    expect(result.cleanupVerified).toBe(true);
    expect(lifecycleLog).toEqual(['seed:p52http', 'pg', 'cleanup:p52http', 'verify']);
    expect(result.simulation).not.toBeNull();
    expect(result.simulation!.metrics.totalStudentsSimulated).toBe(10);
    expect(result.simulation!.metrics.syncRetriesTotal).toBeGreaterThanOrEqual(1);
    expect(result.simulation!.metrics.unacknowledgedSyncRequests).toBe(0);
    expect(result.simulation!.metrics.acknowledgedResponseLoss).toBe(0);
    expect(result.simulation!.metrics.resumeOrderMismatches).toBe(0);
    expect(result.simulation!.metrics.markedForReviewVerifiedCount).toBeGreaterThanOrEqual(1);
    expect(result.simulation!.metrics.postSubmitResultsVerifiedCount).toBe(8);
    expect(result.simulation!.metrics.httpStatusCounts.status2xx).toBeGreaterThan(20);
    expect(result.sloEvaluation.requestsPerSecond).toBeGreaterThan(0);
    expect(result.sloEvaluation.checks.inTestQuestionNavigation.status).toBe('UNMEASURED');

    expect(existsSync(result.jsonReportPath)).toBe(true);
    expect(existsSync(result.markdownReportPath)).toBe(true);
    const jsonReport = JSON.parse(readFileSync(result.jsonReportPath, 'utf8'));
    assertLoadArtifactSafe(jsonReport);
    const mdReport = readFileSync(result.markdownReportPath, 'utf8');
    expect(mdReport).toContain('p52http');
    expect(mdReport).not.toContain('482915');
    expect(mdReport).not.toContain('load-smoke-service-role-secret-only');
  }, 30_000);

  it('fails closed with BLOCKED status when targeting staging before OD-TEST-02 allowlist & architecture decisions are approved and does not report cleanup VERIFIED', async () => {
    const seededCalled = vi.fn();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const result = await runLiveLoadValidation({
      runId: 'p52blk',
      profileId: 'mvp_acceptance_500',
      targetEnv: 'staging',
      targetUrl: 'https://staging.exam-portal.invalid',
      allowStagingRun: true,
      networkMode: 'shared_nat_school',
      operator: 'vitest-ci',
      triggerSource: 'manual_dispatch',
      outDir: tempReportDir,
      lifecycleHooks: {
        seed: seededCalled,
      },
    });

    expect(seededCalled).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.executed).toBe(false);
    expect(result.cleanupStatus).toBe('NOT_REQUIRED');
    expect(result.cleanupVerified).toBe(false);
    expect(result.sloEvaluation.overallStatus).toBe('BLOCKED');
    expect(result.blockers).toEqual(
      expect.arrayContaining(['OD-TEST-02', 'OD-ARCH-01', 'OD-TEST-01'])
    );
    expect(existsSync(result.jsonReportPath)).toBe(true);
    expect(readFileSync(result.markdownReportPath, 'utf8')).toContain('BLOCKED');
    expect(readFileSync(result.markdownReportPath, 'utf8')).toContain('NOT_REQUIRED');
  });

  it('requires mandatory lifecycle hooks in approved staging mode and handles partial seed failures via confirmed partial manifest', async () => {
    const missingHooksRes = await runLiveLoadValidation({
      runId: 'p52nohook',
      profileId: 'smoke',
      targetEnv: 'staging',
      targetUrl: 'https://approved-ephemeral-staging.example.invalid',
      allowStagingRun: true,
      stagingAllowlistOverride: ['https://approved-ephemeral-staging.example.invalid'],
      openDecisionsApproved: true,
      outDir: tempReportDir,
    });
    expect(missingHooksRes.executed).toBe(false);
    expect(missingHooksRes.cleanupStatus).toBe('NOT_REQUIRED');
    expect(missingHooksRes.sloEvaluation.overallStatus).toBe('NOT_EXECUTED');

    const cleanedManifests: string[] = [];
    const partialRes = await runLiveLoadValidation({
      runId: 'p52partseed',
      profileId: 'smoke',
      targetEnv: 'local',
      targetUrl: 'http://127.0.0.1:3100',
      localAllowlistOverride: ['http://127.0.0.1:3100'],
      outDir: tempReportDir,
      lifecycleHooks: {
        seed: async (ctx) => {
          throw new PartialSeedFailureError('Stage 2 insert failed after students 1..2 committed', {
            ...ctx.manifest,
            studentIds: ctx.manifest.studentIds.slice(0, 2),
            usernames: ctx.manifest.usernames.slice(0, 2),
          });
        },
        cleanup: async (ctx) => {
          cleanedManifests.push(...ctx.manifest.studentIds);
        },
        verifyCleanup: async () => ZERO_CLEANUP_COUNTS,
      },
    });
    expect(cleanedManifests).toHaveLength(2);
    expect(partialRes.executed).toBe(false);
    expect(partialRes.cleanupStatus).toBe('VERIFIED');
    expect(partialRes.sloEvaluation.overallStatus).toBe('NOT_EXECUTED');
  });

  it('handles cancellation, HTTP failures, cleanup failures, and immutable residuals requiring DB reset distinctly', async () => {
    const controller = new AbortController();
    const cleanupSpy = vi.fn(async () => {});

    const abortedRes = await runLiveLoadValidation({
      runId: 'p52abort',
      profileId: 'smoke',
      targetEnv: 'local',
      targetUrl: 'http://127.0.0.1:3100',
      localAllowlistOverride: ['http://127.0.0.1:3100'],
      outDir: tempReportDir,
      abortSignal: controller.signal,
      lifecycleHooks: {
        seed: async () => {
          controller.abort('operator_cancelled');
        },
        cleanup: cleanupSpy,
        verifyCleanup: async () => ZERO_CLEANUP_COUNTS,
      },
    });

    expect(cleanupSpy).toHaveBeenCalledTimes(1);
    expect(abortedRes.cancelled).toBe(true);
    expect(abortedRes.cleanupStatus).toBe('VERIFIED');
    expect(abortedRes.sloEvaluation.overallStatus).toBe('CANCELLED');

    const leakedCleanupRes = await runLiveLoadValidation({
      runId: 'p52leak',
      profileId: 'smoke',
      targetEnv: 'local',
      targetUrl: 'http://127.0.0.1:3100',
      localAllowlistOverride: ['http://127.0.0.1:3100'],
      outDir: tempReportDir,
      abortSignal: AbortSignal.abort('stop_before_exec'),
      lifecycleHooks: {
        cleanup: async () => {},
        verifyCleanup: async () => ({
          ...ZERO_CLEANUP_COUNTS,
          remaining_credentials: 3,
          remaining_auth_sessions: 1,
          remaining_profiles: 3,
        }),
      },
    });

    expect(leakedCleanupRes.cleanupVerified).toBe(false);
    expect(leakedCleanupRes.cleanupStatus).toBe('FAILED');
    expect(leakedCleanupRes.sloEvaluation.overallStatus).toBe('CLEANUP_FAILED');

    const immutableRes = await runLiveLoadValidation({
      runId: 'p52immut',
      profileId: 'smoke',
      targetEnv: 'local',
      targetUrl: 'http://127.0.0.1:3100',
      localAllowlistOverride: ['http://127.0.0.1:3100'],
      outDir: tempReportDir,
      requestedVus: 10,
      abortSignal: AbortSignal.abort('post_run_sim'),
      lifecycleHooks: {
        cleanup: async () => {},
        verifyCleanup: async () => ({
          ...ZERO_CLEANUP_COUNTS,
          immutable_attempt_evaluations: 2,
          immutable_practice_sessions: 1,
        }),
      },
    });
    expect(immutableRes.cleanupStatus).toBe('REQUIRES_DB_RESET');
    expect(immutableRes.cleanupVerified).toBe(false);

    const httpFailRes = await runLiveLoadValidation({
      runId: 'p52httpfail',
      profileId: 'smoke',
      targetEnv: 'local',
      targetUrl: 'http://127.0.0.1:3100',
      localAllowlistOverride: ['http://127.0.0.1:3100'],
      outDir: tempReportDir,
      executor: async () => {
        throw new Error('ECONNREFUSED 127.0.0.1:3100');
      },
      lifecycleHooks: {
        seed: async () => {},
        cleanup: async () => {},
        verifyCleanup: async () => ZERO_CLEANUP_COUNTS,
      },
    });
    expect(httpFailRes.executed).toBe(false);
    expect(httpFailRes.cleanupStatus).toBe('VERIFIED');
    expect(httpFailRes.sloEvaluation.overallStatus).toBe('FAIL');
  });

  it('verifies PostgreSQL adapter isolation, connection errors, P0409 collision detection, missing pg_stat_statements, and CLI exit contracts', async () => {
    expect(() =>
      createPsqlDatabaseAdapter({
        connectionString: 'postgres://postgres:pw@db.exam-portal.vercel.app:5432/postgres',
      })
    ).toThrow(/production/i);

    const p0409CleanupSpy = vi.fn(async () => {});
    const p0409Res = await runLiveLoadValidation({
      runId: 'p52p0409',
      profileId: 'smoke',
      targetEnv: 'local',
      targetUrl: 'http://127.0.0.1:3100',
      localAllowlistOverride: ['http://127.0.0.1:3100'],
      outDir: tempReportDir,
      lifecycleHooks: {
        seed: async () => {
          throw new Error('P0409 Refusing load seed: pre-existing exam conflict');
        },
        cleanup: p0409CleanupSpy,
      },
    });
    expect(p0409Res.sloEvaluation.overallStatus).toBe('NOT_EXECUTED');
    expect(p0409CleanupSpy).not.toHaveBeenCalled();

    const brokenDb = createPsqlDatabaseAdapter({
      connectionString: 'postgres://postgres:pw@127.0.0.1:5432/staging_ephemeral',
      runSqlCommand: async () => {
        throw new Error('could not connect to server: Connection refused');
      },
    });
    await expect(brokenDb.verifyDatabaseIsolation()).rejects.toThrow(/Connection refused/);

    const missingExtAdapter = createPsqlDatabaseAdapter({
      connectionString: 'postgres://postgres:pw@127.0.0.1:5432/staging_ephemeral',
      expectedDatabaseName: 'staging_ephemeral',
      runSqlCommand: async (sql) => {
        if (sql.includes('AS db_name')) {
          return JSON.stringify([{ db_name: 'staging_ephemeral', pg_version: 'PostgreSQL 16.4' }]);
        }
        return JSON.stringify([
          {
            active_connections: 5,
            long_running_queries: 0,
            lock_waits: 0,
            pool_num_backends: 5,
            xact_rollbacks: 0,
            deadlocks: 0,
            duplicate_active_attempts: 0,
            duplicate_evaluations: 0,
            duplicate_active_practice_sessions: 0,
            active_auth_sessions: 4,
            has_pg_stat_statements: false,
          },
        ]);
      },
    });
    const isolation = await missingExtAdapter.verifyDatabaseIsolation();
    expect(isolation.databaseName).toBe('staging_ephemeral');
    const telemetry = await missingExtAdapter.collectPgTelemetry();
    expect(telemetry.pgStatStatementsStatus).toBe('UNMEASURED');
    expect(telemetry.activeConnections).toBe(5);
    expect(telemetry.duplicateEvaluations).toBe(0);

    // Cross-ref / cross-operator DB lock contention must block BEFORE seed or HTTP traffic and always release held locks
    const releaseSpy = vi.fn(async () => {});
    const lockBusySeedSpy = vi.fn(async () => {});
    const lockBusyRes = await runLiveLoadValidation({
      runId: 'p52dblock',
      profileId: 'smoke',
      targetEnv: 'staging',
      targetUrl: 'https://approved-ephemeral-staging.example.invalid',
      allowStagingRun: true,
      stagingAllowlistOverride: ['https://approved-ephemeral-staging.example.invalid'],
      openDecisionsApproved: true,
      outDir: tempReportDir,
      lifecycleHooks: {
        acquireRunOwnershipLock: async () => {
          throw new Error('Database busy: another active load-test run already holds the PostgreSQL lifecycle ownership lock.');
        },
        seed: lockBusySeedSpy,
        collectPgTelemetry: async () => telemetry,
        cleanup: async () => {},
        verifyCleanup: async () => ZERO_CLEANUP_COUNTS,
      },
    });
    expect(lockBusySeedSpy).not.toHaveBeenCalled();
    expect(lockBusyRes.executed).toBe(false);
    expect(lockBusyRes.sloEvaluation.overallStatus).toBe('NOT_EXECUTED');

    const cancelController = new AbortController();
    const lockHeldAbortRes = await runLiveLoadValidation({
      runId: 'p52lockrel',
      profileId: 'smoke',
      targetEnv: 'local',
      targetUrl: 'http://127.0.0.1:3100',
      localAllowlistOverride: ['http://127.0.0.1:3100'],
      outDir: tempReportDir,
      abortSignal: cancelController.signal,
      lifecycleHooks: {
        acquireRunOwnershipLock: async () => ({ runId: 'p52lockrel', release: releaseSpy }),
        seed: async () => {
          cancelController.abort('cancel_with_lock');
        },
        cleanup: async () => {},
        verifyCleanup: async () => ZERO_CLEANUP_COUNTS,
      },
    });
    expect(lockHeldAbortRes.sloEvaluation.overallStatus).toBe('CANCELLED');
    expect(releaseSpy).toHaveBeenCalledTimes(1);

    // Invoke real CLI script against blocked staging target -> must exit non-zero and emit BLOCKED report without "Preflight ready"
    let cliExit = 0;
    let cliStdout = '';
    try {
      const res = await execFileAsync('node', [
        'scripts/run-live-load.mjs',
        '--run-id',
        'p52clicheck',
        '--target-env',
        'staging',
        '--target-url',
        'https://staging.exam-portal.invalid',
        '--allow-staging',
        'true',
        '--vus',
        '10',
        '--duration',
        '10',
        '--out-dir',
        tempReportDir,
      ]);
      cliStdout = res.stdout;
    } catch (err: unknown) {
      const e = err as { code?: number; stdout?: string; stderr?: string };
      cliExit = e.code ?? 1;
      cliStdout = `${e.stdout ?? ''}\n${e.stderr ?? ''}`;
    }
    expect(cliExit).not.toBe(0);
    expect(cliStdout).not.toContain('Preflight ready');
    expect(cliStdout).toContain('BLOCKED');
    const cliReport = JSON.parse(
      readFileSync(path.join(tempReportDir, 'load-validation-p52clicheck.json'), 'utf8')
    );
    expect(cliReport.sloEvaluation.overallStatus).toBe('BLOCKED');
    expect(cliReport.cleanupStatus).toBe('NOT_REQUIRED');
  });
});