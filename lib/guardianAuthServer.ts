import 'server-only';
import type { NextResponse } from 'next/server';
import type { SupportedStorage } from '@supabase/supabase-js';
import {
  AuthenticationError,
  AuthorizationError,
  authenticateRequest,
  readCookieValue,
} from '@/lib/authServer';
import {
  createPublicServerSupabaseClient,
  createServerPkceAuthClient,
  createUserScopedSupabaseClient,
  extractBearerToken,
  isSupabaseServerConfigured,
} from '@/lib/supabaseServer';
import { isProvisionalOnboardingEnabled } from '@/src/application/services/provisionalOnboardingFlag';

export const GUARDIAN_ACCESS_COOKIE = 'sb-access-token';
export const GUARDIAN_REFRESH_COOKIE = 'sb-refresh-token';
export const GUARDIAN_PKCE_COOKIE = 'sb-guardian-pkce-verifier';
const PKCE_STORAGE_KEY = 'sb-guardian-oauth';

export interface AuthenticatedGuardian {
  readonly userId: string;
  readonly email: string | null;
  readonly accessToken: string;
  readonly emailVerified: boolean;
}

export interface GuardianSignUpResult {
  readonly userId: string;
  readonly emailVerified: boolean;
  readonly displayName: string;
  readonly accessToken: string | null;
  readonly refreshToken: string | null;
  readonly expiresIn: number | null;
  readonly codeVerifier: string | null;
}

export class SessionRevocationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionRevocationError';
  }
}

export type EmailOtpConfirmationType = 'email' | 'signup' | 'email_change';

export interface GuardianLoginResult {
  readonly userId: string;
  readonly emailVerified: boolean;
  readonly displayName: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
}

/**
 * Public student onboarding remains disabled by default until OD-PRD-01 statutory DPDP
 * legal approval is completed. Only an explicit server-side flag enables gated pilot/dev flows.
 */
export function isProvisionalGuardianOnboardingEnabled(): boolean {
  return isProvisionalOnboardingEnabled();
}

export function sanitizeRedirectPath(
  candidate: string | null | undefined,
  fallback = '/guardian'
): string {
  if (!candidate || typeof candidate !== 'string') {
    return fallback;
  }
  const trimmed = candidate.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /[\x00-\x1f\x7f]/.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed;
}

export function setGuardianSessionCookies(
  res: NextResponse,
  session: { accessToken: string; refreshToken?: string | null; expiresIn?: number | null }
): void {
  const isProd = process.env.NODE_ENV === 'production';
  const maxAge = typeof session.expiresIn === 'number' && session.expiresIn > 0 ? session.expiresIn : 3600;

  res.cookies.set(GUARDIAN_ACCESS_COOKIE, session.accessToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge,
  });

  if (session.refreshToken) {
    res.cookies.set(GUARDIAN_REFRESH_COOKIE, session.refreshToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProd,
      path: '/',
      maxAge: 60 * 60 * 24 * 7,
    });
  }
}

export function clearGuardianSessionCookies(res: NextResponse): void {
  const isProd = process.env.NODE_ENV === 'production';
  for (const name of [GUARDIAN_ACCESS_COOKIE, GUARDIAN_REFRESH_COOKIE, GUARDIAN_PKCE_COOKIE]) {
    res.cookies.set(name, '', {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProd,
      path: '/',
      maxAge: 0,
    });
  }
}

export function resolveCanonicalAppOrigin(req: Request): string {
  const configured =
    process.env.APP_ORIGIN?.trim() || process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin;
      }
    } catch {
      // Ignore invalid configured URL and fallback to request origin.
    }
  }
  return new URL(req.url).origin;
}

export function setGuardianPkceVerifierCookie(res: NextResponse, codeVerifier: string): void {
  const isProd = process.env.NODE_ENV === 'production';
  res.cookies.set(GUARDIAN_PKCE_COOKIE, codeVerifier, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge: 300,
  });
}

export function readGuardianPkceVerifierCookie(req: Request): string | null {
  return readCookieValue(req, GUARDIAN_PKCE_COOKIE);
}

/**
 * Authenticates a Supabase Auth guardian request and enforces verified email possession
 * before granting access to guardian onboarding endpoints.
 */
export async function authenticateGuardianRequest(
  req: Request
): Promise<AuthenticatedGuardian> {
  const actor = await authenticateRequest(req);
  const emailVerified = Boolean(actor.emailConfirmedAt);

  if (!emailVerified) {
    throw new AuthorizationError(
      'Guardian email verification is required before accessing onboarding endpoints.'
    );
  }

  return {
    userId: actor.userId,
    email: actor.email,
    accessToken: actor.accessToken,
    emailVerified,
  };
}

