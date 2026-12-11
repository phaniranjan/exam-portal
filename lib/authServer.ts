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
