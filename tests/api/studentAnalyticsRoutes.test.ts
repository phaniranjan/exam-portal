import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

import {
  StudentAuthService,
  type StoredStudentAuthBundle,
  type StudentAuthRepository,
} from '@/src/application/services/studentAuthService';
import {
  aggregateStudentPerformanceSummary,
  StudentAnalyticsService,
  type AnalyticsEvaluationAggregateInput,
  type StudentAnalyticsRepository,
} from '@/src/application/services/studentAnalyticsService';
import { hashSessionToken } from '@/src/infrastructure/auth/sessionTokens';
import type { AuthSession, ConsentRecord, IdentityAccount } from '@/src/domain/identity';

function createAnalyticsRouteWorld() {
  const nowIso = '2026-12-13T14:00:00.000Z';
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

  profiles.set('stu-unassigned', {
    id: 'stu-unassigned',
    accountType: 'student',
    authProvider: 'local_pin',
    externalSubjectId: null,
    displayName: 'Riya',
    targetClass: null,
    birthYear: 2014,
    accountStatus: 'active',
    createdAt: '2026-12-11T15:00:00.000Z',
    updatedAt: '2026-12-11T15:00:00.000Z',
  });
  consents.push({
    id: 'cons-2',
    studentUserId: 'stu-unassigned',
    guardianUserId: 'guard-2',
    consentVersion: 'v1.0',
    verificationMethod: 'statutory_dpdp_verified',
    legalAssuranceLevel: 'statutory_dpdp_verified',
    consentStatus: 'granted',
    grantedAt: '2026-12-11T15:00:00.000Z',
    withdrawnAt: null,
    withdrawalReason: null,
    evidenceMetadata: {},
  });

  const records: AnalyticsEvaluationAggregateInput[] = [
    {
      attemptId: 'att-stu1-aissee',
      userId: 'stu-1',
      paperId: 'paper-1',
      paperTitle: 'AISSEE Class 6 Mock 1',
      examSlug: 'aissee',
      examName: 'AISSEE',
      targetClass: 6,
      status: 'EVALUATED',
      submittedAt: '2026-12-13T10:00:00.000Z',
      evaluation: {
        evaluationRevision: 1,
        isCurrent: true,
        totalScore: 9,
        maxScore: 12,
        percentage: 75,
        accuracy: 75,
        correctCount: 3,
        incorrectCount: 1,
        unansweredCount: 0,
        evaluatedAt: '2026-12-13T10:00:01.000Z',
        items: [
          { status: 'correct' },
          { status: 'correct' },
          { status: 'correct' },
          { status: 'incorrect' },
        ],
      },
    },
    {
      attemptId: 'att-stu1-jnvst',
      userId: 'stu-1',
      paperId: 'paper-2',
      paperTitle: 'JNVST Class 6 Mock 1',
      examSlug: 'jnvst',
      examName: 'JNVST',
      targetClass: 6,
      status: 'EVALUATED',
      submittedAt: '2026-12-13T11:00:00.000Z',
      evaluation: {
        evaluationRevision: 1,
        isCurrent: true,
        totalScore: 6,
        maxScore: 12,
        percentage: 50,
        accuracy: 100,
        correctCount: 2,
        incorrectCount: 0,
        unansweredCount: 2,
        evaluatedAt: '2026-12-13T11:00:01.000Z',
        items: [
          { status: 'correct' },
          { status: 'correct' },
          { status: 'unanswered' },
          { status: 'unanswered' },
        ],
      },
    },
    {
      // Other student's attempt — must NEVER be included for stu-1
      attemptId: 'att-stu2-secret',
      userId: 'stu-2',
      paperId: 'paper-1',
      paperTitle: 'AISSEE Class 6 Mock 1',
      examSlug: 'aissee',
      examName: 'AISSEE',
      targetClass: 6,
      status: 'EVALUATED',
      submittedAt: '2026-12-13T12:00:00.000Z',
      evaluation: {
        evaluationRevision: 1,
        isCurrent: true,
        totalScore: 12,
        maxScore: 12,
        percentage: 100,
        accuracy: 100,
        correctCount: 4,
        incorrectCount: 0,
        unansweredCount: 0,
        evaluatedAt: '2026-12-13T12:00:01.000Z',
        items: [
          { status: 'correct' },
          { status: 'correct' },
          { status: 'correct' },
          { status: 'correct' },
        ],
      },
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

  const repoForActor = (actorUserId: string): StudentAnalyticsRepository => ({
    async getPerformanceSummary(query) {
      if (query.studentUserId !== actorUserId) {
        throw new Error('Cross-student actor violation');
      }
      return aggregateStudentPerformanceSummary(records, query);
    },
  });

  return {
    profiles,
    consents,
    sessions,
    studentAuthService: new StudentAuthService(authRepo, { nowProvider: () => nowIso }),
    createAnalyticsServiceForUser: (actorUserId: string) =>
      new StudentAnalyticsService(repoForActor(actorUserId), () => nowIso),
  };
}

let world = createAnalyticsRouteWorld();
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

vi.mock('@/src/infrastructure/supabase/studentAnalyticsRepository', () => ({
  SupabaseStudentAnalyticsRepository: vi.fn(),
  createStudentAnalyticsServiceForUser: (actorUserId: string) =>
    world.createAnalyticsServiceForUser(actorUserId),
}));

describe('Phase 3.3.1 GET /api/student/analytics/summary (TDD)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    world = createAnalyticsRouteWorld();
    envState.supabaseConfigured = true;
    envState.serviceRoleConfigured = true;
    process.env = { ...originalEnv, NODE_ENV: 'test', STUDENT_SESSION_SECRET: 's'.repeat(64) };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('enforces authentication, cookie-derived ownership, exam/class isolation, no-store headers, and approved DTO keys only', async () => {
    const rawToken = 'student-analytics-opaque-token';
    world.sessions.set('sess-1', {
      id: 'sess-1',
      userId: 'stu-1',
      accountType: 'student',
      sessionKind: 'student_web',
      tokenHash: hashSessionToken(rawToken),
      issuedAt: '2026-12-13T13:00:00.000Z',
      expiresAt: '2026-12-13T16:00:00.000Z',
      lastSeenAt: '2026-12-13T13:00:00.000Z',
      revokedAt: null,
      revokedReason: null,
      deviceLabel: null,
    });

    const { GET } = await import('@/app/api/student/analytics/summary/route');

    // 1. Unauthenticated & guardian-JWT requests rejected (401 + no-store)
    const unauthRes = await GET(new NextRequest('http://localhost/api/student/analytics/summary'));
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get('Cache-Control')).toBe('no-store');

    const guardRes = await GET(
      new NextRequest('http://localhost/api/student/analytics/summary', {
        headers: {
          cookie: 'sb-access-token=guard-jwt',
          Authorization: 'Bearer guard-jwt',
        },
      })
    );
    expect(guardRes.status).toBe(401);

    // 2. Spoofed userId/studentId query parameter ignored; only stu-1's attempts returned
    const allRes = await GET(
      new NextRequest('http://localhost/api/student/analytics/summary?userId=stu-2&studentId=stu-2', {
        headers: { cookie: `ep-student-session=${rawToken}` },
      })
    );
    expect(allRes.status).toBe(200);
    expect(allRes.headers.get('Cache-Control')).toBe('no-store');

    const allJson = await allRes.json();
    expect(Object.keys(allJson).sort()).toEqual([
      'bestAttempt',
      'filters',
      'latestAttempt',
      'profile',
      'serverTime',
      'summary',
    ]);
    expect(Object.keys(allJson.summary).sort()).toEqual([
      'accuracy',
      'averagePercentage',
      'averageScore',
      'bestPercentage',
      'bestScore',
      'completedAttempts',
      'completionRate',
      'latestPercentage',
      'latestScore',
      'totalAttempts',
      'totalCorrect',
      'totalIncorrect',
      'totalQuestionsEvaluated',
      'totalUnanswered',
    ]);

    expect(allJson.profile).toEqual({
      id: 'stu-1',
      displayName: 'Aarav',
      targetClass: 6,
    });
    expect(allJson.summary.completedAttempts).toBe(2);
    expect(allJson.summary.averageScore).toBe(7.5);
    expect(allJson.summary.bestScore).toBe(9);
    expect(allJson.summary.latestScore).toBe(6);
    expect(allJson.summary.accuracy).toBe(83.33); // 5 correct / 6 attempted items
    expect(allJson.summary.completionRate).toBe(100);
    expect(allJson.latestAttempt?.attemptId).toBe('att-stu1-jnvst');
    expect(allJson.bestAttempt?.attemptId).toBe('att-stu1-aissee');

    // Verify internal evaluation/answer-key/session fields are absent
    const serialized = JSON.stringify(allJson);
    for (const forbidden of [
      'evaluationId',
      'evaluationRevision',
      'scoringAlgorithmVersion',
      'evaluationReason',
      'correctOption',
      'correct_option',
      'explanation',
      'question_answer_keys',
      'activeSessionToken',
      'pinHash',
      'stu-2',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }

    // 3. Exam filter isolation (?examSlug=aissee)
    const aisseeRes = await GET(
      new NextRequest('http://localhost/api/student/analytics/summary?examSlug=aissee', {
        headers: { cookie: `ep-student-session=${rawToken}` },
      })
    );
    expect(aisseeRes.status).toBe(200);
    const aisseeJson = await aisseeRes.json();
    expect(aisseeJson.summary.completedAttempts).toBe(1);
    expect(aisseeJson.summary.bestScore).toBe(9);
    expect(aisseeJson.summary.latestScore).toBe(9);

    // 4. Class isolation (Class 6 student blocked from Class 9 analytics -> 403)
    const crossClassRes = await GET(
      new NextRequest('http://localhost/api/student/analytics/summary?targetClass=9', {
        headers: { cookie: `ep-student-session=${rawToken}` },
      })
    );
    expect(crossClassRes.status).toBe(403);
    expect(crossClassRes.headers.get('Cache-Control')).toBe('no-store');

    // 5. Invalid filter inputs rejected with 400
    const badClassRes = await GET(
      new NextRequest('http://localhost/api/student/analytics/summary?targetClass=8', {
        headers: { cookie: `ep-student-session=${rawToken}` },
      })
    );
    expect(badClassRes.status).toBe(400);

    const badSlugRes = await GET(
      new NextRequest('http://localhost/api/student/analytics/summary?examSlug=bad%20slug!', {
        headers: { cookie: `ep-student-session=${rawToken}` },
      })
    );
    expect(badSlugRes.status).toBe(400);

    // 6. Zero-attempt student receives 200 with safe zeros
    const zeroToken = 'student-zero-token';
    world.sessions.set('sess-2', {
      id: 'sess-2',
      userId: 'stu-unassigned',
      accountType: 'student',
      sessionKind: 'student_web',
      tokenHash: hashSessionToken(zeroToken),
      issuedAt: '2026-12-13T13:00:00.000Z',
      expiresAt: '2026-12-13T16:00:00.000Z',
      lastSeenAt: '2026-12-13T13:00:00.000Z',
      revokedAt: null,
      revokedReason: null,
      deviceLabel: null,
    });
    const zeroRes = await GET(
      new NextRequest('http://localhost/api/student/analytics/summary', {
        headers: { cookie: `ep-student-session=${zeroToken}` },
      })
    );
    expect(zeroRes.status).toBe(200);
    const zeroJson = await zeroRes.json();
    expect(zeroJson.summary.totalAttempts).toBe(0);
    expect(zeroJson.summary.completedAttempts).toBe(0);
    expect(zeroJson.summary.accuracy).toBe(0);
    expect(zeroJson.summary.completionRate).toBe(0);
    expect(zeroJson.latestAttempt).toBeNull();
    expect(zeroJson.bestAttempt).toBeNull();
  });
});