function createMemoryStorage(initial: Record<string, string> = {}): {
  storage: SupportedStorage;
  backing: Map<string, string>;
} {
  const backing = new Map<string, string>(Object.entries(initial));
  return {
    backing,
    storage: {
      getItem: (key) => backing.get(key) ?? null,
      setItem: (key, value) => {
        backing.set(key, value);
      },
      removeItem: (key) => {
        backing.delete(key);
      },
    },
  };
}

function resolveDisplayNameFromUser(user: {
  user_metadata?: Record<string, unknown>;
  email?: string | null;
}): string {
  const metaName =
    user.user_metadata?.full_name ??
    user.user_metadata?.display_name ??
    user.user_metadata?.name;
  if (typeof metaName === 'string' && metaName.trim().length > 0) {
    return metaName.trim().slice(0, 100);
  }
  return 'Guardian';
}

export async function signUpGuardianWithEmailPassword(input: {
  email: string;
  password: string;
  displayName: string;
  emailRedirectTo?: string;
}): Promise<GuardianSignUpResult> {
  const { storage, backing } = createMemoryStorage();
  const client = createServerPkceAuthClient(storage, PKCE_STORAGE_KEY);
  if (!client) {
    throw new AuthenticationError('Supabase Auth is not configured.');
  }

  const { data, error } = await client.auth.signUp({
    email: input.email.trim(),
    password: input.password,
    options: {
      emailRedirectTo: input.emailRedirectTo,
      data: {
        display_name: input.displayName.trim(),
        intended_role: 'guardian',
      },
    },
  });

  if (error || !data.user) {
    throw new AuthenticationError(error?.message || 'Unable to register guardian account.');
  }

  const codeVerifier = backing.get(`${PKCE_STORAGE_KEY}-code-verifier`) ?? null;

  return {
    userId: data.user.id,
    emailVerified: Boolean(data.user.email_confirmed_at),
    displayName: input.displayName.trim() || resolveDisplayNameFromUser(data.user),
    accessToken: data.session?.access_token ?? null,
    refreshToken: data.session?.refresh_token ?? null,
    expiresIn: data.session?.expires_in ?? null,
    codeVerifier,
  };
}

export async function signInGuardianWithEmailPassword(input: {
  email: string;
  password: string;
}): Promise<GuardianLoginResult> {
  const client = createPublicServerSupabaseClient();
  if (!client) {
    throw new AuthenticationError('Supabase Auth is not configured.');
  }

  const { data, error } = await client.auth.signInWithPassword({
    email: input.email.trim(),
    password: input.password,
  });

  if (error || !data.user || !data.session) {
    throw new AuthenticationError('Invalid guardian email or password.');
  }

  return {
    userId: data.user.id,
    emailVerified: Boolean(data.user.email_confirmed_at),
    displayName: resolveDisplayNameFromUser(data.user),
    accessToken: data.session.access_token,
    refreshToken: data.session.refresh_token,
    expiresIn: data.session.expires_in ?? 3600,
  };
}

export async function initiateGuardianGoogleOAuth(input: {
  redirectTo: string;
}): Promise<{ url: string; codeVerifier: string }> {
  const { storage, backing } = createMemoryStorage();
  const client = createServerPkceAuthClient(storage, PKCE_STORAGE_KEY);
  if (!client) {
    throw new AuthenticationError('Supabase Auth is not configured.');
  }

  const { data, error } = await client.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: input.redirectTo,
      skipBrowserRedirect: true,
    },
  });

  const codeVerifier = backing.get(`${PKCE_STORAGE_KEY}-code-verifier`);
  if (error || !data?.url || !codeVerifier) {
    throw new AuthenticationError(error?.message || 'Unable to initiate Google OAuth sign-in.');
  }

  return { url: data.url, codeVerifier };
}

export async function exchangeGuardianOAuthCode(input: {
  code: string;
  codeVerifier: string;
}): Promise<GuardianLoginResult> {
  const { storage } = createMemoryStorage({
    [`${PKCE_STORAGE_KEY}-code-verifier`]: input.codeVerifier,
  });
  const client = createServerPkceAuthClient(storage, PKCE_STORAGE_KEY);
  if (!client) {
    throw new AuthenticationError('Supabase Auth is not configured.');
  }

  const { data, error } = await client.auth.exchangeCodeForSession(input.code);
  if (error || !data.user || !data.session) {
    throw new AuthenticationError(error?.message || 'Google OAuth code exchange failed.');
  }

  return {
    userId: data.user.id,
    emailVerified: Boolean(data.user.email_confirmed_at),
    displayName: resolveDisplayNameFromUser(data.user),
    accessToken: data.session.access_token,
    refreshToken: data.session.refresh_token,
    expiresIn: data.session.expires_in ?? 3600,
  };
}

