import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

import {
  StudentAuthService,
  type StoredStudentAuthBundle,
  type StudentAuthRepository,
} from '@/src/application/services/studentAuthService';
import {
  StudentLearningPlanService,
  type CurriculumSubjectCandidateSummary,
  type LearningPlanExamRecord,
  type LearningPlanPaperActionRecord,
  type StudentLearningPlanRepository,
} from '@/src/application/services/studentLearningPlanService';
import {
  aggregateStudentSubjectAnalytics,
  StudentSubjectAnalyticsService,
  type StudentSubjectAnalyticsRepository,
  type SubjectAnalyticsAttemptInput,
} from '@/src/application/services/studentSubjectAnalyticsService';
import { hashSessionToken } from '@/src/infrastructure/auth/sessionTokens';
import type { AuthSession, ConsentRecord, IdentityAccount } from '@/src/domain/identity';

function createLearningPlanRouteWorld() {
  const nowIso = '2026-12-13T17:15:00.000Z';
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
  profiles.set('stu-2', {
    id: 'stu-2',
    accountType: 'student',
    authProvider: 'local_pin',
    externalSubjectId: null,
    displayName: 'Other Student',
    targetClass: 9,
    birthYear: 2012,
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

  const analyticsRecords: SubjectAnalyticsAttemptInput[] = [
    {
      attemptId: 'att-stu1-1',
      userId: 'stu-1',
      paperId: 'mock-1',
      paperTitle: 'AISSEE Class 6 Mock 1',
      examSlug: 'aissee',
      examName: 'AISSEE',
      targetClass: 6,
      status: 'EVALUATED',
      submittedAt: '2026-12-10T10:00:00.000Z',
      evaluation: {
        evaluationRevision: 1,
        isCurrent: true,
        evaluatedAt: '2026-12-10T10:00:01.000Z',
        items: [
          {
            subjectId: 'subj-math',
            subjectSlug: 'mathematics',
            subjectName: 'Mathematics',
            displayOrder: 1,
            status: 'incorrect',
            marksAwarded: 0,
            maxMarks: 3,
          },
          {
            subjectId: 'subj-math',
            subjectSlug: 'mathematics',
            subjectName: 'Mathematics',
            displayOrder: 1,
            status: 'incorrect',
            marksAwarded: 0,
            maxMarks: 3,
          },
          {
            subjectId: 'subj-math',
            subjectSlug: 'mathematics',
            subjectName: 'Mathematics',
            displayOrder: 1,
            status: 'correct',
            marksAwarded: 3,
            maxMarks: 3,
          },
        ],
      },
    },
    {
      attemptId: 'att-stu1-2',
      userId: 'stu-1',
      paperId: 'mock-2',
      paperTitle: 'AISSEE Class 6 Mock 2',
      examSlug: 'aissee',
      examName: 'AISSEE',
      targetClass: 6,
      status: 'EVALUATED',
      submittedAt: '2026-12-12T10:00:00.000Z',
      evaluation: {
        evaluationRevision: 1,
        isCurrent: true,
        evaluatedAt: '2026-12-12T10:00:01.000Z',
        items: [
          {
            subjectId: 'subj-math',
            subjectSlug: 'mathematics',
            subjectName: 'Mathematics',
            displayOrder: 1,
            status: 'incorrect',
            marksAwarded: 0,
            maxMarks: 3,
          },
          {
            subjectId: 'subj-math',
            subjectSlug: 'mathematics',
            subjectName: 'Mathematics',
            displayOrder: 1,
            status: 'incorrect',
            marksAwarded: 0,
            maxMarks: 3,
          },
        ],
      },
    },
    {
      attemptId: 'att-stu2-1',
      userId: 'stu-2',
      paperId: 'mock-stu2',
      paperTitle: 'Secret Stu 2 Paper',
      examSlug: 'aissee',
      examName: 'AISSEE',
      targetClass: 9,
      status: 'EVALUATED',
      submittedAt: '2026-12-12T12:00:00.000Z',
      evaluation: {
        evaluationRevision: 1,
        isCurrent: true,
        evaluatedAt: '2026-12-12T12:00:01.000Z',
        items: [
          {
            subjectId: 'subj-science-c9',
            subjectSlug: 'general-science',
            subjectName: 'General Science Class 9',
            displayOrder: 1,
            status: 'incorrect',
            marksAwarded: 0,
            maxMarks: 4,
          },
        ],
      },
    },
  ];

  const exams = new Map<string, LearningPlanExamRecord>([
    [
      'aissee',
      { id: 'exam-aissee', slug: 'aissee', name: 'AISSEE', targetClasses: [6, 9] },
    ],
    [
      'jnvst-9-only',
      { id: 'exam-j9', slug: 'jnvst-9-only', name: 'JNVST Senior', targetClasses: [9] },
    ],
  ]);

  const curriculum: readonly CurriculumSubjectCandidateSummary[] = [
    {
      subjectId: 'subj-math',
      subjectSlug: 'mathematics',
      subjectName: 'Mathematics',
      displayOrder: 1,
      eligiblePublishedQuestionsCount: 120,
      freshQuestionsCount: 95,
    },
    {
      subjectId: 'subj-eng',
      subjectSlug: 'english',
      subjectName: 'English',
      displayOrder: 2,
      eligiblePublishedQuestionsCount: 60,
      freshQuestionsCount: 60,
    },
  ];

  const paperActions: readonly LearningPlanPaperActionRecord[] = [
    {
      subjectId: 'subj-math',
      paperId: 'mock-1',
      paperTitle: 'AISSEE Class 6 Mock 1',
      paperOrigin: 'GENERATED_MOCK',
      subjectQuestionCount: 25,
      totalQuestionCount: 125,
      durationMinutes: 150,
    },
  ];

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

  function seedSession(opts: { userId: string; rawToken: string; expiresAt: string }) {
    const tokenHash = hashSessionToken(opts.rawToken);
    sessions.set(`sess-${opts.rawToken}`, {
      id: `sess-${opts.rawToken}`,
      userId: opts.userId,
      accountType: 'student',
      sessionKind: 'student_web',
      tokenHash,
      issuedAt: '2026-12-13T15:00:00.000Z',
      expiresAt: opts.expiresAt,
      revokedAt: null,
      revokedReason: null,
      lastSeenAt: '2026-12-13T15:00:00.000Z',
      deviceLabel: null,
    });
  }

  function createServiceForUser(actorUserId: string): StudentLearningPlanService {
    const analyticsRepo: StudentSubjectAnalyticsRepository = {
      getSubjectAnalytics: async (q) => aggregateStudentSubjectAnalytics(analyticsRecords, q),
    };
    const analyticsService = new StudentSubjectAnalyticsService(analyticsRepo, () => nowIso);

    const planRepo: StudentLearningPlanRepository = {
      getExamBySlug: async (slug) => exams.get(slug) ?? null,
      listActiveCurriculumSubjectAvailability: async (q) => {
        expect(q.studentUserId).toBe(actorUserId);
        return q.targetClass === 6 ? curriculum : [];
      },
      listPublishedPaperActions: async (q) =>
        q.targetClass === 6 ? paperActions : [],
    };

    return new StudentLearningPlanService(planRepo, analyticsService, () => nowIso);
  }

  return {
    authService: new StudentAuthService(authRepo, { nowProvider: () => nowIso }),
    seedSession,
    createServiceForUser,
  };
}

let world = createLearningPlanRouteWorld();

vi.mock('@/lib/supabaseServer', () => ({
  isSupabaseServerConfigured: () => true,
  isServiceRoleConfigured: () => true,
  createPublicServerSupabaseClient: vi.fn(),
  createPrivilegedServiceRoleClient: vi.fn(),
  createUserScopedSupabaseClient: vi.fn(),
  extractBearerToken: (h: string | null | undefined) =>
    h?.startsWith('Bearer ') ? h.slice(7).trim() || null : null,
}));

vi.mock('@/src/infrastructure/supabase/studentAuthRepository', () => ({
  SupabaseStudentAuthRepository: vi.fn(),
  createStudentAuthService: () => world.authService,
}));

vi.mock('@/src/infrastructure/supabase/studentLearningPlanRepository', () => ({
  SupabaseStudentLearningPlanRepository: vi.fn(),
  createStudentLearningPlanServiceForUser: (actorUserId: string) =>
    world.createServiceForUser(actorUserId),
}));

import { GET as getLearningPriorities } from '@/app/api/student/learning-plan/priorities/route';

describe('Phase 3.3.3.1 Student Learning Priorities API route (TDD)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      STUDENT_SESSION_SECRET: 'u'.repeat(64),
    };
    world = createLearningPlanRouteWorld();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('enforces auth, expiry, examSlug validation, class isolation, anti-spoofing, no-store, and zero sensitive/question leaks', async () => {
    // 1. Unauthenticated -> 401 + no-store
    const unauthRes = await getLearningPriorities(
      new NextRequest('http://localhost/api/student/learning-plan/priorities?examSlug=aissee')
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get('Cache-Control')).toBe('no-store');

    // 1b. Guardian Bearer JWT rejected -> 401
    const guardJwtRes = await getLearningPriorities(
      new NextRequest('http://localhost/api/student/learning-plan/priorities?examSlug=aissee', {
        headers: { Authorization: 'Bearer guardian-jwt' },
      })
    );
    expect(guardJwtRes.status).toBe(401);
    expect(guardJwtRes.headers.get('Cache-Control')).toBe('no-store');

    // 2. Expired session -> 401
    world.seedSession({
      userId: 'stu-1',
      rawToken: 'expired-tok-3331',
      expiresAt: '2026-12-13T16:00:00.000Z',
    });
    const expRes = await getLearningPriorities(
      new NextRequest('http://localhost/api/student/learning-plan/priorities?examSlug=aissee', {
        headers: { cookie: 'ep-student-session=expired-tok-3331' },
      })
    );
    expect(expRes.status).toBe(401);
    expect(expRes.headers.get('Cache-Control')).toBe('no-store');

    // Valid active session for stu-1 (Class 6)
    const rawToken = 'valid-tok-3331';
    world.seedSession({
      userId: 'stu-1',
      rawToken,
      expiresAt: '2026-12-13T19:00:00.000Z',
    });

    // 3. Missing examSlug -> 400
    const missingExamRes = await getLearningPriorities(
      new NextRequest('http://localhost/api/student/learning-plan/priorities', {
        headers: { cookie: `ep-student-session=${rawToken}` },
      })
    );
    expect(missingExamRes.status).toBe(400);
    expect(missingExamRes.headers.get('Cache-Control')).toBe('no-store');

    // 4. Malformed examSlug -> 400
    const badSlugRes = await getLearningPriorities(
      new NextRequest(
        'http://localhost/api/student/learning-plan/priorities?examSlug=aissee%20invalid!',
        { headers: { cookie: `ep-student-session=${rawToken}` } }
      )
    );
    expect(badSlugRes.status).toBe(400);

    // 5. Unsupported exam -> 404
    const unsupportedRes = await getLearningPriorities(
      new NextRequest('http://localhost/api/student/learning-plan/priorities?examSlug=nonexistent', {
        headers: { cookie: `ep-student-session=${rawToken}` },
      })
    );
    expect(unsupportedRes.status).toBe(404);
    expect(unsupportedRes.headers.get('Cache-Control')).toBe('no-store');

    // 6. Exam/class mismatch (exam only supports Class 9 while stu-1 is Class 6) -> 422
    const examClassMismatchRes = await getLearningPriorities(
      new NextRequest('http://localhost/api/student/learning-plan/priorities?examSlug=jnvst-9-only', {
        headers: { cookie: `ep-student-session=${rawToken}` },
      })
    );
    expect(examClassMismatchRes.status).toBe(422);

    // 7. Spoofed targetClass (Class 9) -> 403; invalid class (Class 8) -> 400
    const badClassRes = await getLearningPriorities(
      new NextRequest(
        'http://localhost/api/student/learning-plan/priorities?examSlug=aissee&targetClass=8',
        { headers: { cookie: `ep-student-session=${rawToken}` } }
      )
    );
    expect(badClassRes.status).toBe(400);

    const classSpoofRes = await getLearningPriorities(
      new NextRequest(
        'http://localhost/api/student/learning-plan/priorities?examSlug=aissee&targetClass=9',
        { headers: { cookie: `ep-student-session=${rawToken}` } }
      )
    );
    expect(classSpoofRes.status).toBe(403);

    // 8. Valid request + spoofed studentId/userId ignored cleanly (cross-student isolation)
    const okRes = await getLearningPriorities(
      new NextRequest(
        'http://localhost/api/student/learning-plan/priorities?examSlug=aissee&studentId=stu-2&userId=stu-2&studentUserId=stu-2',
        { headers: { cookie: `ep-student-session=${rawToken}` } }
      )
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('Cache-Control')).toBe('no-store');

    const json = await okRes.json();
    expect(Object.keys(json).sort()).toEqual([
      'exam',
      'populationScope',
      'profile',
      'serverTime',
      'subjects',
      'summary',
      'thresholds',
    ]);
    expect(json.profile.id).toBe('stu-1');
    expect(json.exam).toEqual({
      id: 'exam-aissee',
      slug: 'aissee',
      name: 'AISSEE',
      targetClass: 6,
    });
    expect(json.populationScope.includesAllActiveCurriculumSubjects).toBe(true);
    expect(json.subjects.map((s: { subjectSlug: string }) => s.subjectSlug)).toEqual([
      'mathematics',
      'english',
    ]);
    expect(json.subjects[0].status).toBe('NEEDS_ATTENTION');
    expect(json.subjects[0].recommendationCode).toBe('WEAK_SUBJECT');
    expect(json.subjects[1].status).toBe('INSUFFICIENT_DATA');
    expect(json.subjects[1].recommendationCode).toBe('NO_BASELINE');
    expect(json.subjects[1].evidence).toBeNull();

    // Verify ZERO sensitive, question-ID, question-content, or answer-key leaks
    const serialized = JSON.stringify(json);
    for (const forbidden of [
      'stu-2',
      'General Science Class 9',
      'questionId',
      'question_id',
      'questionVersionId',
      'question_version_id',
      'questionText',
      'question_text',
      'correctOption',
      'correct_option',
      'explanation',
      'question_answer_keys',
      'activeSessionToken',
      'pinHash',
      'aiConfidenceScore',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });
});
