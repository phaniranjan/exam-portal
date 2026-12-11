import 'server-only';
import { createClient, type SupabaseClient, type SupportedStorage } from '@supabase/supabase-js';

export type PrivilegedAccessReasonCategory =
  | 'authenticated_owner'
  | 'rbac_admin'
  | 'system_worker';

export interface PrivilegedAccessContext {
  /**
   * Caller-side authorization justification verified BEFORE acquiring service_role.
   * BYPASSRLS never replaces application-layer authentication, RBAC, or ownership checks.
   */
  authorizedBy: PrivilegedAccessReasonCategory;
  reason: string;
  actorId?: string | null;
}

function assertServerEnvironment(): void {
  if (typeof window !== 'undefined') {
    throw new Error(
      'lib/supabaseServer.ts is strictly server-only and cannot execute in a browser environment.'
    );
  }
}

function getSupabaseUrl(): string | null {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url || url.includes('your-project.supabase.co')) {
    return null;
  }
  return url;
}

function getSupabaseAnonKey(): string | null {
  const key = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!key || key === 'your-anon-key') {
    return null;
  }
  return key;
}

function getServiceRoleKey(): string | null {
  // Explicitly read ONLY non-public server environment variable.
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key || key.trim().length === 0) {
    return null;
  }
  return key.trim();
}

export function isSupabaseServerConfigured(): boolean {
  assertServerEnvironment();
  return getSupabaseUrl() !== null && getSupabaseAnonKey() !== null;
}

export function isServiceRoleConfigured(): boolean {
  assertServerEnvironment();
  return getSupabaseUrl() !== null && getServiceRoleKey() !== null;
}

export function extractBearerToken(authorizationHeader: string | null | undefined): string | null {
  if (!authorizationHeader) return null;
  const match = authorizationHeader.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  return token ? token : null;
}

function createServerRealtimeConfig() {
  if (typeof globalThis.WebSocket !== 'undefined') {
    return undefined;
  }
  // Node 20 does not include native globalThis.WebSocket, which causes @supabase/supabase-js
  // to throw during client construction unless a transport is provided. Server data access only uses REST/Auth.
  const UnsupportedServerRealtimeTransport = class {
    constructor() {
      throw new Error('Realtime WebSocket transport is disabled on server Supabase clients.');
    }
  };
  return {
    transport: UnsupportedServerRealtimeTransport as unknown as NonNullable<
      NonNullable<Parameters<typeof createClient>[2]>['realtime']
    >['transport'],
  };
}

/**
 * Unauthenticated server-side Supabase client bound to the public anon role.
 * Strictly respects RLS and must ONLY be used for reading published catalog data
 * with explicit column projections (never private user attempts or answer keys).
 */
export function createPublicServerSupabaseClient(): SupabaseClient | null {
  assertServerEnvironment();
  const url = getSupabaseUrl();
  const anonKey = getSupabaseAnonKey();
  if (!url || !anonKey) {
    return null;
  }

  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    realtime: createServerRealtimeConfig(),
  });
}

/**
 * Ephemeral PKCE auth client bound to a request-scoped storage adapter for server-side OAuth.
 */
export function createServerPkceAuthClient(
  storage: SupportedStorage,
  storageKey = 'sb-guardian-oauth'
): SupabaseClient | null {
  assertServerEnvironment();
  const url = getSupabaseUrl();
  const anonKey = getSupabaseAnonKey();
  if (!url || !anonKey) {
    return null;
  }

  return createClient(url, anonKey, {
    auth: {
      flowType: 'pkce',
      storageKey,
      storage,
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    realtime: createServerRealtimeConfig(),
  });
}

/**
 * User-scoped server Supabase client bound to an authenticated caller's JWT.
 * Enforces PostgreSQL RLS as `auth.uid()`.
 * Never accepts a raw userId as proof of authorization and never falls back to service_role.
 */
export function createUserScopedSupabaseClient(accessToken: string): SupabaseClient {
  assertServerEnvironment();

  const normalizedToken = accessToken?.trim();
  if (!normalizedToken) {
    throw new Error(
      'Authenticated access token is required for createUserScopedSupabaseClient; refusing anonymous or service_role fallback.'
    );
  }

  const url = getSupabaseUrl();
  const anonKey = getSupabaseAnonKey();
  if (!url || !anonKey) {
    throw new Error(
      'Supabase server URL and anon key must be configured before creating a user-scoped client.'
    );
  }

  return createClient(url, anonKey, {
    global: {
      headers: {
        Authorization: `Bearer ${normalizedToken}`,
      },
    },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    realtime: createServerRealtimeConfig(),
  });
}

/**
 * Privileged service_role Supabase client that bypasses PostgreSQL RLS (`BYPASSRLS`).
 *
 * SECURITY CONTRACT:
 * - Must NEVER be imported by client components, hooks, or client utilities.
 * - Must NEVER be exposed in RSC props, API responses, logs, or NEXT_PUBLIC_* env vars.
 * - `PrivilegedAccessContext` is an audit declaration at this low-level factory only; it
 *   does NOT perform authentication, RBAC, or ownership checks by itself. Every call site
 *   MUST independently verify authentication, role (RBAC), and ownership before invoking
 *   any database operation through this client.
 */
export function createPrivilegedServiceRoleClient(
  context: PrivilegedAccessContext
): SupabaseClient {
  assertServerEnvironment();

  if (!context || !context.reason || context.reason.trim().length === 0) {
    throw new Error(
      'A non-empty authorization reason in PrivilegedAccessContext is required to obtain a service_role client.'
    );
  }

  if (
    context.authorizedBy !== 'system_worker' &&
    (!context.actorId || context.actorId.trim().length === 0)
  ) {
    throw new Error(
      'A non-empty actorId in PrivilegedAccessContext is required when authorizedBy is not system_worker.'
    );
  }

  const url = getSupabaseUrl();
  if (!url) {
    throw new Error(
      'Supabase URL must be configured before creating a privileged service_role client.'
    );
  }

  const serviceRoleKey = getServiceRoleKey();
  if (!serviceRoleKey) {
    throw new Error(
      'SUPABASE_SERVICE_ROLE_KEY is missing. Service-role access requires server-only credentials and never falls back to anon or NEXT_PUBLIC_ keys.'
    );
  }

  return createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    realtime: createServerRealtimeConfig(),
  });
}
