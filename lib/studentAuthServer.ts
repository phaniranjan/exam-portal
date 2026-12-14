import 'server-only';
import { isIP } from 'node:net';
import { NextResponse } from 'next/server';
import {
  AuthenticationError,
  AuthorizationError,
  readCookieValue,
} from '@/lib/authServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';
import {
  InvalidStudentAuthInputError,
  RateLimitExceededError,
  StudentAuthForbiddenError,
  StudentCredentialConflictError,
  StudentInvalidCredentialsError,
  StudentLockoutError,
  StudentPinResetRequiredError,
  StudentSessionInvalidError,
} from '@/src/application/services/studentAuthService';
import {
  CredentialPolicyError,
  InvalidIdentityInputError,
  type SessionKind,
} from '@/src/domain/identity';
import { createStudentAuthService } from '@/src/infrastructure/supabase/studentAuthRepository';

export { createStudentAuthService };

export const STUDENT_SESSION_COOKIE = 'ep-student-session';
const MIN_STUDENT_SECRET_LENGTH = 32;

export class StudentAuthConfigurationError extends Error {
  constructor(message = 'Student authentication service is not configured.') {
    super(message);
    this.name = 'StudentAuthConfigurationError';
  }
}

export interface AuthenticatedStudent {
  readonly sessionId: string;
  readonly sessionKind: SessionKind;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly lastSeenAt: string;
  readonly deviceLabel: string | null;
  readonly student: StudentPrincipalDto;
}

export function isStudentSessionSecretConfigured(): boolean {
  const secret = process.env.STUDENT_SESSION_SECRET?.trim() ?? '';
  return secret.length >= MIN_STUDENT_SECRET_LENGTH;
}

export function isStudentAuthServiceConfigured(): boolean {
  return (
    isSupabaseServerConfigured() &&
    isServiceRoleConfigured() &&
    isStudentSessionSecretConfigured()
  );
}

export function readStudentSessionCookie(req: Request): string | null {
  return readCookieValue(req, STUDENT_SESSION_COOKIE);
}

export function setStudentSessionCookie(
  res: NextResponse,
  rawSessionToken: string,
  expiresAtIso: string
): void {
  const isProd = process.env.NODE_ENV === 'production';
  const expiresMs = Date.parse(expiresAtIso);
  const maxAge = Number.isFinite(expiresMs)
    ? Math.max(1, Math.floor((expiresMs - Date.now()) / 1000))
    : 60 * 120;

  res.cookies.set(STUDENT_SESSION_COOKIE, rawSessionToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge,
    ...(Number.isFinite(expiresMs) ? { expires: new Date(expiresMs) } : {}),
  });
}

export function clearStudentSessionCookie(res: NextResponse): void {
  const isProd = process.env.NODE_ENV === 'production';
  res.cookies.set(STUDENT_SESSION_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge: 0,
  });
}

const UNVERIFIED_DIRECT_CLIENT_IP = 'direct-unverified';

type TrustedProxyMode = 'none' | 'cloudflare' | 'vercel' | 'fly' | 'xff_rightmost';

function parseValidatedIp(candidate: string | null | undefined): string | null {
  const trimmed = candidate?.trim();
  if (!trimmed || trimmed.length > 64) return null;
  return isIP(trimmed) !== 0 ? trimmed : null;
}

function resolveTrustedProxyMode(): TrustedProxyMode {
  const raw = process.env.EXAM_PORTAL_TRUSTED_PROXY_MODE?.trim().toLowerCase() ?? 'none';
  if (
    raw === 'none' ||
    raw === 'cloudflare' ||
    raw === 'vercel' ||
    raw === 'fly' ||
    raw === 'xff_rightmost'
  ) {
    return raw;
  }
  return 'none';
}

/**
 * Extracts client IP safely according to explicit `EXAM_PORTAL_TRUSTED_PROXY_MODE`.
 *
 * Fail-closed default (`none`): ignores all client-supplied forwarding headers (`X-Forwarded-For`,
 * `X-Real-Ip`, `CF-Connecting-Ip`, etc.) and returns `'direct-unverified'` so untrusted direct
 * callers cannot spoof rate-limit buckets.
 *
 * Ingress & trusted-hop contract for `xff_rightmost`:
 *   - Only enable when the application sits behind `N` (`EXAM_PORTAL_TRUSTED_PROXY_HOPS`, integer
 *     `1..10`, default `1`) reverse proxies/LBs that each append the TCP peer IP to `X-Forwarded-For`,
 *     AND direct public traffic cannot bypass those `N` ingress proxies to reach Next.js directly.
 *   - Example (`N = 2`): `[untrusted client ->] Edge LB (appends client_ip) -> App Proxy (appends lb_ip) -> Next.js`.
 *     Even if the client prepends crafted entries, `entries[entries.length - 2]` selects `client_ip`.
 *   - Do NOT enable `xff_rightmost` in production until hosting ingress topology and firewall isolation
 *     are explicitly verified; malformed hop counts or invalid IP values fail closed to `'direct-unverified'`.
 */
