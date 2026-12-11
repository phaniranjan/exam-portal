import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

import {
  RateLimitExceededError,
  StudentAuthForbiddenError,
  StudentCredentialConflictError,
  StudentInvalidCredentialsError,
  StudentLockoutError,
  StudentPinResetRequiredError,
  StudentSessionInvalidError,
} from '@/src/application/services/studentAuthService';
import { AuthenticationError } from '@/lib/authServer';
import { CredentialPolicyError } from '@/src/domain/identity';

const mockEnvState = {
  supabaseConfigured: true,
  serviceRoleConfigured: true,
  authenticatedGuardian: {
    userId: 'guard-1',
    email: 'parent@example.com',
    accessToken: 'guard-jwt-1',
    emailVerified: true,
  } as {
    userId: string;
    email: string | null;
    accessToken: string;
    emailVerified: boolean;
  } | null,
};

const mockStudentAuthService = {
  loginWithPin: vi.fn(),
  validateStudentSession: vi.fn(),
  rotateStudentSession: vi.fn(),
  logoutStudentSession: vi.fn(),
  guardianSetStudentCredentials: vi.fn(),
  guardianUnlockStudent: vi.fn(),
};

vi.mock('@/lib/supabaseServer', () => ({
  isSupabaseServerConfigured: () => mockEnvState.supabaseConfigured,
  isServiceRoleConfigured: () => mockEnvState.serviceRoleConfigured,
  createPrivilegedServiceRoleClient: vi.fn(),
  createUserScopedSupabaseClient: vi.fn(),
  createPublicServerSupabaseClient: vi.fn(),
  extractBearerToken: (h: string | null | undefined) =>
    h?.startsWith('Bearer ') ? h.slice(7).trim() || null : null,
}));

vi.mock('@/lib/guardianAuthServer', async () => {
  const actual = await vi.importActual<typeof import('@/lib/guardianAuthServer')>(
    '@/lib/guardianAuthServer'
  );
  return {
    ...actual,
    authenticateGuardianRequest: vi.fn(async () => {
      if (!mockEnvState.authenticatedGuardian) {
        throw new AuthenticationError('Authentication required.');
      }
      return mockEnvState.authenticatedGuardian;
    }),
  };
});

vi.mock('@/src/infrastructure/supabase/studentAuthRepository', () => ({
  SupabaseStudentAuthRepository: vi.fn(),
  createStudentAuthService: () => mockStudentAuthService,
}));

