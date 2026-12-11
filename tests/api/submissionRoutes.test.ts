import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

const mockState = {
  supabaseConfigured: true,
  authenticatedUser: { userId: 'user-1', email: 'student@example.com', accessToken: 'jwt-1' } as
    | { userId: string; email: string | null; accessToken: string }
    | null,
  startOrResumeResult: {
    attemptId: 'att-1',
    paperId: 'b0000000-0000-0000-0000-000000000001',
    status: 'IN_PROGRESS',
    startedAt: '2026-12-11T10:00:00.000Z',
    expiresAt: '2026-12-11T10:25:00.000Z',
    durationMinutes: 25,
    activeSessionToken: 'tok-1',
    responses: {},
    paletteStatus: {},
    lastSyncVersion: 0,
    resumed: false,
  },
  submitResult: {
    attemptId: 'att-1',
    paperId: 'b0000000-0000-0000-0000-000000000001',
    score: 3,
    maxScore: 12,
    percentage: 25,
    correctCount: 1,
    incorrectCount: 0,
    unansweredCount: 4,
    timeTakenSeconds: 120,
    answerKey: [
      {
        questionId: 'd0000000-0000-0000-0000-000000000001',
        questionNumber: 1,
        section: 'Mathematics',
        questionText: 'Fraction?',
        userOption: 'A',
        correctOption: 'A',
        isCorrect: true,
        marks: 3,
        explanation: 'Detailed step explanation',
      },
    ],
  },
  throwError: null as Error | null,
};

vi.mock('@/lib/supabaseServer', () => ({
  isSupabaseServerConfigured: () => mockState.supabaseConfigured,
  isServiceRoleConfigured: () => mockState.supabaseConfigured,
  createPrivilegedServiceRoleClient: vi.fn(),
  createUserScopedSupabaseClient: vi.fn(),
  createPublicServerSupabaseClient: vi.fn(),
  extractBearerToken: (h: string | null | undefined) =>
    h?.startsWith('Bearer ') ? h.slice(7) : null,
}));

vi.mock('@/lib/authServer', async () => {
  const actual = await vi.importActual<typeof import('@/lib/authServer')>('@/lib/authServer');
  return {
    ...actual,
    authenticateRequest: vi.fn(async () => {
      if (!mockState.authenticatedUser) {
        throw new actual.AuthenticationError('Authentication required.');
      }
      return mockState.authenticatedUser;
    }),
  };
});

const mockStartOrResume = vi.fn(
  async (_input?: Record<string, unknown>) => {
    void _input;
    if (mockState.throwError) throw mockState.throwError;
    return mockState.startOrResumeResult;
  }
);

const mockSubmitAndEvaluate = vi.fn(
  async (_input?: Record<string, unknown>) => {
    void _input;
    if (mockState.throwError) throw mockState.throwError;
    return mockState.submitResult;
  }
);

vi.mock('@/src/infrastructure/supabase/attemptSubmissionRepository', () => ({
  createSubmissionServiceForUser: () => ({
    startOrResumeAttempt: mockStartOrResume,
    submitAndEvaluateAttempt: mockSubmitAndEvaluate,
  }),
}));