export function extractClientIp(req: Request): string {
  const mode = resolveTrustedProxyMode();

  if (mode === 'cloudflare') {
    return parseValidatedIp(req.headers.get('cf-connecting-ip')) ?? UNVERIFIED_DIRECT_CLIENT_IP;
  }
  if (mode === 'vercel') {
    return (
      parseValidatedIp(req.headers.get('x-vercel-forwarded-for')) ??
      UNVERIFIED_DIRECT_CLIENT_IP
    );
  }
  if (mode === 'fly') {
    return parseValidatedIp(req.headers.get('fly-client-ip')) ?? UNVERIFIED_DIRECT_CLIENT_IP;
  }
  if (mode === 'xff_rightmost') {
    const rawHopsEnv = process.env.EXAM_PORTAL_TRUSTED_PROXY_HOPS?.trim();
    const hopsValue = rawHopsEnv
      ? /^(?:[1-9]|10)$/.test(rawHopsEnv)
        ? Number(rawHopsEnv)
        : NaN
      : 1;
    if (!Number.isInteger(hopsValue)) {
      return UNVERIFIED_DIRECT_CLIENT_IP;
    }
    const rawHeader = req.headers.get('x-forwarded-for');
    if (!rawHeader) {
      return UNVERIFIED_DIRECT_CLIENT_IP;
    }
    const entries = rawHeader.split(',').map((part) => part.trim());
    if (entries.length < hopsValue) {
      return UNVERIFIED_DIRECT_CLIENT_IP;
    }
    const selected = entries[entries.length - hopsValue];
    return parseValidatedIp(selected) ?? UNVERIFIED_DIRECT_CLIENT_IP;
  }

  return UNVERIFIED_DIRECT_CLIENT_IP;
}

/**
 * Validates the opaque HTTP-only student session cookie against server storage via
 * StudentAuthService. Never accepts Supabase Auth guardian JWTs or browser-supplied student IDs.
 */
export async function authenticateStudentRequest(
  req: Request
): Promise<AuthenticatedStudent> {
  const rawToken = readStudentSessionCookie(req);
  if (!rawToken || !rawToken.trim()) {
    throw new StudentSessionInvalidError('Missing student authentication session.');
  }

  if (!isStudentAuthServiceConfigured()) {
    throw new StudentAuthConfigurationError('Student authentication service is not configured.');
  }

  const service = createStudentAuthService();
  return service.validateStudentSession(rawToken.trim());
}

export function toStudentAuthErrorResponse(err: unknown): NextResponse {
  if (err instanceof StudentAuthConfigurationError) {
    return NextResponse.json({ error: err.message }, { status: 503 });
  }
  if (err instanceof RateLimitExceededError) {
    return NextResponse.json(
      { error: err.message, retryAfterSeconds: err.retryAfterSeconds },
      {
        status: 429,
        headers: { 'Retry-After': String(Math.max(1, err.retryAfterSeconds)) },
      }
    );
  }
  if (err instanceof StudentLockoutError) {
    return NextResponse.json(
      { error: err.message, lockedUntil: err.lockedUntil },
      { status: 423 }
    );
  }
  if (
    err instanceof StudentInvalidCredentialsError ||
    err instanceof StudentSessionInvalidError ||
    err instanceof AuthenticationError
  ) {
    return NextResponse.json({ error: err.message }, { status: 401 });
  }
  if (err instanceof StudentPinResetRequiredError) {
    return NextResponse.json(
      { error: err.message, code: 'PIN_RESET_REQUIRED' },
      { status: 403 }
    );
  }
  if (
    err instanceof AuthorizationError ||
    err instanceof StudentAuthForbiddenError
  ) {
    return NextResponse.json({ error: err.message }, { status: 403 });
  }
  if (err instanceof StudentCredentialConflictError) {
    return NextResponse.json({ error: err.message }, { status: 409 });
  }
  if (
    err instanceof InvalidStudentAuthInputError ||
    err instanceof CredentialPolicyError ||
    err instanceof InvalidIdentityInputError
  ) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }

  console.error(
    '[student-auth-api] Unexpected error:',
    err instanceof Error ? err.message : 'Unknown error'
  );
  return NextResponse.json(
    { error: 'An unexpected error occurred while processing student authentication.' },
    { status: 500 }
  );
}
