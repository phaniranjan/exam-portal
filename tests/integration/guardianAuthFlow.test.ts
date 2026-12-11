import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

const mockRepoState = {
  profiles: new Map<
    string,
    {
      id: string;
      accountType: 'guardian';
      authProvider: 'supabase_auth';
      externalSubjectId: string;
      displayName: string;
      accountStatus: 'active';
      roles: string[];
      createdAt: string;
      updatedAt: string;
    }
  >(),
};

vi.mock('@/src/infrastructure/supabase/guardianOnboardingRepository', () => ({
  createGuardianOnboardingServiceForActor: (actorId: string) => ({
    ensureVerifiedGuardianProfile: vi.fn(async (input: { authUserId: string; displayName?: string }) => {
      const id = input.authUserId || actorId;
      const now = '2026-12-11T16:00:00.000Z';
      const existing = mockRepoState.profiles.get(id);
      if (existing) {
        return {
          ...existing,
          emailVerified: true as const,
          created: false,
        };
      }
      const created = {
        id,
        accountType: 'guardian' as const,
        authProvider: 'supabase_auth' as const,
        externalSubjectId: id,
        displayName: input.displayName ?? 'Guardian',
        accountStatus: 'active' as const,
        roles: ['guardian' as const],
        createdAt: now,
        updatedAt: now,
      };
      mockRepoState.profiles.set(id, created);
      return {
        ...created,
        emailVerified: true as const,
        created: true,
      };
    }),
  }),
}));

interface GoTrueUser {
  id: string;
  email: string;
  password: string;
  email_confirmed_at: string | null;
  user_metadata: Record<string, unknown>;
}

interface GoTrueSession {
  accessToken: string;
  refreshToken: string;
  userId: string;
  revoked: boolean;
  expired: boolean;
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk as Buffer));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
    });
    req.on('error', reject);
  });
}

function formatUser(user: GoTrueUser) {
  return {
    id: user.id,
    aud: 'authenticated',
    role: 'authenticated',
    email: user.email,
    email_confirmed_at: user.email_confirmed_at,
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: user.user_metadata,
    created_at: '2026-12-11T16:00:00.000Z',
    updated_at: '2026-12-11T16:00:00.000Z',
  };
}

