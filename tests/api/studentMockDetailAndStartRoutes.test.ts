import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

import { STUDENT_SESSION_COOKIE } from '@/lib/studentAuthServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  AttemptSubmissionService,
  type AttemptSubmissionRepository,
  type StoredAttemptRecord,
  type StoredPaperRecord,
} from '@/src/application/services/attemptSubmissionService';
import {
  StudentAuthService,
  type StoredStudentAuthBundle,
  type StudentAuthRepository,
} from '@/src/application/services/studentAuthService';
import {
  StudentMocksService,
  type PublishedGeneratedMockRecord,
  type StudentMockAttemptSummaryRecord,
  type StudentMocksRepository,
} from '@/src/application/services/studentMocksService';
import type { AuthSession, ConsentRecord, IdentityAccount } from '@/src/domain/identity';
import { hashSessionToken } from '@/src/infrastructure/auth/sessionTokens';

async function createPhase323World() {
  let nowIso = '2026-12-13T12:00:00.000Z';
  let idSeq = 0;

  const profiles = new Map<string, IdentityAccount>();
  const consents: ConsentRecord[] = [];
  const sessions = new Map<string, AuthSession>();

  const catalog: PublishedGeneratedMockRecord[] = [
    {
      id: 'b3230000-0000-0000-0000-000000000001',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE',
      title: 'AISSEE Class 6 Instructions Mock',
      year: 2026,
      targetClass: 6,
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics', 'Intelligence'],
      languageCode: 'en',
      shuffleQuestions: true,
      shuffleOptions: true,
      negativeMarkingEnabled: true,
      paperOrigin: 'GENERATED_MOCK',
      isPublished: true,
      isStudentVisible: true,
      publishedAt: '2026-12-12T10:00:00.000Z',
      questionCount: 125,
    },
    {
      id: 'b3230000-0000-0000-0000-000000000009',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE',
      title: 'AISSEE Class 9 Mock',
      year: 2026,
      targetClass: 9,
      durationMinutes: 180,
      totalMarks: 400,
      sections: ['Mathematics', 'Science'],
      languageCode: 'en',
      shuffleQuestions: true,
      shuffleOptions: true,
      negativeMarkingEnabled: true,
      paperOrigin: 'GENERATED_MOCK',
      isPublished: true,
      isStudentVisible: true,
      publishedAt: '2026-12-12T10:00:00.000Z',
      questionCount: 150,
    },
  ];

  const paperStore = new Map<string, StoredPaperRecord>(
    catalog.map((m) => [
      m.id,
      {
        id: m.id,
        examId: m.examId,
        examSlug: m.examSlug,
        title: m.title,
        durationMinutes: m.durationMinutes,
        totalMarks: m.totalMarks,
        targetClass: m.targetClass,
        isPublished: m.isPublished,
        isStudentVisible: m.isStudentVisible,
        paperOrigin: m.paperOrigin,
      },
    ])
  );

  const attemptStore = new Map<string, StoredAttemptRecord>();

  profiles.set('stu-1', {
    id: 'stu-1',
    accountType: 'student',
    authProvider: 'local_pin',
    externalSubjectId: null,
    displayName: 'Aarav',
    targetClass: 6,
    birthYear: 2015,
    accountStatus: 'active',
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  consents.push({
    id: 'cons-1',
    studentUserId: 'stu-1',
    guardianUserId: 'guard-1',
    consentVersion: 'v1.0',
    verificationMethod: 'statutory_dpdp_verified',
    legalAssuranceLevel: 'statutory_dpdp_verified',
    consentStatus: 'granted',
    grantedAt: nowIso,
    withdrawnAt: null,
    withdrawalReason: null,
    evidenceMetadata: {},
  });

  const rawToken = 'student-323-session-token-123456';
  sessions.set('sess-1', {
    id: 'sess-1',
    userId: 'stu-1',
    accountType: 'student',
    sessionKind: 'student_web',
    tokenHash: hashSessionToken(rawToken),
    issuedAt: nowIso,
    expiresAt: '2026-12-13T16:00:00.000Z',
    lastSeenAt: nowIso,
    revokedAt: null,
    revokedReason: null,
    deviceLabel: null,
  });

  const authRepo: StudentAuthRepository = {
    async consumeRateLimitTx() {
      return { allowed: true, remainingAttempts: 10, retryAfterSeconds: 0 };
    },
    async setStudentCredentialsTx() {
      throw new Error('unused');
    },
    async guardianUnlockStudentTx() {
      throw new Error('unused');
    },
    async findStudentAuthBundleByUsername(): Promise<StoredStudentAuthBundle | null> {
      return null;
    },
    async recordLoginFailureTx() {},
    async issueStudentSessionTx() {
      throw new Error('unused');
    },
    async validateStudentSessionByHashTx({ tokenHash }) {
      const session = Array.from(sessions.values()).find((s) => s.tokenHash === tokenHash);
      if (!session) return null;
      const account = profiles.get(session.userId)!;
      return {
        session,
        account,
        roles: ['student'],
        consents: consents.filter((c) => c.studentUserId === account.id),
      };
    },
    async rotateStudentSessionTx() {
      throw new Error('unused');
    },
    async revokeStudentSessionByHashTx() {
      return { sessionRevoked: false, alreadyExpiredOrRevoked: false };
    },
  };

  const mocksRepo: StudentMocksRepository = {
    listPublishedGeneratedMocks: async () => [...catalog],
    listStudentAttemptsForPapers: async (userId, paperIds) =>
      Array.from(attemptStore.values())
        .filter((a) => a.userId === userId && paperIds.includes(a.paperId))
        .map(
          (a): StudentMockAttemptSummaryRecord => ({
            id: a.id,
            userId: a.userId,
            paperId: a.paperId,
            status: a.status,
            startedAt: a.startedAt,
            expiresAt: a.expiresAt,
            submittedAt: a.submittedAt,
            evaluatedAt: a.evaluatedAt,
            responses: a.responses,
            lastSyncVersion: a.lastSyncVersion,
          })
        ),
    listCurrentEvaluationsForAttempts: async () => [],
  };

  const submissionRepo: AttemptSubmissionRepository = {
    async findPublishedPaperByIdentifier(identifier) {
      return paperStore.get(identifier) ?? null;
    },
    async findAttemptById(id) {
      return attemptStore.get(id) ?? null;
    },
    async findActiveAttemptForUserPaper(userId, paperId) {
      return (
        Array.from(attemptStore.values()).find(
          (a) =>
            a.userId === userId &&
            a.paperId === paperId &&
            (a.status === 'CREATED' || a.status === 'IN_PROGRESS')
        ) ?? null
      );
    },
    async findAttemptByUserIdempotencyKey() {
      return null;
    },
    async startOrResumeAttemptTx(input) {
      const existing = Array.from(attemptStore.values()).find(
        (a) =>
          a.userId === input.userId &&
          a.paperId === input.paperId &&
          (a.status === 'CREATED' || a.status === 'IN_PROGRESS')
      );
      if (existing) return { attempt: { ...existing }, resumed: true };
      const startedAt = nowIso;
      const expiresAt = new Date(
        Date.parse(startedAt) + input.durationMinutes * 60_000
      ).toISOString();
      const created: StoredAttemptRecord = {
        id: input.attemptId,
        userId: input.userId,
        paperId: input.paperId,
        status: 'IN_PROGRESS',
        durationMinutes: input.durationMinutes,
        createdAt: startedAt,
        startedAt,
        expiresAt,
        submittedAt: null,
        evaluatedAt: null,
        submissionReason: null,
        activeSessionToken: input.activeSessionToken,
        submitIdempotencyKey: null,
        submitRequestHash: null,
        responses: {},
        paletteStatus: {},
        lastSyncVersion: 0,
        questionOrder: ['q-2', 'q-1'],
        questionOptionOrders: {
          'q-2': ['C', 'A', 'D', 'B'],
          'q-1': ['D', 'B', 'A', 'C'],
        },
        score: 0,
        maxScore: 300,
        isSubmitted: false,
        completedAt: null,
      };
      attemptStore.set(created.id, created);
      return { attempt: { ...created }, resumed: false };
    },
    async syncAttemptResponsesTx() {
      throw new Error('unused');
    },
    async listPaperQuestionsWithCurrentAnswerKeys() {
      return [
        {
          id: 'q-1',
          paperId: 'b3230000-0000-0000-0000-000000000001',
          questionNumber: 1,
          section: 'Mathematics',
          questionText: 'Q1',
          options: { A: '1', B: '2', C: '3', D: '4' },
          answerKeyId: 'k-1',
          answerKeyRevision: 1,
          correctOption: 'A',
          marks: 2,
          negativeMarks: 0,
          explanation: null,
        },
      ];
    },
    async finalizeAttemptSubmissionAndEvaluationTx(input) {
      const curr = attemptStore.get(input.attemptId)!;
      const updated: StoredAttemptRecord = {
        ...curr,
        status: 'EVALUATED',
        submittedAt: nowIso,
        evaluatedAt: nowIso,
        isSubmitted: true,
        completedAt: nowIso,
      };
      attemptStore.set(curr.id, updated);
      return { outcome: 'EVALUATED', evaluationId: 'eval-x', attempt: updated };
    },
    async getCurrentEvaluationReview() {
      return {
        attemptId: 'att',
        paperId: 'b3230000-0000-0000-0000-000000000001',
        score: 0,
        maxScore: 2,
        percentage: 0,
        correctCount: 0,
        incorrectCount: 0,
        unansweredCount: 1,
        timeTakenSeconds: 1,
        answerKey: [],
      };
    },
  };

  return {
    rawToken,
    catalog,
    paperStore,
    setNow: (iso: string) => {
      nowIso = iso;
    },
    studentAuthService: new StudentAuthService(authRepo, { nowProvider: () => nowIso }),
    studentMocksService: new StudentMocksService(mocksRepo, () => nowIso),
    submissionService: new AttemptSubmissionService(submissionRepo, {
      now: () => new Date(nowIso),
      generateId: () => `uuid-${++idSeq}`,
    }),
  };
}

let world: Awaited<ReturnType<typeof createPhase323World>>;

vi.mock('@/lib/supabaseServer', () => ({
  isSupabaseServerConfigured: () => true,
  isServiceRoleConfigured: () => true,
}));

vi.mock('@/src/infrastructure/supabase/studentAuthRepository', () => ({
  createStudentAuthService: () => world.studentAuthService,
}));

vi.mock('@/src/infrastructure/supabase/studentMocksRepository', () => ({
  createStudentMocksService: () => world.studentMocksService,
}));

vi.mock('@/src/infrastructure/supabase/attemptSubmissionRepository', () => ({
  createSubmissionServiceForUser: () => world.submissionService,
}));

describe('Phase 3.2.3 GET /api/student/mocks/[paperId] & POST /api/attempts (TDD)', () => {
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      STUDENT_SESSION_SECRET: 's'.repeat(64),
    };
    world = await createPhase323World();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('serves mock detail + instructions securely, blocks cross-class & hidden/unpublished mocks, and handles simultaneous starts', async () => {
    const { GET: getMockDetail } = await import('@/app/api/student/mocks/[paperId]/route');
    const { POST: startAttempt } = await import('@/app/api/attempts/route');

    const mockId = 'b3230000-0000-0000-0000-000000000001';
    const class9MockId = 'b3230000-0000-0000-0000-000000000009';

    // Detail endpoint returns instructions & no secrets
    const detailRes = await getMockDetail(
      new NextRequest(`http://localhost:3000/api/student/mocks/${mockId}`, {
        headers: { cookie: `${STUDENT_SESSION_COOKIE}=${world.rawToken}` },
      }),
      { params: Promise.resolve({ paperId: mockId }) }
    );
    expect(detailRes.status).toBe(200);
    expect(detailRes.headers.get('Cache-Control')).toBe('no-store');
    const detailJson = await detailRes.json();
    assertSafeStudentPayload(detailJson);
    expect(detailJson.mock.id).toBe(mockId);
    expect(detailJson.instructions.durationMinutes).toBe(150);
    expect(detailJson.instructions.negativeMarkingEnabled).toBe(true);

    // Cross-class detail & start blocked with 403
    const class9Detail = await getMockDetail(
      new NextRequest(`http://localhost:3000/api/student/mocks/${class9MockId}`, {
        headers: { cookie: `${STUDENT_SESSION_COOKIE}=${world.rawToken}` },
      }),
      { params: Promise.resolve({ paperId: class9MockId }) }
    );
    expect(class9Detail.status).toBe(403);

    const class9Start = await startAttempt(
      new NextRequest('http://localhost:3000/api/attempts', {
        method: 'POST',
        headers: {
          cookie: `${STUDENT_SESSION_COOKIE}=${world.rawToken}`,
          origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ paperId: class9MockId, intent: 'start' }),
      })
    );
    expect(class9Start.status).toBe(403);

    // Simultaneous starts in two tabs return same attemptId + frozen ordering
    const [tab1, tab2] = await Promise.all([
      startAttempt(
        new NextRequest('http://localhost:3000/api/attempts', {
          method: 'POST',
          headers: {
            cookie: `${STUDENT_SESSION_COOKIE}=${world.rawToken}`,
            origin: 'http://localhost:3000',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ paperId: mockId, intent: 'start' }),
        })
      ),
      startAttempt(
        new NextRequest('http://localhost:3000/api/attempts', {
          method: 'POST',
          headers: {
            cookie: `${STUDENT_SESSION_COOKIE}=${world.rawToken}`,
            origin: 'http://localhost:3000',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ paperId: mockId, intent: 'start' }),
        })
      ),
    ]);

    const json1 = await tab1.json();
    const json2 = await tab2.json();
    expect(json1.attemptId).toBe(json2.attemptId);
    expect(json1.questionOrder).toEqual(['q-2', 'q-1']);
    expect(json2.questionOrder).toEqual(json1.questionOrder);
    expect(json2.questionOptionOrders).toEqual(json1.questionOptionOrders);

    // Resume requires expectedAttemptId (400) and rejects mismatched expectedAttemptId (422)
    const resumeMissingExpected = await startAttempt(
      new NextRequest('http://localhost:3000/api/attempts', {
        method: 'POST',
        headers: {
          cookie: `${STUDENT_SESSION_COOKIE}=${world.rawToken}`,
          origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ paperId: mockId, intent: 'resume' }),
      })
    );
    expect(resumeMissingExpected.status).toBe(400);

    const resumeMismatch = await startAttempt(
      new NextRequest('http://localhost:3000/api/attempts', {
        method: 'POST',
        headers: {
          cookie: `${STUDENT_SESSION_COOKIE}=${world.rawToken}`,
          origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          paperId: mockId,
          intent: 'resume',
          expectedAttemptId: 'stale-attempt-id',
        }),
      })
    );
    expect(resumeMismatch.status).toBe(422);

    // Expired attempt resume returns 422
    world.setNow('2026-12-13T14:35:00.000Z');
    const expiredResume = await startAttempt(
      new NextRequest('http://localhost:3000/api/attempts', {
        method: 'POST',
        headers: {
          cookie: `${STUDENT_SESSION_COOKIE}=${world.rawToken}`,
          origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          paperId: mockId,
          intent: 'resume',
          expectedAttemptId: json1.attemptId,
        }),
      })
    );
    expect(expiredResume.status).toBe(422);

    // Revoked visibility returns 404
    world.paperStore.get(mockId)!.isStudentVisible = false;
    const hiddenStart = await startAttempt(
      new NextRequest('http://localhost:3000/api/attempts', {
        method: 'POST',
        headers: {
          cookie: `${STUDENT_SESSION_COOKIE}=${world.rawToken}`,
          origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ paperId: mockId, intent: 'start' }),
      })
    );
    expect(hiddenStart.status).toBe(404);
  });
});
