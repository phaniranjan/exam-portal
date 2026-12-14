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

export class PayloadTooLargeError extends Error {
  constructor(message = 'Request payload exceeds maximum permitted size.') {
    super(message);
    this.name = 'PayloadTooLargeError';
  }
}

export class InvalidJsonBodyError extends Error {
  constructor(message = 'Invalid JSON request body.') {
    super(message);
    this.name = 'InvalidJsonBodyError';
  }
}

/**
 * Reads and parses a JSON request body while strictly enforcing `maxBytes` across both
 * declared Content-Length and chunked transfer streams so oversized requests fail closed (413).
 */
export async function readBoundedJsonBody<T = Record<string, unknown>>(
  req: Request,
  maxBytes = 64 * 1024
): Promise<T> {
  const declaredLenHeader = req.headers.get('content-length')?.trim();
  if (declaredLenHeader) {
    const declaredLen = Number(declaredLenHeader);
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      throw new PayloadTooLargeError(
        `Request payload exceeds maximum permitted size of ${maxBytes} bytes.`
      );
    }
  }

  let textBody: string;
  if (req.body) {
    const reader = req.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const chunks: string[] = [];
    let totalBytes = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new PayloadTooLargeError(
            `Request payload exceeds maximum permitted size of ${maxBytes} bytes.`
          );
        }
        chunks.push(decoder.decode(value, { stream: true }));
      }
    }
    chunks.push(decoder.decode());
    textBody = chunks.join('');
  } else {
    textBody = await req.text();
    if (Buffer.byteLength(textBody, 'utf8') > maxBytes) {
      throw new PayloadTooLargeError(
        `Request payload exceeds maximum permitted size of ${maxBytes} bytes.`
      );
    }
  }

  if (!textBody.trim()) {
    throw new InvalidJsonBodyError('Invalid JSON request body.');
  }

  try {
    return JSON.parse(textBody) as T;
  } catch {
    throw new InvalidJsonBodyError('Invalid JSON request body.');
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

const LOCAL_DEV_ORIGINS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost',
  'http://127.0.0.1',
] as const;

function addNormalizedHttpOrigin(
  target: Set<string>,
  rawCandidate: string | undefined
): void {
  const trimmed = rawCandidate?.trim();
  if (!trimmed) return;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return;
    }
    if (parsed.origin && parsed.origin !== 'null') {
      target.add(parsed.origin);
    }
  } catch {
    // Ignore malformed configured origin entries
  }
}

/**
 * Resolves trusted browser origins strictly from configured canonical application
 * origins (`APP_ORIGIN`, `NEXT_PUBLIC_APP_URL`, `CSRF_TRUSTED_ORIGINS`) and explicit
 * local development origins outside production. Never trusts `Host`, `X-Forwarded-*`,
 * or `req.url` as browser-origin authorities.
 */
export function getTrustedCsrfOrigins(): ReadonlySet<string> {
  const trusted = new Set<string>();

  addNormalizedHttpOrigin(trusted, process.env.APP_ORIGIN);
  addNormalizedHttpOrigin(trusted, process.env.NEXT_PUBLIC_APP_URL);

  const allowlist = process.env.CSRF_TRUSTED_ORIGINS;
  if (allowlist) {
    for (const candidate of allowlist.split(',')) {
      addNormalizedHttpOrigin(trusted, candidate);
    }
  }

  if (process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test') {
    for (const localOrigin of LOCAL_DEV_ORIGINS) {
      trusted.add(localOrigin);
    }
  }

  return trusted;
}

function assertHeaderMatchesTrustedOrigin(
  rawHeaderValue: string,
  headerLabel: 'Origin' | 'Referer',
  trustedOrigins: ReadonlySet<string>
): void {
  const trimmed = rawHeaderValue.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') {
    throw new CsrfForbiddenError(`Missing or null ${headerLabel} header is not permitted.`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new CsrfForbiddenError(`Malformed ${headerLabel} header.`);
  }

  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    !trustedOrigins.has(parsed.origin)
  ) {
    throw new CsrfForbiddenError(`Request ${headerLabel} does not match a trusted server origin.`);
  }
}

/**
 * Protects cookie-authenticated state-changing routes against CSRF via
 * Fetch-Metadata + configured trusted-origin Origin/Referer verification.
 */
export function assertSameOriginForCookieMutation(
  req: Request,
  options: { requireOriginHeader?: boolean } = {}
): void {
  const secFetchSite = req.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    throw new CsrfForbiddenError('Cross-site requests are prohibited.');
  }

  const trustedOrigins = getTrustedCsrfOrigins();
  const originHeader = req.headers.get('origin');
  const refererHeader = req.headers.get('referer');

  if (originHeader !== null) {
    assertHeaderMatchesTrustedOrigin(originHeader, 'Origin', trustedOrigins);
    if (refererHeader !== null) {
      assertHeaderMatchesTrustedOrigin(refererHeader, 'Referer', trustedOrigins);
    }
    return;
  }

  if (refererHeader !== null) {
    assertHeaderMatchesTrustedOrigin(refererHeader, 'Referer', trustedOrigins);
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