describe('Authenticated submission and attempt API routes', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalDemoFlag = process.env.ALLOW_UNAUTHENTICATED_DEMO;

  beforeEach(() => {
    vi.clearAllMocks();
    mockState.supabaseConfigured = true;
    mockState.authenticatedUser = {
      userId: 'user-1',
      email: 'student@example.com',
      accessToken: 'jwt-1',
    };
    mockState.throwError = null;
    vi.stubEnv('NODE_ENV', 'test');
    delete process.env.ALLOW_UNAUTHENTICATED_DEMO;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    if (originalNodeEnv !== undefined) vi.stubEnv('NODE_ENV', originalNodeEnv);
    if (originalDemoFlag !== undefined) {
      process.env.ALLOW_UNAUTHENTICATED_DEMO = originalDemoFlag;
    } else {
      delete process.env.ALLOW_UNAUTHENTICATED_DEMO;
    }
  });

  it('rejects unauthenticated requests with 401 across /api/submit-test, /api/attempts, and /api/attempts/[id]/submit', async () => {
    mockState.authenticatedUser = null;

    const { POST: submitLegacy } = await import('@/app/api/submit-test/route');
    const { POST: startAttempt } = await import('@/app/api/attempts/route');
    const { POST: submitCanonical } = await import(
      '@/app/api/attempts/[attemptId]/submit/route'
    );

    const res1 = await submitLegacy(
      new NextRequest('http://localhost/api/submit-test', {
        method: 'POST',
        body: JSON.stringify({ paperId: 'aissee', idempotencyKey: 'k1', responses: {} }),
      })
    );
    expect(res1.status).toBe(401);

    const res2 = await startAttempt(
      new NextRequest('http://localhost/api/attempts', {
        method: 'POST',
        body: JSON.stringify({ paperId: 'aissee' }),
      })
    );
    expect(res2.status).toBe(401);

    const res3 = await submitCanonical(
      new NextRequest('http://localhost/api/attempts/att-1/submit', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: 'k1', responses: {} }),
      }),
      { params: Promise.resolve({ attemptId: 'att-1' }) }
    );
    expect(res3.status).toBe(401);
  });

  it('rejects spoofed userId mismatch with 403 and fails closed with 503 in production when unconfigured', async () => {
    const { POST: submitLegacy } = await import('@/app/api/submit-test/route');

    const spoofRes = await submitLegacy(
      new NextRequest('http://localhost/api/submit-test', {
        method: 'POST',
        body: JSON.stringify({
          paperId: 'aissee',
          userId: 'other-user-id',
          idempotencyKey: 'k1',
          responses: {},
        }),
      })
    );
    expect(spoofRes.status).toBe(403);
    expect(mockSubmitAndEvaluate).not.toHaveBeenCalled();

    vi.stubEnv('NODE_ENV', 'production');
    process.env.ALLOW_UNAUTHENTICATED_DEMO = 'true';
    mockState.supabaseConfigured = false;
    mockState.authenticatedUser = null;

    const prodUnconfiguredRes = await submitLegacy(
      new NextRequest('http://localhost/api/submit-test', {
        method: 'POST',
        body: JSON.stringify({ paperId: 'aissee', idempotencyKey: 'k1', responses: {} }),
      })
    );
    expect(prodUnconfiguredRes.status).toBe(503);
  });

  it('requires an idempotencyKey and delegates authenticated /api/submit-test without trusting client timing', async () => {
    const { POST: submitLegacy } = await import('@/app/api/submit-test/route');

    const missingKeyRes = await submitLegacy(
      new NextRequest('http://localhost/api/submit-test', {
        method: 'POST',
        body: JSON.stringify({ paperId: 'aissee', responses: {} }),
      })
    );
    expect(missingKeyRes.status).toBe(400);

    const okRes = await submitLegacy(
      new NextRequest('http://localhost/api/submit-test', {
        method: 'POST',
        headers: { 'Idempotency-Key': 'idem-hdr-1' },
        body: JSON.stringify({
          paperId: 'aissee',
          attemptId: 'att-1',
          sessionToken: 'tok-1',
          startedAt: '1999-01-01T00:00:00.000Z',
          completedAt: '1999-01-01T00:00:01.000Z',
          responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
        }),
      })
    );

    expect(okRes.status).toBe(200);
    expect(mockSubmitAndEvaluate).toHaveBeenCalledTimes(1);
    const callArg = (mockSubmitAndEvaluate.mock.calls[0]?.[0] ?? {}) as Record<string, unknown>;
    expect(callArg.actorUserId).toBe('user-1');
    expect(callArg.idempotencyKey).toBe('idem-hdr-1');
    expect('startedAt' in callArg).toBe(false);
    expect('completedAt' in callArg).toBe(false);
  });

  it('maps domain ownership, session conflict, and idempotency conflict errors to 403/409', async () => {
    const { AttemptOwnershipError, SessionConflictError } = await import(
      '@/src/domain/attempts'
    );
    const { IdempotencyConflictError } = await import(
      '@/src/application/services/attemptSubmissionService'
    );
    const { POST: submitCanonical } = await import(
      '@/app/api/attempts/[attemptId]/submit/route'
    );

    mockState.throwError = new AttemptOwnershipError('Not owner');
    const r403 = await submitCanonical(
      new NextRequest('http://localhost/api/attempts/att-1/submit', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: 'k1', responses: {} }),
      }),
      { params: Promise.resolve({ attemptId: 'att-1' }) }
    );
    expect(r403.status).toBe(403);

    mockState.throwError = new SessionConflictError('Stale session');
    const r409Session = await submitCanonical(
      new NextRequest('http://localhost/api/attempts/att-1/submit', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: 'k1', responses: {} }),
      }),
      { params: Promise.resolve({ attemptId: 'att-1' }) }
    );
    expect(r409Session.status).toBe(409);

    mockState.throwError = new IdempotencyConflictError('Hash mismatch');
    const r409Idem = await submitCanonical(
      new NextRequest('http://localhost/api/attempts/att-1/submit', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: 'k1', responses: {} }),
      }),
      { params: Promise.resolve({ attemptId: 'att-1' }) }
    );
    expect(r409Idem.status).toBe(409);
  });

  it('allows /api/submit-test dev demo mode only in non-production with ALLOW_UNAUTHENTICATED_DEMO=true', async () => {
    mockState.supabaseConfigured = false;
    mockState.authenticatedUser = null;
    vi.stubEnv('NODE_ENV', 'development');
    process.env.ALLOW_UNAUTHENTICATED_DEMO = 'true';

    const { POST: submitLegacy } = await import('@/app/api/submit-test/route');
    const demoRes = await submitLegacy(
      new NextRequest('http://localhost/api/submit-test', {
        method: 'POST',
        body: JSON.stringify({
          paperId: 'aissee-2024-class-6',
          responses: { 'q-aissee-01': 'A' },
        }),
      })
    );

    expect(demoRes.status).toBe(200);
    const json = (await demoRes.json()) as { attemptId: string; score: number };
    expect(json.attemptId.startsWith('mock-attempt-')).toBe(true);
    expect(json.score).toBe(3);
  });
});
