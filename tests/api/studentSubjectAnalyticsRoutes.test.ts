import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

import {
  StudentAuthService,
  type StoredStudentAuthBundle,
  type StudentAuthRepository,
} from '@/src/application/services/studentAuthService';
import {
  aggregateStudentSubjectAnalytics,
  StudentSubjectAnalyticsService,
  type StudentSubjectAnalyticsRepository,
  type SubjectAnalyticsAttemptInput,
} from '@/src/application/services/studentSubjectAnalyticsService';
import { hashSessionToken } from '@/src/infrastructure/auth/sessionTokens';
import type { AuthSession, ConsentRecord, IdentityAccount } from '@/src/domain/identity';

function createSubjectAnalyticsRouteWorld() {
  const nowIso = '2026-12-13T16:00:00.000Z';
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

  const records: SubjectAnalyticsAttemptInput[] = [
    {
      attemptId: 'att-stu1-1',
      userId: 'stu-1',
      paperId: 'paper-1',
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
            status: 'incorrect',
            marksAwarded: 0,
            maxMarks: 3,
          },
        ],
      },
    },
    {
      attemptId: 'att-stu1-2',
      userId: 'stu-1',
      paperId: 'paper-2',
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
            status: 'correct',
            marksAwarded: 3,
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
            subjectId: 'subj-intel',
            subjectSlug: 'intelligence',
            subjectName: 'Intelligence',
            displayOrder: 2,
            status: 'correct',
            marksAwarded: 2,
            maxMarks: 2,
          },
        ],
      },
    },
    {
      attemptId: 'att-stu2-secret',
      userId: 'stu-2',
      paperId: 'paper-1',
      paperTitle: 'AISSEE Class 6 Secret Student 2',
      examSlug: 'aissee',
      examName: 'AISSEE',
      targetClass: 6,
      status: 'EVALUATED',
      submittedAt: '2026-12-12T12:00:00.000Z',
      evaluation: {
        evaluationRevision: 1,
        isCurrent: true,
        evaluatedAt: '2026-12-12T12:00:01.000Z',
        items: [
          {
            subjectId: 'subj-gk',
            subjectSlug: 'general-knowledge',
            subjectName: 'General Knowledge',
            displayOrder: 4,
            status: 'correct',
            marksAwarded: 50,
            maxMarks: 50,
          },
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

  const repoForActor = (actorUserId: string): StudentSubjectAnalyticsRepository => ({
    async getSubjectAnalytics(query) {
      if (query.studentUserId !== actorUserId) {
        throw new Error('Cross-student actor violation');
      }
      return aggregateStudentSubjectAnalytics(records, query);
    },
  });

  return {
    sessions,
    studentAuthService: new StudentAuthService(authRepo, { nowProvider: () => nowIso }),
    createSubjectAnalyticsServiceForUser: (actorUserId: string) =>
      new StudentSubjectAnalyticsService(repoForActor(actorUserId), () => nowIso),
  };
}

let world = createSubjectAnalyticsRouteWorld();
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

vi.mock('@/src/infrastructure/supabase/studentSubjectAnalyticsRepository', () => ({
  SupabaseStudentSubjectAnalyticsRepository: vi.fn(),
  createStudentSubjectAnalyticsServiceForUser: (actorUserId: string) =>
    world.createSubjectAnalyticsServiceForUser(actorUserId),
}));

describe('Phase 3.3.2 GET /api/student/analytics/subjects (TDD)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    world = createSubjectAnalyticsRouteWorld();
    envState.supabaseConfigured = true;
    envState.serviceRoleConfigured = true;
    process.env = { ...originalEnv, NODE_ENV: 'test', STUDENT_SESSION_SECRET: 'u'.repeat(64) };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('enforces auth, student ownership, filter validation, no-store headers, and strict DTO allowlist', async () => {
    const rawToken = 'student-subj-analytics-token';
    world.sessions.set('sess-1', {
      id: 'sess-1',
      userId: 'stu-1',
      accountType: 'student',
      sessionKind: 'student_web',
      tokenHash: hashSessionToken(rawToken),
      issuedAt: '2026-12-13T15:00:00.000Z',
      expiresAt: '2026-12-13T18:00:00.000Z',
      lastSeenAt: '2026-12-13T15:00:00.000Z',
      revokedAt: null,
      revokedReason: null,
      deviceLabel: null,
    });

    const { GET } = await import('@/app/api/student/analytics/subjects/route');

    // 1. Rejects unauthenticated and guardian JWT
    const unauth = await GET(new NextRequest('http://localhost/api/student/analytics/subjects'));
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('Cache-Control')).toBe('no-store');

    const guard = await GET(
      new NextRequest('http://localhost/api/student/analytics/subjects', {
        headers: { Authorization: 'Bearer guardian-jwt' },
      })
    );
    expect(guard.status).toBe(401);

    // 2. Spoofed userId ignored; isolates strictly to authenticated student
    const okRes = await GET(
      new NextRequest(
        'http://localhost/api/student/analytics/subjects?studentId=stu-2&userId=stu-2',
        { headers: { cookie: `ep-student-session=${rawToken}` } }
      )
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('Cache-Control')).toBe('no-store');

    const json = await okRes.json();
    expect(Object.keys(json).sort()).toEqual([
      'filters',
      'populationScope',
      'profile',
      'serverTime',
      'subjects',
      'thresholds',
      'totalCompletedAttempts',
      'trend',
      'weakSubjects',
    ]);
    expect(json.totalCompletedAttempts).toBe(2);
    expect(json.populationScope).toEqual({
      allFilteredAttemptsSummarized: 2,
      recentAttemptsShownInTrend: 2,
      trendLimit: 20,
      isTrendTruncated: false,
    });
    expect(json.subjects.map((s: { subjectSlug: string }) => s.subjectSlug)).toEqual([
      'mathematics',
      'intelligence',
    ]);
    expect(json.weakSubjects.map((w: { subjectSlug: string }) => w.subjectSlug)).toEqual([
      'mathematics',
    ]);

    const serialized = JSON.stringify(json);
    for (const forbidden of [
      'stu-2',
      'General Knowledge',
      'correctOption',
      'correct_option',
      'explanation',
      'evaluationId',
      'evaluationRevision',
      'question_answer_keys',
      'activeSessionToken',
      'pinHash',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }

    // 3. Date filter & class isolation
    const dateRes = await GET(
      new NextRequest(
        'http://localhost/api/student/analytics/subjects?fromDate=2026-12-11&toDate=2026-12-13',
        { headers: { cookie: `ep-student-session=${rawToken}` } }
      )
    );
    expect(dateRes.status).toBe(200);
    const dateJson = await dateRes.json();
    expect(dateJson.totalCompletedAttempts).toBe(1);

    const crossClass = await GET(
      new NextRequest('http://localhost/api/student/analytics/subjects?targetClass=9', {
        headers: { cookie: `ep-student-session=${rawToken}` },
      })
    );
    expect(crossClass.status).toBe(403);
    expect(crossClass.headers.get('Cache-Control')).toBe('no-store');

    // 4. Invalid filters return 400
    for (const badQuery of [
      'targetClass=7',
      'fromDate=not-a-date',
      'fromDate=2026-12-15&toDate=2026-12-01',
      'trendLimit=999',
      'examSlug=bad%20slug!',
    ]) {
      const badRes = await GET(
        new NextRequest(`http://localhost/api/student/analytics/subjects?${badQuery}`, {
          headers: { cookie: `ep-student-session=${rawToken}` },
        })
      );
      expect(badRes.status).toBe(400);
      expect(badRes.headers.get('Cache-Control')).toBe('no-store');
    }
  });
});
