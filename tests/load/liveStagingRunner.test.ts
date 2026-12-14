import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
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
import { runLiveLoadValidation } from '@/load-tests/lib/liveRunner';
import { assertNoAnswerKeyLeak } from '@/src/application/dto/serverAssertions';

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
          return {
            remaining_credentials: 0,
            remaining_auth_sessions: 0,
            remaining_profiles: 0,
            remaining_exams: 0,
            remaining_subjects: 0,
            remaining_test_papers: 0,
            immutable_attempt_evaluations: 0,
            immutable_practice_sessions: 0,
            immutable_question_versions: 0,
          };
        },
      },
    });

    expect(result.executed).toBe(true);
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

    expect(existsSync(result.jsonReportPath)).toBe(true);
    expect(existsSync(result.markdownReportPath)).toBe(true);
    const jsonReport = JSON.parse(readFileSync(result.jsonReportPath, 'utf8'));
    assertLoadArtifactSafe(jsonReport);
    const mdReport = readFileSync(result.markdownReportPath, 'utf8');
    expect(mdReport).toContain('p52http');
    expect(mdReport).not.toContain('482915');
    expect(mdReport).not.toContain('load-smoke-service-role-secret-only');
  }, 30_000);

  it('fails closed with BLOCKED status when targeting staging before OD-TEST-02 allowlist & architecture decisions are approved', async () => {
    const seededCalled = vi.fn();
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
    expect(result.executed).toBe(false);
    expect(result.sloEvaluation.overallStatus).toBe('BLOCKED');
    expect(result.blockers).toEqual(
      expect.arrayContaining(['OD-TEST-02', 'OD-ARCH-01', 'OD-TEST-01'])
    );
    expect(existsSync(result.jsonReportPath)).toBe(true);
    expect(readFileSync(result.markdownReportPath, 'utf8')).toContain('BLOCKED');
  });

  it('runs cleanup and emits partial report when aborted/cancelled mid-run, and fails closed if cleanup leaks residual records', async () => {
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
        verifyCleanup: async () => ({
          remaining_credentials: 0,
          remaining_auth_sessions: 0,
          remaining_profiles: 0,
          remaining_exams: 0,
          remaining_subjects: 0,
          remaining_test_papers: 0,
          immutable_attempt_evaluations: 0,
          immutable_practice_sessions: 0,
          immutable_question_versions: 0,
        }),
      },
    });

    expect(cleanupSpy).toHaveBeenCalledTimes(1);
    expect(abortedRes.cancelled).toBe(true);
    expect(abortedRes.cleanupVerified).toBe(true);
    expect(abortedRes.sloEvaluation.overallStatus).toBe('FAIL');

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
          remaining_credentials: 3,
          remaining_auth_sessions: 1,
          remaining_profiles: 3,
          remaining_exams: 0,
          remaining_subjects: 0,
          remaining_test_papers: 0,
          immutable_attempt_evaluations: 0,
          immutable_practice_sessions: 0,
          immutable_question_versions: 0,
        }),
      },
    });

    expect(leakedCleanupRes.cleanupVerified).toBe(false);
    expect(leakedCleanupRes.sloEvaluation.overallStatus).toBe('FAIL');
  });
});