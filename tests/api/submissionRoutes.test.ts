import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

const mockState = {
  supabaseConfigured: true,
  authenticatedUser: { userId: 'user-1', email: 'student@example.com', accessToken: 'jwt-1' } as
    | { userId: string; email: string | null; accessToken: string }
    | null,
  authenticatedStudent: {
    sessionId: 'sess-1',
    sessionKind: 'student_web' as const,
    issuedAt: '2026-12-11T10:00:00.000Z',
    expiresAt: '2026-12-11T12:00:00.000Z',
    lastSeenAt: '2026-12-11T10:00:00.000Z',
    deviceLabel: null,
    student: {
      id: 'user-1',
      accountType: 'student' as const,
      displayName: 'Student One',
      targetClass: 6 as const,
      accountStatus: 'active' as const,
      roles: ['student' as const],
    },
  } as {
    sessionId: string;
    sessionKind: 'student_web' | 'student_mobile_future';
    issuedAt: string;
    expiresAt: string;
    lastSeenAt: string;
    deviceLabel: string | null;
    student: {
      id: string;
      accountType: 'student';
      displayName: string;
      targetClass: 6 | 9 | null;
      accountStatus: 'active';
      roles: ['student'];
    };
  } | null,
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

vi.mock('@/lib/studentAuthServer', async () => {
  const actual = await vi.importActual<typeof import('@/lib/studentAuthServer')>(
    '@/lib/studentAuthServer'
  );
  const { StudentSessionInvalidError } = await import(
    '@/src/application/services/studentAuthService'
  );
  return {
    ...actual,
    authenticateStudentRequest: vi.fn(async () => {
      if (!mockState.authenticatedStudent) {
        throw new StudentSessionInvalidError('Missing or invalid student session.');
      }
      return mockState.authenticatedStudent;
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

const mockSyncResponses = vi.fn(
  async (_input?: Record<string, unknown>) => {
    void _input;
    if (mockState.throwError) throw mockState.throwError;
    return {
      attemptId: 'att-1',
      lastSyncVersion: 1,
      syncedAt: '2026-12-11T10:02:00.000Z',
      expiresAt: '2026-12-11T10:25:00.000Z',
    };
  }
);

vi.mock('@/src/infrastructure/supabase/attemptSubmissionRepository', () => ({
  createSubmissionServiceForUser: () => ({
    startOrResumeAttempt: mockStartOrResume,
    syncAttemptResponses: mockSyncResponses,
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
    mockState.authenticatedStudent = {
      sessionId: 'sess-1',
      sessionKind: 'student_web',
      issuedAt: '2026-12-11T10:00:00.000Z',
      expiresAt: '2026-12-11T12:00:00.000Z',
      lastSeenAt: '2026-12-11T10:00:00.000Z',
      deviceLabel: null,
      student: {
        id: 'user-1',
        accountType: 'student',
        displayName: 'Student One',
        targetClass: 6,
        accountStatus: 'active',
        roles: ['student'],
      },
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
    mockState.authenticatedStudent = null;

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

  it('requires attemptId for authenticated /api/submit-test (removes paper-only lookup)', async () => {
    const { POST: submitLegacy } = await import('@/app/api/submit-test/route');

    const res = await submitLegacy(
      new NextRequest('http://localhost/api/submit-test', {
        method: 'POST',
        headers: { 'Idempotency-Key': 'idem-no-attempt' },
        body: JSON.stringify({ paperId: 'aissee', responses: {} }),
      })
    );

    expect(res.status).toBe(400);
    expect(mockSubmitAndEvaluate).not.toHaveBeenCalled();
  });

  it('enforces auth, validation, expiry, and conflict handling on PATCH /api/attempts/[attemptId]/sync', async () => {
    const { PATCH: syncAttempt } = await import(
      '@/app/api/attempts/[attemptId]/sync/route'
    );
    const { AttemptExpiredError } = await import('@/src/domain/attempts');
    const { SyncVersionConflictError } = await import(
      '@/src/application/services/attemptSubmissionService'
    );

    mockState.authenticatedUser = null;
    mockState.authenticatedStudent = null;
    const unauthRes = await syncAttempt(
      new NextRequest('http://localhost/api/attempts/att-1/sync', {
        method: 'PATCH',
        body: JSON.stringify({
          sessionToken: 'tok-1',
          expectedSyncVersion: 0,
          responses: {},
        }),
      }),
      { params: Promise.resolve({ attemptId: 'att-1' }) }
    );
    expect(unauthRes.status).toBe(401);

    mockState.authenticatedStudent = {
      sessionId: 'sess-1',
      sessionKind: 'student_web',
      issuedAt: '2026-12-11T10:00:00.000Z',
      expiresAt: '2026-12-11T12:00:00.000Z',
      lastSeenAt: '2026-12-11T10:00:00.000Z',
      deviceLabel: null,
      student: {
        id: 'user-1',
        accountType: 'student',
        displayName: 'Student One',
        targetClass: 6,
        accountStatus: 'active',
        roles: ['student'],
      },
    };

    const badInputRes = await syncAttempt(
      new NextRequest('http://localhost/api/attempts/att-1/sync', {
        method: 'PATCH',
        body: JSON.stringify({
          sessionToken: '',
          expectedSyncVersion: -1,
          responses: {},
        }),
      }),
      { params: Promise.resolve({ attemptId: 'att-1' }) }
    );
    expect(badInputRes.status).toBe(400);

    const okRes = await syncAttempt(
      new NextRequest('http://localhost/api/attempts/att-1/sync', {
        method: 'PATCH',
        body: JSON.stringify({
          sessionToken: 'tok-1',
          expectedSyncVersion: 0,
          responses: { q1: 'A' },
          paletteStatus: { q1: 'answered' },
        }),
      }),
      { params: Promise.resolve({ attemptId: 'att-1' }) }
    );
    expect(okRes.status).toBe(200);

    mockState.throwError = new SyncVersionConflictError('Stale');
    const conflictRes = await syncAttempt(
      new NextRequest('http://localhost/api/attempts/att-1/sync', {
        method: 'PATCH',
        body: JSON.stringify({
          sessionToken: 'tok-1',
          expectedSyncVersion: 0,
          responses: {},
        }),
      }),
      { params: Promise.resolve({ attemptId: 'att-1' }) }
    );
    expect(conflictRes.status).toBe(409);

    mockState.throwError = new AttemptExpiredError('Expired');
    const expiredRes = await syncAttempt(
      new NextRequest('http://localhost/api/attempts/att-1/sync', {
        method: 'PATCH',
        body: JSON.stringify({
          sessionToken: 'tok-1',
          expectedSyncVersion: 1,
          responses: {},
        }),
      }),
      { params: Promise.resolve({ attemptId: 'att-1' }) }
    );
    expect(expiredRes.status).toBe(422);
  });

  it('completes start -> sync -> submit and idempotent network-retry through client/API contract helpers', async () => {
    const {
      startAttemptSession,
      syncAttemptSession,
      submitAttemptSession,
    } = await import('@/lib/cbtAttemptClient');
    const { POST: startAttempt } = await import('@/app/api/attempts/route');
    const { PATCH: syncAttempt } = await import(
      '@/app/api/attempts/[attemptId]/sync/route'
    );
    const { POST: submitCanonical } = await import(
      '@/app/api/attempts/[attemptId]/submit/route'
    );

    const routeBackedFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      if (!headers.has('origin')) headers.set('origin', 'http://localhost');
      const req = new NextRequest(`http://localhost${url}`, {
        method,
        headers,
        body: init?.body,
      });

      if (url === '/api/attempts' && method === 'POST') {
        return startAttempt(req);
      }
      const syncMatch = url.match(/^\/api\/attempts\/([^/]+)\/sync$/);
      if (syncMatch && method === 'PATCH') {
        return syncAttempt(req, {
          params: Promise.resolve({ attemptId: syncMatch[1] }),
        });
      }
      const submitMatch = url.match(/^\/api\/attempts\/([^/]+)\/submit$/);
      if (submitMatch && method === 'POST') {
        return submitCanonical(req, {
          params: Promise.resolve({ attemptId: submitMatch[1] }),
        });
      }
      throw new Error(`Unhandled URL ${method} ${url}`);
    };

    const started = await startAttemptSession('aissee', routeBackedFetch);
    expect(started.kind).toBe('active');
    if (started.kind !== 'active') return;

    const synced = await syncAttemptSession(
      {
        attemptId: started.session.attemptId,
        sessionToken: started.session.activeSessionToken,
        expectedSyncVersion: started.session.lastSyncVersion,
        responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
        paletteStatus: { 'd0000000-0000-0000-0000-000000000001': 'answered' },
      },
      routeBackedFetch
    );
    expect(synced.kind).toBe('synced');

    // First submit call suffers simulated network drop on response after server processed it
    let simulatedDrop = true;
    const flakyFetch: typeof fetch = async (input, init) => {
      const res = await routeBackedFetch(input, init);
      if (simulatedDrop) {
        simulatedDrop = false;
        throw new Error('Simulated connection reset');
      }
      return res;
    };

    await expect(
      submitAttemptSession(
        {
          attemptId: started.session.attemptId,
          sessionToken: started.session.activeSessionToken,
          idempotencyKey: 'retry-key-1',
          responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
          paletteStatus: { 'd0000000-0000-0000-0000-000000000001': 'answered' },
        },
        flakyFetch
      )
    ).rejects.toThrow(/Simulated connection reset/);

    // Client retries with the exact same idempotencyKey and receives evaluated review
    const retried = await submitAttemptSession(
      {
        attemptId: started.session.attemptId,
        sessionToken: started.session.activeSessionToken,
        idempotencyKey: 'retry-key-1',
        responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
        paletteStatus: { 'd0000000-0000-0000-0000-000000000001': 'answered' },
      },
      flakyFetch
    );
    expect(retried.kind).toBe('evaluated');
    if (retried.kind === 'evaluated') {
      expect(retried.review.score).toBe(3);
    }
    expect(mockSubmitAndEvaluate).toHaveBeenCalledTimes(2);
  });

  it('manual submit coordinator waits for in-flight sync and flushes pending edits before submitting', async () => {
    const { executeManualSubmitFlow } = await import('@/lib/cbtAttemptClient');
    const callOrder: string[] = [];

    let resolveInFlight!: () => void;
    const inFlightSync = new Promise<void>((resolve) => {
      resolveInFlight = resolve;
    });

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/sync')) {
        callOrder.push(`sync:${init?.body}`);
        return new Response(
          JSON.stringify({
            attemptId: 'att-1',
            lastSyncVersion: 2,
            syncedAt: '2026-12-11T10:02:00.000Z',
            expiresAt: '2026-12-11T10:25:00.000Z',
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/submit')) {
        callOrder.push(`submit:${init?.body}`);
        return new Response(JSON.stringify(mockState.submitResult), { status: 200 });
      }
      throw new Error(`Unexpected URL ${url}`);
    };

    const submitPromise = executeManualSubmitFlow({
      attemptId: 'att-1',
      sessionToken: 'tok-1',
      idempotencyKey: 'idem-manual-1',
      expectedSyncVersion: 1,
      pendingResponses: { q1: 'A' },
      pendingPaletteStatus: { q1: 'answered' },
      lastAcknowledgedSnapshot: { responses: {}, paletteStatus: {} },
      hasPendingChanges: true,
      inFlightSyncPromise: inFlightSync,
      fetchImpl: mockFetch,
    });

    expect(callOrder).toHaveLength(0);
    resolveInFlight();
    const res = await submitPromise;

    expect(res.kind).toBe('evaluated');
    expect(callOrder).toHaveLength(2);
    expect(callOrder[0]).toMatch(/^sync:/);
    expect(callOrder[1]).toMatch(/^submit:/);
  });

  it('expiry submit coordinator waits for in-flight sync and submits ONLY last acknowledged snapshot (ignoring unacknowledged edits)', async () => {
    const { executeExpirySubmitFlow } = await import('@/lib/cbtAttemptClient');

    const capturedSubmitBodies: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/sync')) {
        throw new Error('sync must not flush unacknowledged edits at expiry');
      }
      if (url.endsWith('/submit')) {
        capturedSubmitBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(JSON.stringify(mockState.submitResult), { status: 200 });
      }
      throw new Error(`Unexpected URL ${url}`);
    };

    const lastAck = {
      responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
      paletteStatus: { 'd0000000-0000-0000-0000-000000000001': 'answered' },
    };

    const res = await executeExpirySubmitFlow({
      attemptId: 'att-1',
      sessionToken: 'tok-1',
      idempotencyKey: 'idem-expiry-1',
      getLastAcknowledgedSnapshot: () => lastAck,
      inFlightSyncPromise: Promise.resolve(),
      fetchImpl: mockFetch,
    });

    expect(res.kind).toBe('evaluated');
    expect(capturedSubmitBodies).toHaveLength(1);
    expect(capturedSubmitBodies[0].responses).toEqual(lastAck.responses);
    expect(capturedSubmitBodies[0].paletteStatus).toEqual(lastAck.paletteStatus);
  });

  it('preserves last acknowledged snapshot and idempotencyKey when pre-submit sync hits expiry or transient error', async () => {
    const { executeManualSubmitFlow } = await import('@/lib/cbtAttemptClient');

    const lastAck = {
      responses: { q1: 'A' },
      paletteStatus: { q1: 'answered' },
    };

    // Case 1: Pre-submit sync returns 422 expired -> submits only lastAck with same key
    const submittedPayloads: Array<{ key: string | null; body: Record<string, unknown> }> = [];
    const expiredSyncFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/sync')) {
        return new Response(JSON.stringify({ error: 'Expired' }), { status: 422 });
      }
      submittedPayloads.push({
        key: new Headers(init?.headers).get('Idempotency-Key'),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return new Response(JSON.stringify(mockState.submitResult), { status: 200 });
    };

    const expiredRes = await executeManualSubmitFlow({
      attemptId: 'att-1',
      sessionToken: 'tok-1',
      idempotencyKey: 'fixed-idem-key',
      expectedSyncVersion: 1,
      pendingResponses: { q1: 'A', q2: 'B' },
      pendingPaletteStatus: { q1: 'answered', q2: 'answered' },
      lastAcknowledgedSnapshot: lastAck,
      hasPendingChanges: true,
      fetchImpl: expiredSyncFetch,
    });

    expect(expiredRes.kind).toBe('evaluated');
    expect(submittedPayloads[0].key).toBe('fixed-idem-key');
    expect(submittedPayloads[0].body.responses).toEqual(lastAck.responses);

    // Case 2: Pre-submit sync returns 500 error -> returns retryable error without losing lastAck
    const errorSyncFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: 'Transient error' }), { status: 500 });

    const errRes = await executeManualSubmitFlow({
      attemptId: 'att-1',
      sessionToken: 'tok-1',
      idempotencyKey: 'fixed-idem-key',
      expectedSyncVersion: 1,
      pendingResponses: { q1: 'A', q2: 'B' },
      pendingPaletteStatus: { q1: 'answered', q2: 'answered' },
      lastAcknowledgedSnapshot: lastAck,
      hasPendingChanges: true,
      fetchImpl: errorSyncFetch,
    });

    expect(errRes.kind).toBe('error');
    expect(lastAck.responses).toEqual({ q1: 'A' });
  });
});
