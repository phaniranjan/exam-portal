import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

import {
  StudentAuthService,
  type StoredStudentAuthBundle,
  type StudentAuthRepository,
} from '@/src/application/services/studentAuthService';
import {
  StudentResultsService,
  type PersistedEvaluatedAttemptRecord,
  type StudentResultsRepository,
} from '@/src/application/services/studentResultsService';
import { hashSessionToken } from '@/src/infrastructure/auth/sessionTokens';
import type { EvaluatedAttemptReview } from '@/src/application/dto/exam';
import type { AuthSession, ConsentRecord, IdentityAccount } from '@/src/domain/identity';

function createResultsRouteWorld() {
  const nowIso = '2026-12-11T17:30:00.000Z';
  const profiles = new Map<string, IdentityAccount>();
  const consents: ConsentRecord[] = [];
  const sessions = new Map<string, AuthSession>();

  profiles.set('stu-1', {
    id: 'stu-1',
    accountType: 'student',
    authProvider: 'local_pin',
    externalSubjectId: null,
    displayName: 'Aarav',
    targetClass: 6,
    birthYear: 2015,
    accountStatus: 'active',
    createdAt: '2026-12-11T15:00:00.000Z',
    updatedAt: '2026-12-11T15:00:00.000Z',
  });
  consents.push({
    id: 'cons-1',
    studentUserId: 'stu-1',
    guardianUserId: 'guard-1',
    consentVersion: 'v1.0',
    verificationMethod: 'statutory_dpdp_verified',
    legalAssuranceLevel: 'statutory_dpdp_verified',
    consentStatus: 'granted',
    grantedAt: '2026-12-11T15:00:00.000Z',
    withdrawnAt: null,
    withdrawalReason: null,
    evidenceMetadata: {},
  });

  const records: PersistedEvaluatedAttemptRecord[] = [
    {
      attemptId: 'att-stu1',
      userId: 'stu-1',
      paperId: 'paper-1',
      paperTitle: 'AISSEE 2024 Model Paper',
      paperYear: 2024,
      targetClass: 6,
      examId: 'exam-1',
      examSlug: 'aissee',
      examName: 'AISSEE',
      status: 'EVALUATED',
      submissionReason: 'USER_SUBMITTED',
      startedAt: '2026-12-11T16:00:00.000Z',
      submittedAt: '2026-12-11T16:20:00.000Z',
      evaluatedAt: '2026-12-11T16:20:01.000Z',
      evaluationId: 'eval-1',
      evaluationRevision: 1,
      evaluationReason: 'INITIAL_SUBMISSION',
      scoringAlgorithmVersion: 'assessment-v1',
      totalScore: 3,
      rawScore: 3,
      maxScore: 3,
      percentage: 100,
      accuracy: 100,
      correctCount: 1,
      incorrectCount: 0,
      unansweredCount: 0,
      sectionBreakdown: [
        {
          section: 'Mathematics',
          totalQuestions: 1,
          correctCount: 1,
          incorrectCount: 0,
          unansweredCount: 0,
          rawScore: 3,
          maxScore: 3,
          percentage: 100,
          accuracy: 100,
        },
      ],
    },
    {
      attemptId: 'att-stu2',
      userId: 'stu-2',
      paperId: 'paper-1',
      paperTitle: 'AISSEE 2024 Model Paper',
      paperYear: 2024,
      targetClass: 6,
      examId: 'exam-1',
      examSlug: 'aissee',
      examName: 'AISSEE',
      status: 'EVALUATED',
      submissionReason: 'USER_SUBMITTED',
      startedAt: '2026-12-11T16:00:00.000Z',
      submittedAt: '2026-12-11T16:10:00.000Z',
      evaluatedAt: '2026-12-11T16:10:01.000Z',
      evaluationId: 'eval-2',
      evaluationRevision: 1,
      evaluationReason: 'INITIAL_SUBMISSION',
      scoringAlgorithmVersion: 'assessment-v1',
      totalScore: 0,
      rawScore: 0,
      maxScore: 3,
      percentage: 0,
      accuracy: 0,
      correctCount: 0,
      incorrectCount: 1,
      unansweredCount: 0,
      sectionBreakdown: [],
    },
    {
      attemptId: 'att-live-stu1',
      userId: 'stu-1',
      paperId: 'paper-1',
      paperTitle: 'AISSEE 2024 Model Paper',
      paperYear: 2024,
      targetClass: 6,
      examId: 'exam-1',
      examSlug: 'aissee',
      examName: 'AISSEE',
      status: 'IN_PROGRESS',
      submissionReason: null,
      startedAt: '2026-12-11T17:00:00.000Z',
      submittedAt: null,
      evaluatedAt: null,
      evaluationId: null,
      evaluationRevision: null,
      evaluationReason: null,
      scoringAlgorithmVersion: null,
      totalScore: null,
      rawScore: null,
      maxScore: null,
      percentage: null,
      accuracy: null,
      correctCount: null,
      incorrectCount: null,
      unansweredCount: null,
      sectionBreakdown: [],
    },
  ];

  const reviews = new Map<string, EvaluatedAttemptReview>([
    [
      'att-stu1',
      {
        attemptId: 'att-stu1',
        paperId: 'paper-1',
        score: 3,
        maxScore: 3,
        percentage: 100,
        correctCount: 1,
        incorrectCount: 0,
        unansweredCount: 0,
        timeTakenSeconds: 1200,
        answerKey: [
          {
            questionId: 'q-1',
            questionNumber: 1,
            section: 'Mathematics',
            questionText: '1/2 + 1/4?',
            userOption: 'A',
            correctOption: 'A',
            isCorrect: true,
            marks: 3,
            explanation: '3/4',
          },
        ],
      },
    ],
  ]);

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
      const sess = Array.from(sessions.values()).find((s) => s.tokenHash === tokenHash);
      if (!sess) return null;
      const account = profiles.get(sess.userId)!;
      return {
        session: sess,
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

  const resultsRepo: StudentResultsRepository = {
    async listEvaluatedAttemptsForStudent(studentUserId) {
      return records.filter((r) => r.userId === studentUserId && r.status === 'EVALUATED');
    },
    async findAttemptResultRecord(attemptId) {
      return records.find((r) => r.attemptId === attemptId) ?? null;
    },
    async listEvaluatedAttemptsForStudentPaper(studentUserId, paperId) {
      return records.filter(
        (r) => r.userId === studentUserId && r.paperId === paperId && r.status === 'EVALUATED'
      );
    },
    async getCurrentEvaluationReviewForUser(attemptId) {
      return reviews.get(attemptId) ?? null;
    },
  };

  return {
    profiles,
    consents,
    sessions,
    studentAuthService: new StudentAuthService(authRepo, { nowProvider: () => nowIso }),
    resultsService: new StudentResultsService(resultsRepo),
  };
}

let world = createResultsRouteWorld();
const envState = { supabaseConfigured: true, serviceRoleConfigured: true };

vi.mock('@/lib/supabaseServer', () => ({
  isSupabaseServerConfigured: () => envState.supabaseConfigured,
  isServiceRoleConfigured: () => envState.serviceRoleConfigured,
  createPublicServerSupabaseClient: vi.fn(),
  createPrivilegedServiceRoleClient: vi.fn(),
  createUserScopedSupabaseClient: vi.fn(),
  extractBearerToken: (h: string | null | undefined) =>
    h?.startsWith('Bearer ') ? h.slice(7).trim() || null : null,
}));

vi.mock('@/src/infrastructure/supabase/studentAuthRepository', () => ({
  SupabaseStudentAuthRepository: vi.fn(),
  createStudentAuthService: () => world.studentAuthService,
}));

vi.mock('@/src/infrastructure/supabase/studentResultsRepository', () => ({
  SupabaseStudentResultsRepository: vi.fn(),
  createStudentResultsServiceForUser: () => world.resultsService,
}));

describe('Phase 2.5 GET /api/student/results & /api/student/results/[attemptId] (TDD)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    world = createResultsRouteWorld();
    envState.supabaseConfigured = true;
    envState.serviceRoleConfigured = true;
    process.env = { ...originalEnv, NODE_ENV: 'test', STUDENT_SESSION_SECRET: 'r'.repeat(64) };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('serves authenticated student history & detail while blocking unauthenticated, guardian-JWT, cross-student, and unevaluated access', async () => {
    const rawToken = 'student-results-opaque-token';
    world.sessions.set('sess-1', {
      id: 'sess-1',
      userId: 'stu-1',
      accountType: 'student',
      sessionKind: 'student_web',
      tokenHash: hashSessionToken(rawToken),
      issuedAt: '2026-12-11T17:00:00.000Z',
      expiresAt: '2026-12-11T19:00:00.000Z',
      lastSeenAt: '2026-12-11T17:00:00.000Z',
      revokedAt: null,
      revokedReason: null,
      deviceLabel: null,
    });

    const { GET: listResults } = await import('@/app/api/student/results/route');
    const { GET: getResultDetail } = await import('@/app/api/student/results/[attemptId]/route');

    // Unauthenticated & guardian JWT rejected (401)
    expect((await listResults(new NextRequest('http://localhost/api/student/results'))).status).toBe(
      401
    );
    expect(
      (
        await listResults(
          new NextRequest('http://localhost/api/student/results', {
            headers: {
              cookie: 'sb-access-token=guard-jwt',
              Authorization: 'Bearer guard-jwt',
            },
          })
        )
      ).status
    ).toBe(401);

    // Student history ignores spoofed ?studentId=stu-2
    const histRes = await listResults(
      new NextRequest('http://localhost/api/student/results?studentId=stu-2', {
        headers: { cookie: `ep-student-session=${rawToken}` },
      })
    );
    expect(histRes.status).toBe(200);
    const histBody = await histRes.text();
    expect(histBody).toContain('att-stu1');
    expect(histBody).not.toContain('att-stu2');
    expect(histBody).not.toContain(rawToken);

    // Student detail succeeds for own evaluated attempt
    const detailRes = await getResultDetail(
      new NextRequest('http://localhost/api/student/results/att-stu1', {
        headers: { cookie: `ep-student-session=${rawToken}` },
      }),
      { params: Promise.resolve({ attemptId: 'att-stu1' }) }
    );
    expect(detailRes.status).toBe(200);
    const detailBody = await detailRes.text();
    expect(detailBody).toContain('AISSEE 2024 Model Paper');
    expect(detailBody).toContain('"correctOption":"A"');

    // Cross-student attempt denied (403)
    expect(
      (
        await getResultDetail(
          new NextRequest('http://localhost/api/student/results/att-stu2', {
            headers: { cookie: `ep-student-session=${rawToken}` },
          }),
          { params: Promise.resolve({ attemptId: 'att-stu2' }) }
        )
      ).status
    ).toBe(403);

    // Unevaluated in-progress attempt cannot leak answers via results (409)
    expect(
      (
        await getResultDetail(
          new NextRequest('http://localhost/api/student/results/att-live-stu1', {
            headers: { cookie: `ep-student-session=${rawToken}` },
          }),
          { params: Promise.resolve({ attemptId: 'att-live-stu1' }) }
        )
      ).status
    ).toBe(409);

    // Missing attempt -> 404
    expect(
      (
        await getResultDetail(
          new NextRequest('http://localhost/api/student/results/att-does-not-exist', {
            headers: { cookie: `ep-student-session=${rawToken}` },
          }),
          { params: Promise.resolve({ attemptId: 'att-does-not-exist' }) }
        )
      ).status
    ).toBe(404);

    // Consent withdrawal -> 403
    world.consents[0] = {
      ...world.consents[0]!,
      consentStatus: 'withdrawn',
      withdrawnAt: '2026-12-11T17:10:00.000Z',
    };
    expect(
      (
        await listResults(
          new NextRequest('http://localhost/api/student/results', {
            headers: { cookie: `ep-student-session=${rawToken}` },
          })
        )
      ).status
    ).toBe(403);
  });
});
