import 'server-only';
import {
  createUserScopedSupabaseClient,
  extractBearerToken,
  isSupabaseServerConfigured,
} from '@/lib/supabaseServer';

export class AuthenticationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthenticationError';
  }
}

export class AuthorizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthorizationError';
  }
}

export class CsrfForbiddenError extends AuthorizationError {
  constructor(message = 'Cross-site request blocked by origin policy.') {
    super(message);
    this.name = 'CsrfForbiddenError';
  }
}

export interface AuthenticatedUser {
  userId: string;
  email: string | null;
  accessToken: string;
  emailConfirmedAt?: string | null;
  authProvider?: string | null;
}

function extractCookieToken(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;

  const cookies = cookieHeader.split(';');
  for (const rawPair of cookies) {
    const idx = rawPair.indexOf('=');
    if (idx <= 0) continue;
    const name = rawPair.slice(0, idx).trim();
    const rawVal = rawPair.slice(idx + 1).trim();

    if (name === 'sb-access-token' && rawVal.length > 0) {
      return decodeURIComponent(rawVal);
    }

    if (/^sb-.*-auth-token$/.test(name) && rawVal.length > 0) {
      const decoded = decodeURIComponent(rawVal);
      const jsonStr = decoded.startsWith('base64-')
        ? Buffer.from(decoded.slice('base64-'.length), 'base64').toString('utf8')
        : decoded;
      try {
        const parsed = JSON.parse(jsonStr) as { access_token?: unknown };
        if (typeof parsed?.access_token === 'string' && parsed.access_token.trim()) {
          return parsed.access_token.trim();
        }
      } catch {
        // Ignore malformed non-JSON cookies
      }
    }
  }
  return null;
}

/**
 * Verifies the caller's Supabase JWT using the user-scoped server client.
 * Never accepts unverified body userId claims or silently falls back to anon/service_role.
 */
export async function authenticateRequest(req: Request): Promise<AuthenticatedUser> {
  if (!isSupabaseServerConfigured()) {
    throw new AuthenticationError(
      'Authentication requires a configured Supabase server environment.'
    );
  }

  const accessToken =
    extractBearerToken(req.headers.get('authorization')) ??
    extractCookieToken(req.headers.get('cookie'));

  if (!accessToken) {
    throw new AuthenticationError('Missing authentication token.');
  }

  const userScopedClient = createUserScopedSupabaseClient(accessToken);
  const { data, error } = await userScopedClient.auth.getUser(accessToken);
  if (error || !data.user || !data.user.id) {
    throw new AuthenticationError('Invalid or expired authentication token.');
  }

  return {
    userId: data.user.id,
    email: data.user.email ?? null,
    accessToken,
    emailConfirmedAt:
      typeof data.user.email_confirmed_at === 'string' ? data.user.email_confirmed_at : null,
    authProvider:
      typeof data.user.app_metadata?.provider === 'string'
        ? data.user.app_metadata.provider
        : null,
  };
}

export function readCookieValue(req: Request, cookieName: string): string | null {
  const cookieHeader = req.headers.get('cookie');
  if (!cookieHeader) return null;

  for (const rawPair of cookieHeader.split(';')) {
    const idx = rawPair.indexOf('=');
    if (idx <= 0) continue;
    const name = rawPair.slice(0, idx).trim();
    if (name === cookieName) {
      const value = rawPair.slice(idx + 1).trim();
      if (!value) return null;
      try {
        return decodeURIComponent(value);
      } catch {
        return null;
      }
    }
  }
  return null;
}

const VALID_HOST_PATTERN = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/;

function collectAllowedOrigins(req: Request): Set<string> {
  const allowed = new Set<string>();
  let reqProtocol = 'http:';
  try {
    const reqUrl = new URL(req.url);
    reqProtocol = reqUrl.protocol;
    allowed.add(reqUrl.origin);
  } catch {
    // Ignore unparseable URL fallback
  }

  const forwardedHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const hostHeader = req.headers.get('host')?.trim();
  const forwardedProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();

  for (const candidateHost of [forwardedHost, hostHeader]) {
    if (candidateHost && VALID_HOST_PATTERN.test(candidateHost)) {
      if (forwardedProto === 'http' || forwardedProto === 'https') {
        allowed.add(`${forwardedProto}://${candidateHost}`);
      }
      allowed.add(`${reqProtocol}//${candidateHost}`);
    }
  }

  const configuredAppUrl = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configuredAppUrl) {
    try {
      allowed.add(new URL(configuredAppUrl).origin);
    } catch {
      // Ignore invalid configured URL
    }
  }

  return allowed;
}

/**
 * Protects cookie-authenticated state-changing routes against CSRF via
 * Fetch-Metadata + Origin/Referer same-origin verification.
 */
export function assertSameOriginForCookieMutation(
  req: Request,
  options: { requireOriginHeader?: boolean } = {}
): void {
  const secFetchSite = req.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    throw new CsrfForbiddenError('Cross-site requests are prohibited.');
  }

  const allowedOrigins = collectAllowedOrigins(req);
  const originHeader = req.headers.get('origin');
  if (originHeader !== null) {
    const trimmed = originHeader.trim();
    if (!trimmed || trimmed.toLowerCase() === 'null') {
      throw new CsrfForbiddenError('Missing or null Origin header is not permitted.');
    }
    let parsedOrigin: string;
    try {
      parsedOrigin = new URL(trimmed).origin;
    } catch {
      throw new CsrfForbiddenError('Malformed Origin header.');
    }
    if (!allowedOrigins.has(parsedOrigin)) {
      throw new CsrfForbiddenError('Request Origin does not match server origin.');
    }
    return;
  }

  const refererHeader = req.headers.get('referer');
  if (refererHeader !== null) {
    let parsedRefererOrigin: string;
    try {
      parsedRefererOrigin = new URL(refererHeader.trim()).origin;
    } catch {
      throw new CsrfForbiddenError('Malformed Referer header.');
    }
    if (!allowedOrigins.has(parsedRefererOrigin)) {
      throw new CsrfForbiddenError('Request Referer does not match server origin.');
    }
    return;
  }

  const hasCookie = Boolean(req.headers.get('cookie')?.trim());
  const hasBearer = Boolean(extractBearerToken(req.headers.get('authorization')));
  if (options.requireOriginHeader || (hasCookie && !hasBearer)) {
    throw new CsrfForbiddenError(
      'Same-origin Origin or Referer header is required for cookie-authenticated mutations.'
    );
  }
}

/**
 * Rejects requests where a client payload supplies a spoofed userId different
 * from the verified authenticated actor.
 */
export function assertBodyUserIdMatchesActor(
  actorUserId: string,
  bodyUserId: string | null | undefined
): void {
  if (bodyUserId !== undefined && bodyUserId !== null && bodyUserId.trim().length > 0) {
    if (bodyUserId.trim() !== actorUserId) {
      throw new AuthorizationError(
        'Authenticated user does not match supplied userId.'
      );
    }
  }
}

export function assertBodyClaimedUserIdMatchesActor(
  actorUserId: string,
  body: { studentUserId?: unknown; studentId?: unknown; userId?: unknown }
): void {
  const claimedUserId =
    typeof body.studentUserId === 'string'
      ? body.studentUserId
      : typeof body.studentId === 'string'
        ? body.studentId
        : typeof body.userId === 'string'
          ? body.userId
          : undefined;
  assertBodyUserIdMatchesActor(actorUserId, claimedUserId);
}
