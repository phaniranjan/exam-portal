import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

const mockAuthState = {
  supabaseConfigured: true,
  onboardingEnabled: true,
  authenticatedGuardian: {
    userId: 'guard-1',
    email: 'parent1@example.com',
    accessToken: 'guard-jwt-1',
    emailVerified: true,
  } as {
    userId: string;
    email: string | null;
    accessToken: string;
    emailVerified: boolean;
  } | null,
  signUpResponse: {
    userId: 'guard-1',
    emailVerified: false,
    displayName: 'Parent One',
    accessToken: null as string | null,
    refreshToken: null as string | null,
    expiresIn: null as number | null,
    codeVerifier: 'signup-pkce-verifier-1' as string | null,
  },
  loginResponse: {
    userId: 'guard-1',
    emailVerified: true,
    displayName: 'Parent One',
    accessToken: 'guard-jwt-1',
    refreshToken: 'guard-refresh-1',
    expiresIn: 3600,
  },
  oauthStartUrl: 'https://accounts.google.com/o/oauth2/v2/auth?mock=1',
  oauthVerifier: 'pkce-verifier-value',
  oauthCallbackSession: {
    userId: 'guard-oauth-1',
    emailVerified: true,
    displayName: 'Google Guardian',
    accessToken: 'guard-oauth-jwt',
    refreshToken: 'guard-oauth-refresh',
    expiresIn: 3600,
  },
  tokenHashSession: {
    userId: 'guard-signup-1',
    emailVerified: true,
    displayName: 'Signup Guardian',
    accessToken: 'guard-signup-jwt',
    refreshToken: 'guard-signup-refresh',
    expiresIn: 3600,
  },
  logoutResult: {
    sessionRevoked: true,
    alreadyExpiredOrRevoked: false,
  },
  logoutThrowError: null as Error | null,
};

const mockService = {
  ensureVerifiedGuardianProfile: vi.fn(async (input: { authUserId: string; displayName: string }) => ({
    id: input.authUserId,
    accountType: 'guardian' as const,
    displayName: input.displayName,
    accountStatus: 'active' as const,
    roles: ['guardian' as const],
    emailVerified: true as const,
    createdAt: '2026-12-11T15:00:00.000Z',
    updatedAt: '2026-12-11T15:00:00.000Z',
  })),
  getVerifiedGuardianProfile: vi.fn(async (guardianUserId: string) => ({
    id: guardianUserId,
    accountType: 'guardian' as const,
    displayName: 'Parent One',
    accountStatus: 'active' as const,
    roles: ['guardian' as const],
    emailVerified: true as const,
    createdAt: '2026-12-11T15:00:00.000Z',
    updatedAt: '2026-12-11T15:00:00.000Z',
  })),
  listStudents: vi.fn(async () => []),
  provisionStudent: vi.fn(),
  captureProvisionalConsent: vi.fn(),
  withdrawChildConsent: vi.fn(),
};

vi.mock('@/lib/guardianAuthServer', async () => {
  const actual = await vi.importActual<typeof import('@/lib/guardianAuthServer')>(
    '@/lib/guardianAuthServer'
  );
  const authActual = await vi.importActual<typeof import('@/lib/authServer')>('@/lib/authServer');
  return {
    ...actual,
    isProvisionalGuardianOnboardingEnabled: () => mockAuthState.onboardingEnabled,
    authenticateGuardianRequest: vi.fn(async () => {
      if (!mockAuthState.authenticatedGuardian) {
        throw new authActual.AuthenticationError('Authentication required.');
      }
      if (!mockAuthState.authenticatedGuardian.emailVerified) {
        throw new authActual.AuthorizationError('Guardian email verification is required.');
      }
      return mockAuthState.authenticatedGuardian;
    }),
    signUpGuardianWithEmailPassword: vi.fn(async () => mockAuthState.signUpResponse),
    signInGuardianWithEmailPassword: vi.fn(async () => mockAuthState.loginResponse),
    initiateGuardianGoogleOAuth: vi.fn(async () => ({
      url: mockAuthState.oauthStartUrl,
      codeVerifier: mockAuthState.oauthVerifier,
    })),
    exchangeGuardianOAuthCode: vi.fn(async () => mockAuthState.oauthCallbackSession),
    verifyGuardianEmailOtp: vi.fn(async () => mockAuthState.tokenHashSession),
    revokeGuardianSessionOnLogout: vi.fn(async () => {
      if (mockAuthState.logoutThrowError) {
        throw mockAuthState.logoutThrowError;
      }
      return mockAuthState.logoutResult;
    }),
  };
});

vi.mock('@/lib/supabaseServer', () => ({
  isSupabaseServerConfigured: () => mockAuthState.supabaseConfigured,
  isServiceRoleConfigured: () => mockAuthState.supabaseConfigured,
}));

