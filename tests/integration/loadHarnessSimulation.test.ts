import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

import { assertLoadArtifactSafe } from '@/load-tests/lib/fixtures';
import {
  createInProcessSimulationWorld,
  type InProcessSimulationWorld,
} from '@/load-tests/lib/inProcessWorld';
import {
  runConcurrentCbtLoadSimulation,
  type RouteHttpExecutor,
} from '@/load-tests/lib/smokeRunner';
import { assertNoAnswerKeyLeak } from '@/src/application/dto/serverAssertions';
import { extractClientIp } from '@/lib/studentAuthServer';

let activeWorld: InProcessSimulationWorld | null = null;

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

function applyResponseCookies(res: Response, jar: Map<string, string>): void {
  const anyHeaders = res.headers as unknown as { getSetCookie?: () => string[] };
  const setCookies =
    typeof anyHeaders.getSetCookie === 'function'
      ? anyHeaders.getSetCookie()
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie')!]
        : [];
  for (const raw of setCookies) {
    const first = raw.split(';')[0]?.trim();
    if (!first) continue;
    const eq = first.indexOf('=');
    if (eq > 0) {
      jar.set(first.slice(0, eq).trim(), decodeURIComponent(first.slice(eq + 1).trim()));
    }
  }
}

function createNextRouteExecutor(): RouteHttpExecutor {
  return async (spec, cookieJar) => {
    const cookieHeader = Array.from(cookieJar.entries())
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('; ');

    const req = new NextRequest(spec.url, {
      method: spec.method,
      headers: {
        ...spec.headers,
        ...(cookieHeader ? { cookie: cookieHeader } : {}),
      },
      ...(spec.body ? { body: JSON.stringify(spec.body) } : {}),
    });

    const pathname = new URL(spec.url).pathname;
    let res: Response;

    if (spec.method === 'POST' && pathname === '/api/auth/student/login') {
      res = await loginPost(req);
    } else if (spec.method === 'GET' && pathname === '/api/student/dashboard') {
      res = await dashboardGet(req);
    } else if (spec.method === 'GET' && pathname === '/api/student/mocks') {
      res = await mocksGet(req);
    } else if (spec.method === 'GET' && /^\/api\/student\/mocks\/([^/]+)$/.test(pathname)) {
      const paperId = decodeURIComponent(
        pathname.match(/^\/api\/student\/mocks\/([^/]+)$/)![1]!
      );
      res = await mockDetailGet(req, { params: Promise.resolve({ paperId }) });
    } else if (spec.method === 'POST' && pathname === '/api/attempts') {
      res = await attemptsPost(req);
    } else if (spec.method === 'PATCH' && /^\/api\/attempts\/([^/]+)\/sync$/.test(pathname)) {
      const attemptId = decodeURIComponent(pathname.match(/^\/api\/attempts\/([^/]+)\/sync$/)![1]!);
      res = await syncAttemptPatch(req, { params: Promise.resolve({ attemptId }) });
    } else if (spec.method === 'POST' && /^\/api\/attempts\/([^/]+)\/submit$/.test(pathname)) {
      const attemptId = decodeURIComponent(pathname.match(/^\/api\/attempts\/([^/]+)\/submit$/)![1]!);
      res = await submitAttemptPost(req, { params: Promise.resolve({ attemptId }) });
    } else if (spec.method === 'GET' && /^\/api\/student\/results\/([^/]+)$/.test(pathname)) {
      const attemptId = decodeURIComponent(
        pathname.match(/^\/api\/student\/results\/([^/]+)$/)![1]!
      );
      res = await attemptResultGet(req, { params: Promise.resolve({ attemptId }) });
    } else if (spec.method === 'POST' && pathname === '/api/student/practice-sessions') {
      res = await practiceStartPost(req);
    } else if (
      spec.method === 'GET' &&
      /^\/api\/student\/practice-sessions\/([^/]+)$/.test(pathname)
    ) {
      const sessionId = decodeURIComponent(
        pathname.match(/^\/api\/student\/practice-sessions\/([^/]+)$/)![1]!
      );
      res = await practiceSessionGet(req, { params: Promise.resolve({ sessionId }) });
    } else if (
      spec.method === 'PATCH' &&
      /^\/api\/student\/practice-sessions\/([^/]+)\/sync$/.test(pathname)
    ) {
      const sessionId = decodeURIComponent(
        pathname.match(/^\/api\/student\/practice-sessions\/([^/]+)\/sync$/)![1]!
      );
      res = await practiceSyncPatch(req, { params: Promise.resolve({ sessionId }) });
    } else if (
      spec.method === 'POST' &&
      /^\/api\/student\/practice-sessions\/([^/]+)\/submit$/.test(pathname)
    ) {
      const sessionId = decodeURIComponent(
        pathname.match(/^\/api\/student\/practice-sessions\/([^/]+)\/submit$/)![1]!
      );
      res = await practiceSubmitPost(req, { params: Promise.resolve({ sessionId }) });
    } else if (spec.method === 'GET' && pathname === '/api/student/analytics/unified') {
      res = new Response(JSON.stringify({ summary: { totalCompleted: 1 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    } else {
      throw new Error(`Unhandled simulation route: ${spec.method} ${pathname}`);
    }

    applyResponseCookies(res, cookieJar);
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }

    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    return { status: res.status, headers, body };
  };
}

describe('Phase 5.1 Concurrent CBT Route & Lifecycle Load Simulation (TDD)', () => {
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://load-smoke-staging.supabase.local';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'load-smoke-anon-key';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'load-smoke-service-role-secret-only';
    process.env.STUDENT_SESSION_SECRET = 'phase5-load-test-session-secret-min-32-chars!!';
    process.env.EXAM_PORTAL_ALLOW_PROVISIONAL_ONBOARDING = 'true';
    process.env.APP_ORIGIN = 'http://127.0.0.1:3100';

    activeWorld = await createInProcessSimulationWorld({
      studentCount: 25,
      questionCount: 20,
      targetClass: 6,
      runPrefix: 'sim25',
    });
  });

  afterEach(() => {
    activeWorld = null;
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('executes shared_nat_school mode without spoofed forwarding headers and observes per-IP 429 rate limits past student #20', async () => {
    const world = activeWorld!;
    const result = await runConcurrentCbtLoadSimulation({
      profileId: 'smoke',
      runPrefix: 'sim25',
      targetUrl: 'http://127.0.0.1:3100',
      targetEnv: 'local',
      networkMode: 'shared_nat_school',
      allowRateLimitBlocks: true,
      cbtStudents: 25,
      practiceStudents: 0,
      syncWavesPerStudent: 1,
      paperId: world.paperFixture.paperId,
      subjectId: world.paperFixture.subjectId,
      executor: createNextRouteExecutor(),
      inspectInvariants: () => world.inspectInvariants(),
    });

    // Finding 6: School/lab single-NAT IP trips perIp maxAttempts=20 rate limiting cleanly for students >20
    expect(result.metrics.loginSuccessCount).toBe(20);
    expect(result.metrics.loginRateLimitedCount).toBe(5);
    assertLoadArtifactSafe(result);
  });

  it('blocks spoofed X-Forwarded-For bypass by default and extracts right-most hop under xff_rightmost', () => {
    delete process.env.EXAM_PORTAL_TRUSTED_PROXY_MODE;
    const spoofedReq = new NextRequest('http://127.0.0.1:3100/api/auth/student/login', {
      method: 'POST',
      headers: {
        'x-forwarded-for': '203.0.113.99, 10.0.0.5',
      },
    });
    expect(extractClientIp(spoofedReq)).toBe('direct-unverified');

    process.env.EXAM_PORTAL_TRUSTED_PROXY_MODE = 'xff_rightmost';
    process.env.EXAM_PORTAL_TRUSTED_PROXY_HOPS = '1';
    expect(extractClientIp(spoofedReq)).toBe('10.0.0.5');
  });

  it('executes 100-student disjoint distributed baseline (90 CBT + 10 Practice = 100 total) with explicit sync accounting', async () => {
    process.env.EXAM_PORTAL_TRUSTED_PROXY_MODE = 'xff_rightmost';
    process.env.EXAM_PORTAL_TRUSTED_PROXY_HOPS = '1';
    activeWorld = await createInProcessSimulationWorld({
      studentCount: 100,
      questionCount: 50,
      targetClass: 6,
      runPrefix: 'b100',
    });
    const world = activeWorld;

    const result = await runConcurrentCbtLoadSimulation({
      profileId: 'baseline_100',
      runPrefix: 'b100',
      targetUrl: 'http://127.0.0.1:3100',
      targetEnv: 'local',
      networkMode: 'distributed_clients',
      cbtStudents: 90,
      practiceStudents: 10,
      syncWavesPerStudent: 3,
      paperId: world.paperFixture.paperId,
      subjectId: world.paperFixture.subjectId,
      executor: createNextRouteExecutor(),
      forceExpiryForAttempt: (attemptId) => world.forceAttemptExpiry(attemptId),
      inspectInvariants: () => world.inspectInvariants(),
      onPayloadInspected: (label, payload) => {
        assertNoAnswerKeyLeak(payload, label);
      },
    });

    expect(result.executed).toBe(true);
    // Finding 3: Total concurrent students = 90 + 10 = 100 (disjoint accounts)
    expect(result.metrics.totalStudentsSimulated).toBe(100);
    expect(result.metrics.cbtStudentsSimulated).toBe(90);
    expect(result.metrics.practiceStudentsSimulated).toBe(10);
    expect(result.metrics.duplicateActiveAttempts).toBe(0);
    expect(result.metrics.duplicateLogicalQuestions).toBe(0);

    // Finding 1: Explicit sync accounting
    expect(result.metrics.syncRequestsTotal).toBe(270);
    expect(result.metrics.syncAcknowledgedTotal).toBe(270);
    expect(result.metrics.unacknowledgedSyncRequests).toBe(0);
    expect(result.metrics.acknowledgedResponseLoss).toBe(0);

    expect(result.metrics.duplicateEvaluations).toBe(0);
    expect(result.metrics.practiceIsolationViolations).toBe(0);
    expect(result.metrics.staleSessionConflictsDetected).toBeGreaterThanOrEqual(10);
    expect(result.metrics.idempotentSubmitRetriesVerified).toBeGreaterThanOrEqual(20);
    expect(result.metrics.timeExpiredPreservedAckCount).toBeGreaterThanOrEqual(15);
    expect(result.metrics.compressedQuestionPayloadBytes).toBeLessThan(1_048_576);

    const inv = world.inspectInvariants();
    expect(inv.totalFormalAttempts).toBe(90);
    expect(inv.totalEvaluations).toBe(90);
    expect(inv.totalPracticeSessions).toBe(10);

    assertLoadArtifactSafe(result);
    console.info('[phase5-inprocess-baseline-100-v2]', JSON.stringify(result));
  }, 60_000);
});
