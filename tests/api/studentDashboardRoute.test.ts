import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

import {
  StudentAuthForbiddenError,
  StudentAuthService,
  type StoredStudentAuthBundle,
  type StudentAuthRepository,
} from '@/src/application/services/studentAuthService';
import {
  StudentDashboardService,
  type StudentDashboardAttemptRecord,
  type StudentDashboardPaperRecord,
  type StudentDashboardRepository,
} from '@/src/application/services/studentDashboardService';
import { hashPin } from '@/src/infrastructure/auth/pinHasher';
import { hashSessionToken } from '@/src/infrastructure/auth/sessionTokens';
import type { AuthSession, ConsentRecord, IdentityAccount } from '@/src/domain/identity';

function createDashboardApiWorld() {
  let nowIso = '2026-12-11T17:00:00.000Z';
  const profiles = new Map<string, IdentityAccount>();
  const consents: ConsentRecord[] = [];
  const sessions = new Map<string, AuthSession>();
  const papers: StudentDashboardPaperRecord[] = [
    {
      id: 'b0000000-0000-0000-0000-000000000001',
      examId: 'a0000000-0000-0000-0000-000000000001',
      examSlug: 'aissee',
      examName: 'AISSEE',
      title: 'AISSEE 2024 Model Paper - Class 6',
      year: 2024,
      targetClass: 6,
      durationMinutes: 25,
      totalMarks: 12,
      sections: ['Mathematics', 'Intelligence'],
      isPublished: true,
      questionCount: 5,
    },
    {
      id: 'b0000000-0000-0000-0000-000000000002',
      examId: 'a0000000-0000-0000-0000-000000000001',
      examSlug: 'aissee',
      examName: 'AISSEE',
      title: 'AISSEE 2024 Model Paper - Class 9',
      year: 2024,
      targetClass: 9,
      durationMinutes: 150,
      totalMarks: 400,
      sections: ['Mathematics'],
      isPublished: true,
      questionCount: 150,
    },
  ];
  const attempts: StudentDashboardAttemptRecord[] = [];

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

  const dashRepo: StudentDashboardRepository = {
    async listPublishedPapersWithExams() {
      return papers;
    },
    async listInProgressAttemptsForStudent(studentUserId) {
      return attempts.filter((a) => a.userId === studentUserId);
    },
  };

  return {
    profiles,
    consents,
    sessions,
    papers,
    attempts,
    studentAuthService: new StudentAuthService(authRepo, { nowProvider: () => nowIso }),
    dashboardService: new StudentDashboardService(dashRepo, () => nowIso),
    setNow: (iso: string) => {
      nowIso = iso;
    },
  };
}

let world = createDashboardApiWorld();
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

vi.mock('@/src/infrastructure/supabase/studentDashboardRepository', () => ({
  SupabaseStudentDashboardRepository: vi.fn(),
  createStudentDashboardService: () => world.dashboardService,
}));