describe('Real @supabase/supabase-js signup confirmation, PKCE/token_hash callback, and logout revocation integration', () => {
  const usersByEmail = new Map<string, GoTrueUser>();
  const usersById = new Map<string, GoTrueUser>();
  const pkceCodes = new Map<
    string,
    { userId: string; codeChallenge: string; used: boolean }
  >();
  const tokenHashes = new Map<
    string,
    { userId: string; type: string; used: boolean }
  >();
  const sessions = new Map<string, GoTrueSession>();
  const sessionsByRefresh = new Map<string, GoTrueSession>();
  let forceLogout500 = false;

  let server: http.Server;
  let baseUrl = '';
  const originalEnv = { ...process.env };

  beforeAll(async () => {
    server = http.createServer(async (req, res) => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const path = reqUrl.pathname;
      const body = await readJsonBody(req);

      const sendJson = (status: number, payload: unknown) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(payload));
      };

      if (req.method === 'POST' && path === '/auth/v1/signup') {
        const email = String(body.email ?? '').toLowerCase();
        const password = String(body.password ?? '');
        const codeChallenge =
          typeof body.code_challenge === 'string' ? body.code_challenge : null;
        const userId = randomUUID();
        const user: GoTrueUser = {
          id: userId,
          email,
          password,
          email_confirmed_at: null,
          user_metadata: (body.data as Record<string, unknown>) ?? {},
        };
        usersByEmail.set(email, user);
        usersById.set(userId, user);

        if (codeChallenge) {
          pkceCodes.set(`pkce-${userId}`, {
            userId,
            codeChallenge,
            used: false,
          });
        }
        tokenHashes.set(`thash-${userId}`, {
          userId,
          type: 'email',
          used: false,
        });

        // Confirmation required -> session null, email_confirmed_at null
        return sendJson(200, { user: formatUser(user), session: null });
      }

      if (req.method === 'POST' && path === '/auth/v1/verify') {
        const tokenHash = String(body.token_hash ?? '');
        const type = String(body.type ?? '');
        const entry = tokenHashes.get(tokenHash);
        if (!entry || entry.used || entry.type !== type) {
          return sendJson(403, { error: 'otp_expired', msg: 'Confirmation link invalid or already used.' });
        }
        entry.used = true;
        const user = usersById.get(entry.userId)!;
        user.email_confirmed_at = '2026-12-11T16:01:00.000Z';

        const accessToken = `jwt-${randomUUID()}`;
        const refreshToken = `ref-${randomUUID()}`;
        const sess: GoTrueSession = {
          accessToken,
          refreshToken,
          userId: user.id,
          revoked: false,
          expired: false,
        };
        sessions.set(accessToken, sess);
        sessionsByRefresh.set(refreshToken, sess);
        return sendJson(200, {
          access_token: accessToken,
          refresh_token: refreshToken,
          token_type: 'bearer',
          expires_in: 3600,
          user: formatUser(user),
        });
      }

      if (
        req.method === 'POST' &&
        path === '/auth/v1/token' &&
        reqUrl.searchParams.get('grant_type') === 'pkce'
      ) {
        const code = String(body.auth_code ?? '');
        const verifier = String(body.code_verifier ?? '');
        const entry = pkceCodes.get(code);
        if (!entry || entry.used) {
          return sendJson(400, { error: 'invalid_grant', error_description: 'PKCE code invalid or replayed.' });
        }
        const computedChallenge = createHash('sha256')
          .update(verifier)
          .digest('base64url');
        if (computedChallenge !== entry.codeChallenge) {
          return sendJson(400, { error: 'invalid_grant', error_description: 'PKCE verifier mismatch.' });
        }
        entry.used = true;
        const user = usersById.get(entry.userId)!;
        user.email_confirmed_at = '2026-12-11T16:01:00.000Z';

        const accessToken = `jwt-${randomUUID()}`;
        const refreshToken = `ref-${randomUUID()}`;
        const sess: GoTrueSession = {
          accessToken,
          refreshToken,
          userId: user.id,
          revoked: false,
          expired: false,
        };
        sessions.set(accessToken, sess);
        sessionsByRefresh.set(refreshToken, sess);
        return sendJson(200, {
          access_token: accessToken,
          refresh_token: refreshToken,
          token_type: 'bearer',
          expires_in: 3600,
          user: formatUser(user),
        });
      }

      if (
        req.method === 'POST' &&
        path === '/auth/v1/token' &&
        reqUrl.searchParams.get('grant_type') === 'refresh_token'
      ) {
        const refreshToken = String(body.refresh_token ?? '');
        const sess = sessionsByRefresh.get(refreshToken);
        if (!sess || sess.revoked) {
          return sendJson(400, {
            error: 'invalid_grant',
            error_description: 'Invalid Refresh Token: Already Used or Revoked',
          });
        }
        const newAccess = `jwt-${randomUUID()}`;
        const newRefresh = `ref-${randomUUID()}`;
        const rotated: GoTrueSession = {
          accessToken: newAccess,
          refreshToken: newRefresh,
          userId: sess.userId,
          revoked: false,
          expired: false,
        };
        sessions.delete(sess.accessToken);
        sessionsByRefresh.delete(sess.refreshToken);
        sessions.set(newAccess, rotated);
        sessionsByRefresh.set(newRefresh, rotated);
        const user = usersById.get(sess.userId)!;
        return sendJson(200, {
          access_token: newAccess,
          refresh_token: newRefresh,
          token_type: 'bearer',
          expires_in: 3600,
          user: formatUser(user),
        });
      }

      if (req.method === 'POST' && path === '/auth/v1/logout') {
        if (forceLogout500) {
          return sendJson(500, { error: 'server_error', msg: 'Auth outage' });
        }
        const auth = String(req.headers.authorization ?? '');
        const jwt = auth.startsWith('Bearer ') ? auth.slice(7) : '';
        const sess = sessions.get(jwt);
        if (!sess || sess.revoked || sess.expired) {
          return sendJson(401, { msg: 'Session not found or expired' });
        }
        sess.revoked = true;
        res.statusCode = 204;
        return res.end();
      }

      return sendJson(404, { error: `Unhandled path ${req.method} ${path}` });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind local mock GoTrue server.');
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    usersByEmail.clear();
    usersById.clear();
    pkceCodes.clear();
    tokenHashes.clear();
    sessions.clear();
    sessionsByRefresh.clear();
    mockRepoState.profiles.clear();
    forceLogout500 = false;

    process.env = {
      ...originalEnv,
      SUPABASE_URL: baseUrl,
      SUPABASE_ANON_KEY: 'test-anon-key',
      NEXT_PUBLIC_SUPABASE_URL: baseUrl,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
    };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('completes real PKCE signup -> confirmation -> guardian profile creation -> replay rejection -> real session revocation on logout', async () => {
    const { POST: signup } = await import('@/app/api/auth/guardian/signup/route');
    const { GET: callback } = await import('@/app/api/auth/guardian/callback/route');
    const { POST: logout } = await import('@/app/api/auth/guardian/logout/route');

    // 1. Email/password signup generates real PKCE challenge and stores verifier cookie; no profile created yet
    const signupRes = await signup(
      new NextRequest('http://localhost/api/auth/guardian/signup', {
        method: 'POST',
        body: JSON.stringify({
          email: 'parent.pkce@example.com',
          password: 'StrongPassword!123',
          displayName: 'PKCE Parent',
        }),
      })
    );
    expect(signupRes.status).toBe(201);
    const signupData = await signupRes.json();
    expect(signupData.requiresEmailVerification).toBe(true);
    expect(mockRepoState.profiles.size).toBe(0);

    const pkceSetCookie = signupRes.headers.get('set-cookie') ?? '';
    const pkceMatch = /sb-guardian-pkce-verifier=([^;]+)/.exec(pkceSetCookie);
    expect(pkceMatch).not.toBeNull();
    const verifierCookie = `sb-guardian-pkce-verifier=${pkceMatch![1]}`;

    // 2. Callback without verification material fails cleanly without creating a profile
    const emptyCb = await callback(new NextRequest('http://localhost/api/auth/guardian/callback'));
    expect(emptyCb.status).toBe(400);
    expect(mockRepoState.profiles.size).toBe(0);

    // 3. Real PKCE confirmation callback exchanges code + SHA-256 verifier, creates guardian profile, and sets HTTP-only tokens
    const pkceCode = `pkce-${signupData.userId}`;
    const confirmRes = await callback(
      new NextRequest(`http://localhost/api/auth/guardian/callback?code=${pkceCode}&next=/guardian`, {
        headers: { cookie: verifierCookie },
      })
    );
    expect(confirmRes.status).toBe(307);
    expect(confirmRes.headers.get('location')).toBe('http://localhost/guardian');
    expect(mockRepoState.profiles.has(signupData.userId)).toBe(true);

    const authCookies = confirmRes.headers.get('set-cookie') ?? '';
    const accessMatch = /sb-access-token=([^;]+)/.exec(authCookies);
    const refreshMatch = /sb-refresh-token=([^;]+)/.exec(authCookies);
    expect(accessMatch).not.toBeNull();
    expect(refreshMatch).not.toBeNull();

    // 4. Replay of the same PKCE confirmation code fails cleanly
    const replayRes = await callback(
      new NextRequest(`http://localhost/api/auth/guardian/callback?code=${pkceCode}`, {
        headers: { cookie: verifierCookie },
      })
    );
    expect(replayRes.status).toBe(401);

    // 5. Logout revokes the server-side refresh session (not just clearing cookies)
    const accessToken = decodeURIComponent(accessMatch![1]);
    const refreshToken = decodeURIComponent(refreshMatch![1]);
    expect(sessionsByRefresh.get(refreshToken)?.revoked).toBe(false);

    const logoutRes = await logout(
      new NextRequest('http://localhost/api/auth/guardian/logout', {
        method: 'POST',
        headers: {
          cookie: `sb-access-token=${accessMatch![1]}; sb-refresh-token=${refreshMatch![1]}`,
        },
      })
    );
    expect(logoutRes.status).toBe(200);
    const logoutJson = await logoutRes.json();
    expect(logoutJson.sessionRevoked).toBe(true);
    expect(sessions.get(accessToken)?.revoked).toBe(true);
    expect(sessionsByRefresh.get(refreshToken)?.revoked).toBe(true);

    // 6. Calling logout again with already-revoked tokens succeeds safely without crashing
    const secondLogoutRes = await logout(
      new NextRequest('http://localhost/api/auth/guardian/logout', {
        method: 'POST',
        headers: {
          cookie: `sb-access-token=${accessMatch![1]}; sb-refresh-token=${refreshMatch![1]}`,
        },
      })
    );
    expect(secondLogoutRes.status).toBe(200);
  });

  it('supports token_hash email confirmation without browser cookies, blocks token_hash replay, and revokes via refresh token when JWT expired', async () => {
    const { POST: signup } = await import('@/app/api/auth/guardian/signup/route');
    const { GET: callback } = await import('@/app/api/auth/guardian/callback/route');
    const { POST: logout } = await import('@/app/api/auth/guardian/logout/route');

    const signupRes = await signup(
      new NextRequest('http://localhost/api/auth/guardian/signup', {
        method: 'POST',
        body: JSON.stringify({
          email: 'parent.tokenhash@example.com',
          password: 'StrongPassword!123',
          displayName: 'TokenHash Parent',
        }),
      })
    );
    expect(signupRes.status).toBe(201);
    const signupData = await signupRes.json();
    expect(mockRepoState.profiles.size).toBe(0);

    // Confirm via token_hash & type=email (cross-device friendly, no PKCE cookie required)
    const tokenHash = `thash-${signupData.userId}`;
    const confirmRes = await callback(
      new NextRequest(
        `http://localhost/api/auth/guardian/callback?token_hash=${tokenHash}&type=email`
      )
    );
    expect(confirmRes.status).toBe(307);
    expect(mockRepoState.profiles.has(signupData.userId)).toBe(true);

    // Replay fails cleanly with 401
    const replayRes = await callback(
      new NextRequest(
        `http://localhost/api/auth/guardian/callback?token_hash=${tokenHash}&type=email`
      )
    );
    expect(replayRes.status).toBe(401);

    // Mark access JWT as expired; logout refreshes and revokes the session family!
    const authCookies = confirmRes.headers.get('set-cookie') ?? '';
    const accessMatch = /sb-access-token=([^;]+)/.exec(authCookies)!;
    const refreshMatch = /sb-refresh-token=([^;]+)/.exec(authCookies)!;
    const oldAccess = decodeURIComponent(accessMatch[1]);
    const oldRefresh = decodeURIComponent(refreshMatch[1]);
    sessions.get(oldAccess)!.expired = true;

    const logoutRes = await logout(
      new NextRequest('http://localhost/api/auth/guardian/logout', {
        method: 'POST',
        headers: {
          cookie: `sb-access-token=${accessMatch[1]}; sb-refresh-token=${refreshMatch[1]}`,
        },
      })
    );
    expect(logoutRes.status).toBe(200);
    expect((await logoutRes.json()).sessionRevoked).toBe(true);
    expect(sessionsByRefresh.get(oldRefresh)).toBeUndefined();
    for (const s of sessions.values()) {
      if (s.userId === signupData.userId) {
        expect(s.revoked).toBe(true);
      }
    }

    // Unexpected 500 during revocation still clears cookies and reports 502 without leaking tokens
    forceLogout500 = true;
    const freshJwt = 'jwt-unexpected-outage';
    sessions.set(freshJwt, {
      accessToken: freshJwt,
      refreshToken: 'ref-unexpected-outage',
      userId: signupData.userId,
      revoked: false,
      expired: false,
    });
    const outageLogout = await logout(
      new NextRequest('http://localhost/api/auth/guardian/logout', {
        method: 'POST',
        headers: { cookie: `sb-access-token=${freshJwt}; sb-refresh-token=ref-unexpected-outage` },
      })
    );
    expect(outageLogout.status).toBe(502);
    const outageJson = await outageLogout.json();
    expect(outageJson.cookiesCleared).toBe(true);
    expect(JSON.stringify(outageJson)).not.toContain(freshJwt);
    const cleared = outageLogout.headers.get('set-cookie') ?? '';
    expect(cleared).toContain('sb-access-token=');
    expect(cleared).toContain('sb-refresh-token=');
    expect(cleared).toContain('sb-guardian-pkce-verifier=');
  });
});