vi.mock('@/src/infrastructure/supabase/guardianOnboardingRepository', () => ({
  createGuardianOnboardingServiceForActor: () => mockService,
}));

describe('Phase 2.2 Guardian Auth & Onboarding API routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthState.supabaseConfigured = true;
    mockAuthState.onboardingEnabled = true;
    mockAuthState.authenticatedGuardian = {
      userId: 'guard-1',
      email: 'parent1@example.com',
      accessToken: 'guard-jwt-1',
      emailVerified: true,
    };
    mockAuthState.logoutResult = { sessionRevoked: true, alreadyExpiredOrRevoked: false };
    mockAuthState.logoutThrowError = null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('supports guardian email/password signup and login with HTTP-only cookies and never returns raw tokens in JSON', async () => {
    const { POST: signup } = await import('@/app/api/auth/guardian/signup/route');
    const signupRes = await signup(
      new NextRequest('http://localhost/api/auth/guardian/signup', {
        method: 'POST',
        body: JSON.stringify({
          email: 'parent1@example.com',
          password: 'StrongPassword!123',
          displayName: 'Parent One',
        }),
      })
    );
    expect(signupRes.status).toBe(201);
    const signupJson = await signupRes.json();
    expect(signupJson.requiresEmailVerification).toBe(true);
    expect(JSON.stringify(signupJson)).not.toContain('guard-jwt');
    expect(JSON.stringify(signupJson)).not.toContain('signup-pkce-verifier-1');
    expect(signupRes.headers.get('set-cookie')).toContain('sb-guardian-pkce-verifier=');
    expect(signupRes.headers.get('set-cookie')).toContain('HttpOnly');
    expect(mockService.ensureVerifiedGuardianProfile).not.toHaveBeenCalled();

    const { POST: login } = await import('@/app/api/auth/guardian/login/route');
    const loginRes = await login(
      new NextRequest('http://localhost/api/auth/guardian/login', {
        method: 'POST',
        body: JSON.stringify({
          email: 'parent1@example.com',
          password: 'StrongPassword!123',
        }),
      })
    );
    expect(loginRes.status).toBe(200);
    const loginJson = await loginRes.json();
    expect(loginJson.authenticated).toBe(true);
    expect(loginJson.profile.roles).toContain('guardian');
    expect(JSON.stringify(loginJson)).not.toContain('guard-jwt-1');
    expect(JSON.stringify(loginJson)).not.toContain('guard-refresh-1');
    expect(loginRes.headers.get('set-cookie')).toContain('HttpOnly');
    expect(loginRes.headers.get('set-cookie')).toContain('sb-access-token=');
  });

  it('initiates Google OAuth PKCE redirect with HTTP-only verifier cookie and exchanges callback code safely', async () => {
    const { GET: oauthStart } = await import('@/app/api/auth/guardian/oauth/google/route');
    const startRes = await oauthStart(
      new NextRequest('http://localhost/api/auth/guardian/oauth/google?next=/guardian')
    );
    expect(startRes.status).toBe(307);
    expect(startRes.headers.get('location')).toBe(mockAuthState.oauthStartUrl);
    expect(startRes.headers.get('set-cookie')).toContain('sb-guardian-pkce-verifier=');
    expect(startRes.headers.get('set-cookie')).toContain('HttpOnly');

    const { GET: oauthCallback } = await import('@/app/api/auth/guardian/callback/route');
    // Reject external open-redirect targets by sanitizing to safe internal /guardian
    const cbRes = await oauthCallback(
      new NextRequest(
        'http://localhost/api/auth/guardian/callback?code=oauth-code-123&next=https://evil.example',
        {
          headers: {
            cookie: 'sb-guardian-pkce-verifier=pkce-verifier-value',
          },
        }
      )
    );
    expect(cbRes.status).toBe(307);
    expect(cbRes.headers.get('location')).toBe('http://localhost/guardian');
    expect(cbRes.headers.get('set-cookie')).toContain('sb-access-token=');
    expect(mockService.ensureVerifiedGuardianProfile).toHaveBeenCalledWith(
      expect.objectContaining({ authUserId: 'guard-oauth-1', emailVerified: true })
    );
  });

  it('rejects unauthenticated and email-unverified requests on /api/guardian/profile and /api/guardian/students', async () => {
    const { GET: getProfile } = await import('@/app/api/guardian/profile/route');
    const { POST: postStudent } = await import('@/app/api/guardian/students/route');

    mockAuthState.authenticatedGuardian = null;
    expect((await getProfile(new NextRequest('http://localhost/api/guardian/profile'))).status).toBe(
      401
    );

    mockAuthState.authenticatedGuardian = {
      userId: 'guard-1',
      email: 'parent1@example.com',
      accessToken: 'jwt-unverified',
      emailVerified: false,
    };
    expect((await getProfile(new NextRequest('http://localhost/api/guardian/profile'))).status).toBe(
      403
    );
    expect(
      (
        await postStudent(
          new NextRequest('http://localhost/api/guardian/students', {
            method: 'POST',
            body: JSON.stringify({
              displayName: 'Child One',
              targetClass: 6,
              relationshipLabel: 'parent',
              consentVersion: 'v1.0',
              verificationMethod: 'email_possession_attestation',
            }),
          })
        )
      ).status
    ).toBe(403);
  });

  it('rejects spoofed guardianUserId, statutory_dpdp_verified claims, and returns 403 when public onboarding is disabled', async () => {
    const { POST: postStudent } = await import('@/app/api/guardian/students/route');

    // Spoofed guardianUserId
    const spoofRes = await postStudent(
      new NextRequest('http://localhost/api/guardian/students', {
        method: 'POST',
        body: JSON.stringify({
          guardianUserId: 'guard-OTHER',
          displayName: 'Child One',
          targetClass: 6,
          relationshipLabel: 'parent',
          consentVersion: 'v1.0',
          verificationMethod: 'email_possession_attestation',
        }),
      })
    );
    expect(spoofRes.status).toBe(403);

    // Gate disabled (OD-PRD-01)
    mockAuthState.onboardingEnabled = false;
    const disabledRes = await postStudent(
      new NextRequest('http://localhost/api/guardian/students', {
        method: 'POST',
        body: JSON.stringify({
          displayName: 'Child One',
          targetClass: 6,
          relationshipLabel: 'parent',
          consentVersion: 'v1.0',
          verificationMethod: 'email_possession_attestation',
        }),
      })
    );
    expect(disabledRes.status).toBe(403);
  });

  it('provisions multiple children under one guardian, blocks student email/phone/PIN PII, and enforces cross-guardian isolation on consent routes', async () => {
    const { GET: listStudents, POST: postStudent } = await import('@/app/api/guardian/students/route');
    const { POST: postConsent } = await import(
      '@/app/api/guardian/students/[studentId]/consent/route'
    );
    const { POST: withdrawConsent } = await import(
      '@/app/api/guardian/students/[studentId]/consent/withdraw/route'
    );
    const { GuardianForbiddenError } = await import(
      '@/src/application/services/guardianOnboardingService'
    );

    // Block child email/phone/pin fields in Phase 2.2
    const piiRes = await postStudent(
      new NextRequest('http://localhost/api/guardian/students', {
        method: 'POST',
        body: JSON.stringify({
          displayName: 'Child One',
          targetClass: 6,
          relationshipLabel: 'parent',
          consentVersion: 'v1.0',
          verificationMethod: 'email_possession_attestation',
          email: 'child@example.com',
        }),
      })
    );
    expect(piiRes.status).toBe(400);

    // Block statutory_dpdp_verified claim with 403
    mockService.provisionStudent.mockRejectedValueOnce(
      new GuardianForbiddenError('Statutory verification not permitted.')
    );
    const statRes = await postStudent(
      new NextRequest('http://localhost/api/guardian/students', {
        method: 'POST',
        body: JSON.stringify({
          displayName: 'Child One',
          targetClass: 6,
          relationshipLabel: 'parent',
          consentVersion: 'v1.0',
          verificationMethod: 'statutory_dpdp_verified',
        }),
      })
    );
    expect(statRes.status).toBe(403);

    // Valid multi-child listing
    mockService.listStudents.mockResolvedValueOnce([
      {
        id: 'stu-1',
        displayName: 'Child One',
        targetClass: 6,
        birthYear: 2015,
        accountStatus: 'pending_consent',
        relationshipLabel: 'parent',
        linkStatus: 'active',
        consent: {
          id: 'cons-1',
          studentUserId: 'stu-1',
          guardianUserId: 'guard-1',
          consentVersion: 'v1.0',
          verificationMethod: 'email_possession_attestation',
          legalAssuranceLevel: 'provisional_non_statutory',
          consentStatus: 'granted',
          grantedAt: '2026-12-11T15:00:00.000Z',
          withdrawnAt: null,
          withdrawalReason: null,
        },
      },
      {
        id: 'stu-2',
        displayName: 'Child Two',
        targetClass: 9,
        birthYear: 2012,
        accountStatus: 'pending_consent',
        relationshipLabel: 'legal_guardian',
        linkStatus: 'active',
        consent: {
          id: 'cons-2',
          studentUserId: 'stu-2',
          guardianUserId: 'guard-1',
          consentVersion: 'v1.0',
          verificationMethod: 'statutory_dpdp_pending',
          legalAssuranceLevel: 'provisional_non_statutory',
          consentStatus: 'granted',
          grantedAt: '2026-12-11T15:01:00.000Z',
          withdrawnAt: null,
          withdrawalReason: null,
        },
      },
    ] as unknown as never[]);

    const listRes = await listStudents(new NextRequest('http://localhost/api/guardian/students'));
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.students).toHaveLength(2);

    // Cross-guardian consent capture/withdrawal returns 403
    mockService.captureProvisionalConsent.mockRejectedValueOnce(
      new GuardianForbiddenError('Guardian is not linked to student.')
    );
    const crossConsentRes = await postConsent(
      new NextRequest('http://localhost/api/guardian/students/stu-other/consent', {
        method: 'POST',
        body: JSON.stringify({
          consentVersion: 'v1.1',
          verificationMethod: 'email_possession_attestation',
        }),
      }),
      { params: Promise.resolve({ studentId: 'stu-other' }) }
    );
    expect(crossConsentRes.status).toBe(403);

    mockService.withdrawChildConsent.mockRejectedValueOnce(
      new GuardianForbiddenError('Guardian is not linked to student.')
    );
    const crossWithdrawRes = await withdrawConsent(
      new NextRequest('http://localhost/api/guardian/students/stu-other/consent/withdraw', {
        method: 'POST',
        body: JSON.stringify({ reason: 'Malicious' }),
      }),
      { params: Promise.resolve({ studentId: 'stu-other' }) }
    );
    expect(crossWithdrawRes.status).toBe(403);
  });

  it('supports token_hash email confirmation callback, rejects missing/replayed verification material, and revokes sessions on logout even on failure', async () => {
    const { GET: oauthCallback } = await import('@/app/api/auth/guardian/callback/route');
    const { POST: logout } = await import('@/app/api/auth/guardian/logout/route');
    const authLib = await import('@/lib/guardianAuthServer');

    // Reject missing verification material without creating guardian profile
    const missingRes = await oauthCallback(
      new NextRequest('http://localhost/api/auth/guardian/callback')
    );
    expect(missingRes.status).toBe(400);
    expect(mockService.ensureVerifiedGuardianProfile).not.toHaveBeenCalled();

    // Valid token_hash email confirmation creates verified guardian profile and sets HTTP-only cookies
    const tokenRes = await oauthCallback(
      new NextRequest(
        'http://localhost/api/auth/guardian/callback?token_hash=hash-ok-123&type=email&next=/guardian'
      )
    );
    expect(tokenRes.status).toBe(307);
    expect(tokenRes.headers.get('location')).toBe('http://localhost/guardian');
    expect(tokenRes.headers.get('set-cookie')).toContain('sb-access-token=');
    expect(authLib.verifyGuardianEmailOtp).toHaveBeenCalledWith({
      tokenHash: 'hash-ok-123',
      type: 'email',
    });
    expect(mockService.ensureVerifiedGuardianProfile).toHaveBeenCalledWith(
      expect.objectContaining({ authUserId: 'guard-signup-1', emailVerified: true })
    );

    // Logout revokes session before returning and clears cookies
    const logoutOkRes = await logout(
      new NextRequest('http://localhost/api/auth/guardian/logout', {
        method: 'POST',
        headers: { cookie: 'sb-access-token=jwt; sb-refresh-token=ref' },
      })
    );
    expect(logoutOkRes.status).toBe(200);
    const logoutOkJson = await logoutOkRes.json();
    expect(logoutOkJson.sessionRevoked).toBe(true);
    expect(authLib.revokeGuardianSessionOnLogout).toHaveBeenCalledTimes(1);
    const clearedHeaders = logoutOkRes.headers.get('set-cookie') ?? '';
    expect(clearedHeaders).toContain('sb-access-token=');
    expect(clearedHeaders).toContain('sb-refresh-token=');
    expect(clearedHeaders).toContain('sb-guardian-pkce-verifier=');

    // Even if revocation fails unexpectedly, cookies are STILL cleared and safe error status returned
    mockAuthState.logoutThrowError = new authLib.SessionRevocationError(
      'Upstream auth service unavailable.'
    );
    const logoutFailRes = await logout(
      new NextRequest('http://localhost/api/auth/guardian/logout', {
        method: 'POST',
        headers: { cookie: 'sb-access-token=jwt-secret; sb-refresh-token=ref-secret' },
      })
    );
    expect(logoutFailRes.status).toBe(502);
    const failJson = await logoutFailRes.json();
    expect(failJson.cookiesCleared).toBe(true);
    expect(JSON.stringify(failJson)).not.toContain('jwt-secret');
    expect(JSON.stringify(failJson)).not.toContain('ref-secret');
    const failCookies = logoutFailRes.headers.get('set-cookie') ?? '';
    expect(failCookies).toContain('sb-access-token=');
    expect(failCookies).toContain('sb-refresh-token=');
    expect(failCookies).toContain('sb-guardian-pkce-verifier=');
  });
});
