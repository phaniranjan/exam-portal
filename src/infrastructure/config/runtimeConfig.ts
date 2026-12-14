export type RuntimeEnvironment = 'local' | 'staging' | 'production';

export interface RuntimeConfigInput {
  readonly APP_ENV?: string;
  readonly NODE_ENV?: string;
  readonly APP_ORIGIN?: string;
  readonly NEXT_PUBLIC_APP_URL?: string;
  readonly NEXT_PUBLIC_SUPABASE_URL?: string;
  readonly NEXT_PUBLIC_SUPABASE_ANON_KEY?: string;
  readonly SUPABASE_SERVICE_ROLE_KEY?: string;
  readonly STUDENT_SESSION_SECRET?: string;
  readonly ALLOW_UNAUTHENTICATED_DEMO?: string;
  readonly EXAM_PORTAL_TRUSTED_PROXY_MODE?: string;
  readonly EXAM_PORTAL_TRUSTED_PROXY_HOPS?: string;
  readonly OBSERVABILITY_WEBHOOK_URL?: string;
  readonly OBSERVABILITY_BEARER_TOKEN?: string;
  readonly DATABASE_URL?: string;
  readonly SUPABASE_DB_URL?: string;
  readonly INGESTION_DATABASE_URL?: string;
  readonly GEMINI_API_KEY?: string;
  readonly GEMINI_MODEL?: string;
}

export interface ValidateRuntimeConfigOptions {
  readonly requireWorkerVars?: boolean;
}

export interface RuntimeConfigValidationResult {
  readonly valid: boolean;
  readonly appEnv: RuntimeEnvironment;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly summary: {
    readonly appOriginHost: string | null;
    readonly supabaseHost: string | null;
    readonly proxyMode: 'none' | 'xff_rightmost';
    readonly hasTelemetrySink: boolean;
    readonly demoFallbackDisabled: boolean;
    readonly workerValidated: boolean;
  };
}

const PROTECTED_PRODUCTION_HOST_PATTERNS = [
  /(^|\.)prod(\.|$)/i,
  /(^|\.)production(\.|$)/i,
  /^exam-portal\.vercel\.app$/i,
  /^www\.exam-portal\./i,
  /^exam-portal\.(in|com|org)$/i,
];

const PLACEHOLDER_FRAGMENTS = [
  'your-project',
  'your-anon-key',
  'your-server-only-service-role-key',
  'replace-me',
  'changeme',
  'example-secret',
];

const DEPRECATED_GEMINI_PREFIXES = ['gemini-2.5', 'gemini-2.0', 'gemini-1.5'];

function normalizeEnv(raw: string | undefined): RuntimeEnvironment | null {
  const value = (raw ?? 'local').trim().toLowerCase();
  if (value === 'local' || value === 'staging' || value === 'production') {
    return value;
  }
  return null;
}

function hasPlaceholder(value: string): boolean {
  const lower = value.toLowerCase();
  return PLACEHOLDER_FRAGMENTS.some((fragment) => lower.includes(fragment));
}

function parseUrlSafe(raw: string | undefined): URL | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed);
  } catch {
    return null;
  }
}

export function buildTelemetryHeaders(bearerToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const trimmed = bearerToken?.trim();
  if (trimmed) {
    headers.Authorization = `Bearer ${trimmed}`;
  }
  return headers;
}