export async function verifyGuardianEmailOtp(input: {
  tokenHash: string;
  type: EmailOtpConfirmationType;
}): Promise<GuardianLoginResult> {
  const tokenHash = input.tokenHash.trim();
  if (!tokenHash) {
    throw new AuthenticationError('Missing email confirmation token hash.');
  }

  const client = createPublicServerSupabaseClient();
  if (!client) {
    throw new AuthenticationError('Supabase Auth is not configured.');
  }

  const { data, error } = await client.auth.verifyOtp({
    token_hash: tokenHash,
    type: input.type,
  });

  if (error || !data.user || !data.session) {
    throw new AuthenticationError(
      error?.message || 'Invalid, expired, or already-used confirmation link.'
    );
  }

  return {
    userId: data.user.id,
    emailVerified: Boolean(data.user.email_confirmed_at),
    displayName: resolveDisplayNameFromUser(data.user),
    accessToken: data.session.access_token,
    refreshToken: data.session.refresh_token,
    expiresIn: data.session.expires_in ?? 3600,
  };
}

function isAlreadyExpiredOrRevokedAuthError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { status?: unknown; code?: unknown; message?: unknown };
  const status = typeof record.status === 'number' ? record.status : null;
  if (status === 400 || status === 401 || status === 403 || status === 404) {
    return true;
  }
  const msg = `${String(record.code ?? '')} ${String(record.message ?? '')}`.toLowerCase();
  return (
    msg.includes('invalid_grant') ||
    msg.includes('expired') ||
    msg.includes('revoked') ||
    msg.includes('already used') ||
    msg.includes('session not found') ||
    msg.includes('session_not_found')
  );
}

/**
 * Revokes the caller's Supabase Auth refresh-token session before completing logout.
 * Expired or already-revoked sessions are handled safely; if the access JWT has expired
 * while a valid refresh token remains, refreshes once solely to revoke that session family.
 */
export async function revokeGuardianSessionOnLogout(req: Request): Promise<{
  readonly sessionRevoked: boolean;
  readonly alreadyExpiredOrRevoked: boolean;
}> {
  const accessToken =
    extractBearerToken(req.headers.get('authorization')) ??
    readCookieValue(req, GUARDIAN_ACCESS_COOKIE);
  const refreshToken = readCookieValue(req, GUARDIAN_REFRESH_COOKIE);

  if (!accessToken && !refreshToken) {
    return { sessionRevoked: false, alreadyExpiredOrRevoked: false };
  }

  if (!isSupabaseServerConfigured()) {
    throw new SessionRevocationError('Supabase Auth is not configured for session revocation.');
  }

  let jwtAlreadyInvalid = false;

  if (accessToken) {
    try {
      const userClient = createUserScopedSupabaseClient(accessToken);
      const { error } = await userClient.auth.admin.signOut(accessToken, 'local');
      if (!error) {
        return { sessionRevoked: true, alreadyExpiredOrRevoked: false };
      }
      if (!isAlreadyExpiredOrRevokedAuthError(error)) {
        throw new SessionRevocationError('Unable to revoke guardian session with Supabase Auth.');
      }
      jwtAlreadyInvalid = true;
    } catch (err) {
      if (err instanceof SessionRevocationError) throw err;
      if (!isAlreadyExpiredOrRevokedAuthError(err)) {
        throw new SessionRevocationError('Unable to revoke guardian session with Supabase Auth.');
      }
      jwtAlreadyInvalid = true;
    }
  }

  if (refreshToken) {
    try {
      const publicClient = createPublicServerSupabaseClient();
      if (!publicClient) {
        throw new SessionRevocationError('Supabase Auth is not configured.');
      }
      const { data: refreshed, error: refreshErr } = await publicClient.auth.refreshSession({
        refresh_token: refreshToken,
      });

      if (refreshErr || !refreshed.session?.access_token) {
        if (refreshErr && !isAlreadyExpiredOrRevokedAuthError(refreshErr)) {
          throw new SessionRevocationError('Unable to revoke guardian refresh session.');
        }
        return { sessionRevoked: false, alreadyExpiredOrRevoked: true };
      }

      const freshJwt = refreshed.session.access_token;
      const freshClient = createUserScopedSupabaseClient(freshJwt);
      const { error: signOutErr } = await freshClient.auth.admin.signOut(freshJwt, 'local');
      if (!signOutErr) {
        return { sessionRevoked: true, alreadyExpiredOrRevoked: false };
      }
      if (isAlreadyExpiredOrRevokedAuthError(signOutErr)) {
        return { sessionRevoked: false, alreadyExpiredOrRevoked: true };
      }
      throw new SessionRevocationError('Unable to revoke refreshed guardian session.');
    } catch (err) {
      if (err instanceof SessionRevocationError) throw err;
      throw new SessionRevocationError('Unable to revoke guardian refresh session.');
    }
  }

  return {
    sessionRevoked: false,
    alreadyExpiredOrRevoked: jwtAlreadyInvalid,
  };
}
