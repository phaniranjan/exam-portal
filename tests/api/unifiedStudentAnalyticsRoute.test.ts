import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

import {
  StudentAuthService,
  type StoredStudentAuthBundle,
  type StudentAuthRepository,
} from '@/src/application/services/studentAuthService';
import {
  encodeUnifiedHistoryCursor,
  UnifiedStudentAnalyticsService,
  type UnifiedStudentAnalyticsRepository,
} from '@/src/application/services/unifiedStudentAnalyticsService';
import { hashSessionToken } from '@/src/infrastructure/auth/sessionTokens';
import type { AuthSession, ConsentRecord, IdentityAccount } from '@/src/domain/identity';

function createUnifiedRouteWorld() {
  const profiles = new Map<string, IdentityAccount>();
  const consents: ConsentRecord[] = [];
  const sessions = new Map<string, AuthSession>();

  profiles.set('11111111-1111-4111-8111-111111111111', {
    id: '11111111-1111-4111-8111-111111111111',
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
    studentUserId: '11111111-1111-4111-8111-111111111111',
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

  function seedSession(userId: string, rawToken: string, expiresAt: string) {
    sessions.set(`sess-${rawToken}`, {
      id: `sess-${rawToken}`,
      userId,
      accountType: 'student',
      sessionKind: 'student_web',
      tokenHash: hashSessionToken(rawToken),
      issuedAt: '2026-12-13T17:00:00.000Z',
      expiresAt,
      revokedAt: null,
      revokedReason: null,
      lastSeenAt: '2026-12-13T17:00:00.000Z',
      deviceLabel: null,
    });
  }

  let capturedLimit: number | undefined;
  let capturedCursorId: string | undefined;

  const repo: UnifiedStudentAnalyticsRepository = {
    async getUnifiedAnalytics(q) {
      capturedLimit = q.limit;
      capturedCursorId = q.cursor?.id;
      return {
        summary: {
          mockAttemptsCount: 1,
          practiceSessionsCount: 1,
          combinedCompletedCount: 2,
          averageScorePercentage: 70,
          averageAccuracy: 75,
          totalAnsweredQuestions: 20,
          mock: {
            completedCount: 1,
            averageScorePercentage: 80,
            accuracy: 80,
            answeredQuestions: 15,
            correctCount: 12,
            incorrectCount: 3,
            unansweredCount: 0,
            bestPercentage: 80,
            latestPercentage: 80,
            latestEvaluatedAt: '2026-12-13T17:00:00.000Z',
          },
          practice: {
            completedCount: 1,
            averageScorePercentage: 60,
            accuracy: 60,
            answeredQuestions: 5,
            correctCount: 3,
            incorrectCount: 2,
            unansweredCount: 0,
            bestPercentage: 60,
            latestPercentage: 60,
            latestEvaluatedAt: '2026-12-13T18:00:00.000Z',
          },
        },
        historyItems: [],
        hasMoreHistory: false,
        subjectTrendRows: [],
      };
    },
  };

  return {
    authService: new StudentAuthService(authRepo, { nowProvider: () => '2026-12-13T19:00:00.000Z' }),
    seedSession,
    analyticsService: new UnifiedStudentAnalyticsService(repo),
    getCaptured: () => ({ capturedLimit, capturedCursorId }),
  };
}

let world = createUnifiedRouteWorld();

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

vi.mock('@/src/infrastructure/supabase/unifiedStudentAnalyticsRepository', () => ({
  SupabaseUnifiedStudentAnalyticsRepository: vi.fn(),
  createUnifiedStudentAnalyticsServiceForUser: () => world.analyticsService,
}));

import { GET } from '@/app/api/student/analytics/unified/route';

describe('Phase 3.3.4.1 GET /api/student/analytics/unified (TDD)', () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    process.env = {
      ...origEnv,
      NODE_ENV: 'test',
      APP_BASE_URL: 'http://localhost',
      STUDENT_SESSION_SECRET: 'u'.repeat(64),
    };
    world = createUnifiedRouteWorld();
  });

  afterEach(() => {
    process.env = { ...origEnv };
  });

  it('enforces student auth, filter/cursor validation, class isolation, no-store headers, and safe payloads', async () => {
    const unauthRes = await GET(new NextRequest('http://localhost/api/student/analytics/unified'));
    expect(unauthRes.status).toBe(401);

    const rawToken = 'unified-route-tok';
    world.seedSession(
      '11111111-1111-4111-8111-111111111111',
      rawToken,
      '2026-12-13T21:00:00.000Z'
    );

    const badCursorRes = await GET(
      new NextRequest('http://localhost/api/student/analytics/unified?cursor=bad_cursor', {
        headers: { cookie: `ep-student-session=${rawToken}` },
      })
    );
    expect(badCursorRes.status).toBe(400);

    const crossClassRes = await GET(
      new NextRequest('http://localhost/api/student/analytics/unified?targetClass=9', {
        headers: { cookie: `ep-student-session=${rawToken}` },
      })
    );
    expect(crossClassRes.status).toBe(403);

    const validCursor = encodeUnifiedHistoryCursor({
      evaluatedAt: '2026-12-13T18:00:00.000Z',
      activityKind: 'SUBJECT_PRACTICE',
      id: '22222222-2222-4222-8222-222222222222',
    });
    const okRes = await GET(
      new NextRequest(
        `http://localhost/api/student/analytics/unified?examSlug=aissee&activityKind=ALL&limit=15&cursor=${encodeURIComponent(validCursor)}`,
        {
          headers: { cookie: `ep-student-session=${rawToken}` },
        }
      )
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('Cache-Control')).toBe('no-store');

    const json = await okRes.json();
    expect(json.summary.averageScorePercentage).toBe(70);
    expect(json.trendConfig.minEvaluations).toBe(6);
    expect(world.getCaptured()).toEqual({
      capturedLimit: 15,
      capturedCursorId: '22222222-2222-4222-8222-222222222222',
    });
  });
});