describe('GET /api/student/dashboard integration & security (TDD)', () => {
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    world = createDashboardApiWorld();
    envState.supabaseConfigured = true;
    envState.serviceRoleConfigured = true;
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      STUDENT_SESSION_SECRET: 's'.repeat(64),
    };
    await hashPin('482915');
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('returns allowlisted dashboard DTO for valid student session, ignoring spoofed ?studentId query params', async () => {
    const rawToken = 'valid-student-opaque-token-123456';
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
    world.attempts.push({
      id: 'att-stu-1',
      userId: 'stu-1',
      paperId: 'b0000000-0000-0000-0000-000000000001',
      status: 'IN_PROGRESS',
      startedAt: '2026-12-11T17:00:00.000Z',
      expiresAt: '2026-12-11T17:25:00.000Z',
      responses: { q1: 'A' },
      lastSyncVersion: 1,
    });
    world.attempts.push({
      id: 'att-other',
      userId: 'stu-OTHER',
      paperId: 'b0000000-0000-0000-0000-000000000001',
      status: 'IN_PROGRESS',
      startedAt: '2026-12-11T17:00:00.000Z',
      expiresAt: '2026-12-11T17:25:00.000Z',
      responses: { q1: 'B' },
      lastSyncVersion: 1,
    });

    const { GET } = await import('@/app/api/student/dashboard/route');
    const res = await GET(
      new NextRequest('http://localhost/api/student/dashboard?studentId=stu-OTHER&userId=stu-OTHER', {
        headers: { cookie: `ep-student-session=${rawToken}` },
      })
    );

    expect(res.status).toBe(200);
    const bodyText = await res.text();
    expect(bodyText).not.toContain(rawToken);
    expect(bodyText).not.toContain('correct_option');
    expect(bodyText).not.toContain('explanation');
    expect(bodyText).not.toContain('att-other');

    const json = JSON.parse(bodyText) as {
      profile: { id: string; displayName: string; targetClass: number };
      activeAttempt: { attemptId: string; remainingSeconds: number } | null;
      availableExaminations: Array<{ id: string }>;
    };
    expect(json.profile.id).toBe('stu-1');
    expect(json.profile.displayName).toBe('Aarav');
    expect(json.profile.targetClass).toBe(6);
    expect(json.activeAttempt?.attemptId).toBe('att-stu-1');
    expect(json.activeAttempt?.remainingSeconds).toBe(1500);
    expect(json.availableExaminations.map((p) => p.id)).toEqual([
      'b0000000-0000-0000-0000-000000000001',
    ]);
  });

  it('rejects unauthenticated, malformed, expired, guardian-JWT, consent-withdrawn, and deactivated requests and fails closed when unconfigured', async () => {
    const { GET } = await import('@/app/api/student/dashboard/route');

    // Missing cookie -> 401
    expect((await GET(new NextRequest('http://localhost/api/student/dashboard'))).status).toBe(401);

    // Guardian Supabase cookie / Bearer JWT cannot substitute -> 401
    expect(
      (
        await GET(
          new NextRequest('http://localhost/api/student/dashboard', {
            headers: {
              cookie: 'sb-access-token=guard-jwt-123',
              Authorization: 'Bearer guard-jwt-123',
            },
          })
        )
      ).status
    ).toBe(401);

    // Malformed / unknown student cookie -> 401
    expect(
      (
        await GET(
          new NextRequest('http://localhost/api/student/dashboard', {
            headers: { cookie: 'ep-student-session=unknown-token' },
          })
        )
      ).status
    ).toBe(401);

    const rawToken = 'valid-student-opaque-token-2';
    world.sessions.set('sess-2', {
      id: 'sess-2',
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

    // Consent withdrawal -> 403
    world.consents[0] = {
      ...world.consents[0]!,
      consentStatus: 'withdrawn',
      withdrawnAt: '2026-12-11T17:02:00.000Z',
    };
    expect(
      (
        await GET(
          new NextRequest('http://localhost/api/student/dashboard', {
            headers: { cookie: `ep-student-session=${rawToken}` },
          })
        )
      ).status
    ).toBe(403);

    // Restore consent, deactivate account -> 403
    world.consents[0] = { ...world.consents[0]!, consentStatus: 'granted', withdrawnAt: null };
    world.profiles.set('stu-1', {
      ...world.profiles.get('stu-1')!,
      accountStatus: 'deactivated',
    });
    expect(
      (
        await GET(
          new NextRequest('http://localhost/api/student/dashboard', {
            headers: { cookie: `ep-student-session=${rawToken}` },
          })
        )
      ).status
    ).toBe(403);

    // Reactivate, advance past session expiry -> 401
    world.profiles.set('stu-1', { ...world.profiles.get('stu-1')!, accountStatus: 'active' });
    world.setNow('2026-12-11T19:00:00.000Z');
    expect(
      (
        await GET(
          new NextRequest('http://localhost/api/student/dashboard', {
            headers: { cookie: `ep-student-session=${rawToken}` },
          })
        )
      ).status
    ).toBe(401);

    // Unconfigured service -> 503
    envState.supabaseConfigured = false;
    expect(
      (
        await GET(
          new NextRequest('http://localhost/api/student/dashboard', {
            headers: { cookie: `ep-student-session=${rawToken}` },
          })
        )
      ).status
    ).toBe(503);

    // Verify StudentAuthForbiddenError reference is exercised
    expect(new StudentAuthForbiddenError('blocked')).toBeInstanceOf(Error);
  });
});