describe('Phase 2.3b student auth & guardian credential route contracts (TDD)', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalSecret = process.env.STUDENT_SESSION_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    mockEnvState.supabaseConfigured = true;
    mockEnvState.serviceRoleConfigured = true;
    mockEnvState.authenticatedGuardian = {
      userId: 'guard-1',
      email: 'parent@example.com',
      accessToken: 'guard-jwt-1',
      emailVerified: true,
    };
    process.env.STUDENT_SESSION_SECRET = 'z'.repeat(64);
    vi.stubEnv('NODE_ENV', 'test');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete process.env.APP_ORIGIN;
    if (originalNodeEnv !== undefined) vi.stubEnv('NODE_ENV', originalNodeEnv);
    if (originalSecret !== undefined) {
      process.env.STUDENT_SESSION_SECRET = originalSecret;
    } else {
      delete process.env.STUDENT_SESSION_SECRET;
    }
  });

  it('POST /api/auth/student/login sets HttpOnly cookie in dev/prod without leaking token in JSON and rejects cross-site CSRF', async () => {
    const { POST: login } = await import('@/app/api/auth/student/login/route');

    const crossOriginRes = await login(
      new NextRequest('http://localhost/api/auth/student/login', {
        method: 'POST',
        headers: { Origin: 'https://evil.example' },
        body: JSON.stringify({ username: 'aarav.06', pin: '482915' }),
      })
    );
    expect(crossOriginRes.status).toBe(403);
    expect(mockStudentAuthService.loginWithPin).not.toHaveBeenCalled();

    const missingOriginRes = await login(
      new NextRequest('http://localhost/api/auth/student/login', {
        method: 'POST',
        body: JSON.stringify({ username: 'aarav.06', pin: '482915' }),
      })
    );
    expect(missingOriginRes.status).toBe(403);

    vi.stubEnv('NODE_ENV', 'production');
    process.env.APP_ORIGIN = 'https://portal.example';
    mockStudentAuthService.loginWithPin.mockResolvedValueOnce({
      rawSessionToken: 'opaque-raw-secret-token-value',
      expiresAt: '2026-12-12T02:00:00.000Z',
      student: {
        id: 'stu-1',
        accountType: 'student',
        displayName: 'Aarav',
        targetClass: 6,
        accountStatus: 'active',
        roles: ['student'],
      },
    });

    const okRes = await login(
      new NextRequest('http://localhost/api/auth/student/login', {
        method: 'POST',
        headers: {
          Origin: 'https://portal.example',
          'x-forwarded-for': '203.0.113.10, 10.0.0.1',
        },
        body: JSON.stringify({ username: 'aarav.06', pin: '482915' }),
      })
    );
    expect(okRes.status).toBe(200);
    const bodyText = await okRes.text();
    expect(bodyText).not.toContain('opaque-raw-secret-token-value');
    expect(bodyText).not.toContain('482915');
    const parsed = JSON.parse(bodyText) as { authenticated: boolean; student: { id: string } };
    expect(parsed.authenticated).toBe(true);
    expect(parsed.student.id).toBe('stu-1');

    const setCookie = okRes.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('ep-student-session=opaque-raw-secret-token-value');
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Path=\//i);
    expect(setCookie).toMatch(/Secure/i);
  });

  it('POST /api/auth/student/login maps invalid credentials (401), lockout (423), rate-limit (429 + Retry-After), PIN reset required (403), and missing secret (503)', async () => {
    const { POST: login } = await import('@/app/api/auth/student/login/route');

    const req = () =>
      new NextRequest('http://localhost/api/auth/student/login', {
        method: 'POST',
        headers: { Origin: 'http://localhost' },
        body: JSON.stringify({ username: 'aarav.06', pin: '000001' }),
      });

    mockStudentAuthService.loginWithPin.mockRejectedValueOnce(
      new StudentInvalidCredentialsError('Invalid username or PIN.')
    );
    expect((await login(req())).status).toBe(401);

    mockStudentAuthService.loginWithPin.mockRejectedValueOnce(
      new StudentLockoutError('Locked', '2026-12-11T17:30:00.000Z')
    );
    const lockRes = await login(req());
    expect(lockRes.status).toBe(423);

    mockStudentAuthService.loginWithPin.mockRejectedValueOnce(
      new RateLimitExceededError('Too many attempts', 240)
    );
    const rlRes = await login(req());
    expect(rlRes.status).toBe(429);
    expect(rlRes.headers.get('retry-after')).toBe('240');

    mockStudentAuthService.loginWithPin.mockRejectedValueOnce(new StudentPinResetRequiredError());
    expect((await login(req())).status).toBe(403);

    delete process.env.STUDENT_SESSION_SECRET;
    expect((await login(req())).status).toBe(503);
  });

  it('GET /api/auth/student/session, POST /api/auth/student/rotate, and POST /api/auth/student/logout handle cookies and CSRF safely', async () => {
    const { GET: getSession } = await import('@/app/api/auth/student/session/route');
    const { POST: rotateSession } = await import('@/app/api/auth/student/rotate/route');
    const { POST: logoutSession } = await import('@/app/api/auth/student/logout/route');

    // Missing cookie -> 401
    expect(
      (await getSession(new NextRequest('http://localhost/api/auth/student/session'))).status
    ).toBe(401);

    // Valid cookie -> 200 without raw token
    mockStudentAuthService.validateStudentSession.mockResolvedValueOnce({
      sessionId: 'sess-1',
      sessionKind: 'student_web',
      issuedAt: '2026-12-11T17:00:00.000Z',
      expiresAt: '2026-12-11T19:00:00.000Z',
      lastSeenAt: '2026-12-11T17:05:00.000Z',
      deviceLabel: 'Tablet',
      student: {
        id: 'stu-1',
        accountType: 'student',
        displayName: 'Aarav',
        targetClass: 6,
        accountStatus: 'active',
        roles: ['student'],
      },
    });
    const sessRes = await getSession(
      new NextRequest('http://localhost/api/auth/student/session', {
        headers: { cookie: 'ep-student-session=raw-tok-1' },
      })
    );
    expect(sessRes.status).toBe(200);
    const sessBody = await sessRes.text();
    expect(sessBody).not.toContain('raw-tok-1');

    // Rotate blocks cross-site CSRF
    expect(
      (
        await rotateSession(
          new NextRequest('http://localhost/api/auth/student/rotate', {
            method: 'POST',
            headers: {
              Origin: 'https://attacker.example',
              cookie: 'ep-student-session=raw-tok-1',
            },
          })
        )
      ).status
    ).toBe(403);

    // Rotate sets replacement cookie and omits token from JSON
    mockStudentAuthService.rotateStudentSession.mockResolvedValueOnce({
      rawSessionToken: 'raw-tok-2',
      expiresAt: '2026-12-11T19:15:00.000Z',
      student: {
        id: 'stu-1',
        accountType: 'student',
        displayName: 'Aarav',
        targetClass: 6,
        accountStatus: 'active',
        roles: ['student'],
      },
    });
    const rotRes = await rotateSession(
      new NextRequest('http://localhost/api/auth/student/rotate', {
        method: 'POST',
        headers: {
          Origin: 'http://localhost',
          cookie: 'ep-student-session=raw-tok-1',
        },
      })
    );
    expect(rotRes.status).toBe(200);
    expect(await rotRes.text()).not.toContain('raw-tok-2');
    expect(rotRes.headers.get('set-cookie')).toContain('ep-student-session=raw-tok-2');

    // Rotate with invalid/replayed token clears cookie and returns 401
    mockStudentAuthService.rotateStudentSession.mockRejectedValueOnce(
      new StudentSessionInvalidError('Session has been revoked.')
    );
    const replayRes = await rotateSession(
      new NextRequest('http://localhost/api/auth/student/rotate', {
        method: 'POST',
        headers: {
          Origin: 'http://localhost',
          cookie: 'ep-student-session=raw-tok-1',
        },
      })
    );
    expect(replayRes.status).toBe(401);
    expect(replayRes.headers.get('set-cookie')).toMatch(/ep-student-session=;.*Max-Age=0/i);

    // Logout clears cookie even if session already expired/revoked
    mockStudentAuthService.logoutStudentSession.mockResolvedValueOnce({
      signedOut: true,
      sessionRevoked: false,
      alreadyExpiredOrRevoked: true,
    });
    const outRes = await logoutSession(
      new NextRequest('http://localhost/api/auth/student/logout', {
        method: 'POST',
        headers: {
          Origin: 'http://localhost',
          cookie: 'ep-student-session=raw-tok-2',
        },
      })
    );
    expect(outRes.status).toBe(200);
    expect(outRes.headers.get('set-cookie')).toMatch(/ep-student-session=;.*Max-Age=0/i);
  });

  it('PUT /api/guardian/students/[studentId]/credentials & POST /unlock verify guardian actor, block spoofing/CSRF, and map policy/conflict errors', async () => {
    const { PUT: putCredentials } = await import(
      '@/app/api/guardian/students/[studentId]/credentials/route'
    );
    const { POST: postUnlock } = await import(
      '@/app/api/guardian/students/[studentId]/unlock/route'
    );

    // Reject spoofed guardianUserId in body
    const spoofRes = await putCredentials(
      new NextRequest('http://localhost/api/guardian/students/stu-1/credentials', {
        method: 'PUT',
        headers: { Origin: 'http://localhost', Authorization: 'Bearer guard-jwt-1' },
        body: JSON.stringify({
          guardianUserId: 'guard-OTHER',
          username: 'aarav.06',
          pin: '482915',
        }),
      }),
      { params: Promise.resolve({ studentId: 'stu-1' }) }
    );
    expect(spoofRes.status).toBe(403);
    expect(mockStudentAuthService.guardianSetStudentCredentials).not.toHaveBeenCalled();

    // Reject cookie-auth cross-site CSRF on guardian unlock
    const csrfUnlock = await postUnlock(
      new NextRequest('http://localhost/api/guardian/students/stu-1/unlock', {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example',
          cookie: 'sb-access-token=guard-jwt-1',
        },
      }),
      { params: Promise.resolve({ studentId: 'stu-1' }) }
    );
    expect(csrfUnlock.status).toBe(403);

    // Map policy error (400), duplicate username conflict (409), forbidden cross-guardian (403)
    mockStudentAuthService.guardianSetStudentCredentials.mockRejectedValueOnce(
      new CredentialPolicyError('INVALID_PIN_POLICY', 'PIN invalid.')
    );
    expect(
      (
        await putCredentials(
          new NextRequest('http://localhost/api/guardian/students/stu-1/credentials', {
            method: 'PUT',
            headers: { Origin: 'http://localhost', Authorization: 'Bearer guard-jwt-1' },
            body: JSON.stringify({ username: 'aarav.06', pin: '123456' }),
          }),
          { params: Promise.resolve({ studentId: 'stu-1' }) }
        )
      ).status
    ).toBe(400);

    mockStudentAuthService.guardianSetStudentCredentials.mockRejectedValueOnce(
      new StudentCredentialConflictError('Username already taken.')
    );
    expect(
      (
        await putCredentials(
          new NextRequest('http://localhost/api/guardian/students/stu-1/credentials', {
            method: 'PUT',
            headers: { Origin: 'http://localhost', Authorization: 'Bearer guard-jwt-1' },
            body: JSON.stringify({ username: 'taken.06', pin: '482915' }),
          }),
          { params: Promise.resolve({ studentId: 'stu-1' }) }
        )
      ).status
    ).toBe(409);

    mockStudentAuthService.guardianUnlockStudent.mockRejectedValueOnce(
      new StudentAuthForbiddenError('Guardian is not authorized.')
    );
    expect(
      (
        await postUnlock(
          new NextRequest('http://localhost/api/guardian/students/stu-2/unlock', {
            method: 'POST',
            headers: { Origin: 'http://localhost', Authorization: 'Bearer guard-jwt-1' },
          }),
          { params: Promise.resolve({ studentId: 'stu-2' }) }
        )
      ).status
    ).toBe(403);

    // Happy paths derive actor from authenticatedGuardian
    mockStudentAuthService.guardianSetStudentCredentials.mockResolvedValueOnce({
      studentUserId: 'stu-1',
      username: 'aarav.06',
      pinUpdatedAt: '2026-12-11T17:00:00.000Z',
      pinResetRequired: false,
      revokedSessionCount: 0,
    });
    const okCred = await putCredentials(
      new NextRequest('http://localhost/api/guardian/students/stu-1/credentials', {
        method: 'PUT',
        headers: { Origin: 'http://localhost', Authorization: 'Bearer guard-jwt-1' },
        body: JSON.stringify({ username: 'aarav.06', pin: '482915' }),
      }),
      { params: Promise.resolve({ studentId: 'stu-1' }) }
    );
    expect(okCred.status).toBe(200);
    expect(mockStudentAuthService.guardianSetStudentCredentials).toHaveBeenLastCalledWith({
      guardianUserId: 'guard-1',
      emailVerified: true,
      studentUserId: 'stu-1',
      username: 'aarav.06',
      pin: '482915',
      pinResetRequired: false,
    });
  });
});