export function validateRuntimeConfig(
  input: RuntimeConfigInput,
  options: ValidateRuntimeConfigOptions = {}
): RuntimeConfigValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const parsedEnv = normalizeEnv(input.APP_ENV);
  const appEnv: RuntimeEnvironment = parsedEnv ?? 'local';
  if (!parsedEnv) {
    errors.push(`APP_ENV must be one of local, staging, production (got '${input.APP_ENV}').`);
  }

  const isHostedNonLocal = appEnv === 'staging' || appEnv === 'production';

  const originRaw = input.APP_ORIGIN?.trim() || input.NEXT_PUBLIC_APP_URL?.trim() || '';
  const originUrl = parseUrlSafe(originRaw);
  if (!originUrl) {
    errors.push('APP_ORIGIN (or NEXT_PUBLIC_APP_URL) must be a valid URL.');
  } else {
    if (isHostedNonLocal && originUrl.protocol !== 'https:') {
      errors.push(`APP_ORIGIN must use https:// when APP_ENV=${appEnv}.`);
    }
    if (
      appEnv === 'staging' &&
      PROTECTED_PRODUCTION_HOST_PATTERNS.some((pattern) => pattern.test(originUrl.hostname))
    ) {
      errors.push(
        `APP_ORIGIN hostname '${originUrl.hostname}' matches a protected production pattern and is forbidden in staging.`
      );
    }
  }

  const supabaseRaw = input.NEXT_PUBLIC_SUPABASE_URL?.trim() || '';
  const supabaseUrl = parseUrlSafe(supabaseRaw);
  if (!supabaseUrl) {
    errors.push('NEXT_PUBLIC_SUPABASE_URL must be a valid URL.');
  } else {
    if (hasPlaceholder(supabaseRaw)) {
      errors.push('NEXT_PUBLIC_SUPABASE_URL must not contain placeholder values.');
    }
    if (isHostedNonLocal && supabaseUrl.protocol !== 'https:') {
      errors.push(`NEXT_PUBLIC_SUPABASE_URL must use https:// when APP_ENV=${appEnv}.`);
    }
  }

  const anonKey = input.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || '';
  if (anonKey.length < 20 || hasPlaceholder(anonKey)) {
    errors.push('NEXT_PUBLIC_SUPABASE_ANON_KEY must be a non-placeholder key.');
  }

  const serviceRoleKey = input.SUPABASE_SERVICE_ROLE_KEY?.trim() || '';
  if (serviceRoleKey.length < 20 || hasPlaceholder(serviceRoleKey)) {
    errors.push('SUPABASE_SERVICE_ROLE_KEY must be a non-placeholder server key.');
  }
  if (anonKey && serviceRoleKey && anonKey === serviceRoleKey) {
    errors.push('SUPABASE_SERVICE_ROLE_KEY must be distinct from NEXT_PUBLIC_SUPABASE_ANON_KEY.');
  }

  const sessionSecret = input.STUDENT_SESSION_SECRET?.trim() || '';
  if (sessionSecret.length < 32 || hasPlaceholder(sessionSecret)) {
    errors.push('STUDENT_SESSION_SECRET must be at least 32 characters and non-placeholder.');
  }
  if (sessionSecret && serviceRoleKey && sessionSecret === serviceRoleKey) {
    errors.push('STUDENT_SESSION_SECRET must be distinct from SUPABASE_SERVICE_ROLE_KEY.');
  }

  const demoRaw = (input.ALLOW_UNAUTHENTICATED_DEMO ?? 'false').trim().toLowerCase();
  const demoEnabled = demoRaw === 'true';
  if (isHostedNonLocal && demoEnabled) {
    errors.push(`ALLOW_UNAUTHENTICATED_DEMO must be false when APP_ENV=${appEnv}.`);
  }

  const proxyModeRaw = (input.EXAM_PORTAL_TRUSTED_PROXY_MODE ?? 'none').trim();
  const proxyMode: 'none' | 'xff_rightmost' =
    proxyModeRaw === 'xff_rightmost' ? 'xff_rightmost' : 'none';
  if (proxyModeRaw !== 'none' && proxyModeRaw !== 'xff_rightmost') {
    errors.push(
      `EXAM_PORTAL_TRUSTED_PROXY_MODE must be 'none' or 'xff_rightmost' (got '${proxyModeRaw}').`
    );
  }
  if (proxyMode === 'xff_rightmost') {
    const hops = Number(input.EXAM_PORTAL_TRUSTED_PROXY_HOPS ?? '');
    if (!Number.isInteger(hops) || hops < 1 || hops > 10) {
      errors.push('EXAM_PORTAL_TRUSTED_PROXY_HOPS must be an integer between 1 and 10 when xff_rightmost is enabled.');
    }
  }

  const telemetryRaw = input.OBSERVABILITY_WEBHOOK_URL?.trim() || '';
  const telemetryUrl = parseUrlSafe(telemetryRaw);
  if (telemetryRaw) {
    if (!telemetryUrl) {
      errors.push('OBSERVABILITY_WEBHOOK_URL must be a valid URL when set.');
    } else if (isHostedNonLocal && telemetryUrl.protocol !== 'https:') {
      errors.push(`OBSERVABILITY_WEBHOOK_URL must use https:// when APP_ENV=${appEnv}.`);
    }
  } else if (isHostedNonLocal) {
    warnings.push('OBSERVABILITY_WEBHOOK_URL is unset; external telemetry alerts are inactive.');
  }

  if (options.requireWorkerVars) {
    const dbUrl =
      input.INGESTION_DATABASE_URL?.trim() ||
      input.SUPABASE_DB_URL?.trim() ||
      input.DATABASE_URL?.trim() ||
      '';
    if (!dbUrl || !/^postgres(ql)?:\/\//i.test(dbUrl)) {
      errors.push('DATABASE_URL (or SUPABASE_DB_URL / INGESTION_DATABASE_URL) must be a postgresql:// URI.');
    }
    const geminiKey = input.GEMINI_API_KEY?.trim() || '';
    if (geminiKey.length < 10 || hasPlaceholder(geminiKey)) {
      errors.push('GEMINI_API_KEY must be set and non-placeholder for the ingestion worker.');
    }
    const geminiModel = (input.GEMINI_MODEL?.trim() || 'gemini-3.8-flash').toLowerCase();
    if (DEPRECATED_GEMINI_PREFIXES.some((prefix) => geminiModel.startsWith(prefix))) {
      errors.push(`GEMINI_MODEL '${geminiModel}' is deprecated; use gemini-3.8-flash or newer.`);
    }
  }

  return {
    valid: errors.length === 0,
    appEnv,
    errors,
    warnings,
    summary: {
      appOriginHost: originUrl?.hostname ?? null,
      supabaseHost: supabaseUrl?.hostname ?? null,
      proxyMode,
      hasTelemetrySink: Boolean(telemetryUrl),
      demoFallbackDisabled: !demoEnabled,
      workerValidated: Boolean(options.requireWorkerVars),
    },
  };
}
