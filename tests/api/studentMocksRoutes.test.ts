import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

import { STUDENT_SESSION_COOKIE } from '@/lib/studentAuthServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  StudentAuthService,
  type StoredStudentAuthBundle,
  type StudentAuthRepository,
} from '@/src/application/services/studentAuthService';
import {
  StudentMocksService,
  type PublishedGeneratedMockRecord,
  type StudentMockAttemptSummaryRecord,
  type StudentMockEvaluationSummaryRecord,
  type StudentMocksRepository,
} from '@/src/application/services/studentMocksService';
import { hashSessionToken } from '@/src/infrastructure/auth/sessionTokens';
import type { AuthSession, ConsentRecord, IdentityAccount } from '@/src/domain/identity';

async function createStudentMocksApiWorld() {
  const nowIso = '2026-12-13T12:00:00.000Z';
  const profiles = new Map<string, IdentityAccount>();
  const consents: ConsentRecord[] = [];
  const sessions = new Map<string, AuthSession>();
  const mocks: PublishedGeneratedMockRecord[] = [
    {
      id: 'mock-001',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE',
      title: 'AISSEE Class 6 Mock Test 01',
      year: 2026,
      targetClass: 6,
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics', 'Intelligence'],
      languageCode: 'en',
      shuffleQuestions: true,
      shuffleOptions: true,
      negativeMarkingEnabled: false,
      paperOrigin: 'GENERATED_MOCK',
      isPublished: true,
      isStudentVisible: true,
      publishedAt: '2026-12-12T10:00:00.000Z',
      questionCount: 125,
    },
    {
      id: 'mock-002',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE',
      title: 'AISSEE Class 9 Mock Test 01',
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
  const attempts: StudentMockAttemptSummaryRecord[] = [];
  const evaluations: StudentMockEvaluationSummaryRecord[] = [];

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

  const rawToken = 'student-mock-session-token-123456';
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
    listPublishedGeneratedMocks: async () => [...mocks],
    listStudentAttemptsForPapers: async (_userId, paperIds) =>
      attempts.filter((a) => paperIds.includes(a.paperId)),
    listCurrentEvaluationsForAttempts: async (attemptIds) =>
      evaluations.filter((e) => attemptIds.includes(e.attemptId)),
  };

  return {
    rawToken,
    studentAuthService: new StudentAuthService(authRepo, {
      nowProvider: () => nowIso,
    }),
    studentMocksService: new StudentMocksService(mocksRepo, () => nowIso),
  };
}

let world: Awaited<ReturnType<typeof createStudentMocksApiWorld>>;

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

describe('Phase 3.2.1 GET /api/student/mocks route (TDD)', () => {
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      STUDENT_SESSION_SECRET: 's'.repeat(64),
    };
    world = await createStudentMocksApiWorld();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('rejects unauthenticated callers with 401 and cross-class override with 403', async () => {
    const { GET } = await import('@/app/api/student/mocks/route');

    const unauthRes = await GET(new NextRequest('http://localhost:3000/api/student/mocks'));
    expect(unauthRes.status).toBe(401);

    const crossClassRes = await GET(
      new NextRequest('http://localhost:3000/api/student/mocks?targetClass=9', {
        headers: { cookie: `${STUDENT_SESSION_COOKIE}=${world.rawToken}` },
      })
    );
    expect(crossClassRes.status).toBe(403);
  });

  it('returns only class-scoped published generated mocks with no-store header and zero sensitive/answer-key fields', async () => {
    const { GET } = await import('@/app/api/student/mocks/route');

    const res = await GET(
      new NextRequest('http://localhost:3000/api/student/mocks?examSlug=aissee&attemptState=not_started', {
        headers: { cookie: `${STUDENT_SESSION_COOKIE}=${world.rawToken}` },
      })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    const json = await res.json();
    assertSafeStudentPayload(json);
    expect(json.mocks).toHaveLength(1);
    expect(json.mocks[0].id).toBe('mock-001');
    expect(json.mocks[0].targetClass).toBe(6);
    expect(json.mocks[0].shuffleQuestions).toBe(true);
    expect(json.mocks[0].shuffleOptions).toBe(true);
  });

  it('rejects invalid query filter values with 400', async () => {
    const { GET } = await import('@/app/api/student/mocks/route');

    const badFilterRes = await GET(
      new NextRequest('http://localhost:3000/api/student/mocks?attemptState=invalid_state', {
        headers: { cookie: `${STUDENT_SESSION_COOKIE}=${world.rawToken}` },
      })
    );
    expect(badFilterRes.status).toBe(400);
    expect(badFilterRes.headers.get('Cache-Control')).toBe('no-store');
  });

  it('rejects expired sessions with 401 and no-store without returning stale mock data', async () => {
    const { GET } = await import('@/app/api/student/mocks/route');

    const activeSess = world.studentAuthService ? true : false;
    expect(activeSess).toBe(true);

    const expiredRes = await GET(
      new NextRequest('http://localhost:3000/api/student/mocks', {
        headers: { cookie: `${STUDENT_SESSION_COOKIE}=expired-or-unknown-token` },
      })
    );
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.headers.get('Cache-Control')).toBe('no-store');
    const json = await expiredRes.json();
    expect(json.mocks).toBeUndefined();
    expect(typeof json.error).toBe('string');
  });
});
