import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validateRuntimeConfig, type RuntimeConfigInput } from '../config/runtimeConfig';

export interface LocalEnvInput extends RuntimeConfigInput {
  readonly LOCAL_JWT_SECRET?: string;
  readonly LOCAL_PG_PASSWORD?: string;
  readonly LOCAL_PG_DATABASE?: string;
  readonly LOCAL_PG_PORT?: string;
  readonly LOCAL_SUPABASE_PORT?: string;
  readonly LOCAL_WEB_PORT?: string;
  readonly LOCAL_WORKER_RUNTIME?: string;
  readonly INGESTION_HEALTH_PORT?: string;
  readonly INGESTION_WORKER_ID?: string;
  readonly INGESTION_POLL_INTERVAL_SECONDS?: string;
  readonly INGESTION_MAX_PDF_PAGES?: string;
}

export interface ValidateLocalEnvironmentOptions {
  readonly requireWorkerVars?: boolean;
}

export interface LocalEnvValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly ports: {
    readonly web: number;
    readonly worker: number;
    readonly supabaseGateway: number;
    readonly postgres: number;
  };
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const FORBIDDEN_TARGET_PATTERNS = [
  /(^|[._-])prod([._-]|$)/i,
  /(^|[._-])production([._-]|$)/i,
  /(^|[._-])staging([._-]|$)/i,
  /\.supabase\.co$/i,
  /^exam-portal\.(in|com|org|vercel\.app)$/i,
];

const PLACEHOLDER_FRAGMENTS = [
  'your-project',
  'your-anon-key',
  'your-server-only-service-role-key',
  'replace-with-',
  'replace-me',
  'changeme',
  'example-secret',
];

function containsPlaceholder(value: string): boolean {
  const lower = value.toLowerCase();
  return PLACEHOLDER_FRAGMENTS.some((fragment) => lower.includes(fragment));
}

function parseUrlHost(raw: string | undefined): { url: URL | null; hostname: string } {
  const trimmed = raw?.trim() || '';
  if (!trimmed) return { url: null, hostname: '' };
  try {
    const parsed = new URL(trimmed);
    return { url: parsed, hostname: parsed.hostname.toLowerCase() };
  } catch {
    return { url: null, hostname: '' };
  }
}

function parsePort(raw: string | undefined, fallback: number, name: string, errors: string[]): number {
  const text = (raw ?? String(fallback)).trim();
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push(`${name} must be a valid TCP port between 1 and 65535 (got '${text}').`);
    return fallback;
  }
  return port;
}

export function parseDotEnvContent(raw: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }
  return parsed;
}

export function loadMergedLocalEnv(
  cwd: string,
  baseEnv: NodeJS.ProcessEnv = process.env
): LocalEnvInput {
  const merged: Record<string, string | undefined> = {};
  for (const fileName of ['.env', '.env.local']) {
    const fullPath = path.join(cwd, fileName);
    if (fs.existsSync(fullPath)) {
      const fileVars = parseDotEnvContent(fs.readFileSync(fullPath, 'utf8'));
      Object.assign(merged, fileVars);
    }
  }
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v !== undefined) {
      merged[k] = v;
    }
  }
  return merged as LocalEnvInput;
}

export function validateLocalEnvironment(
  input: LocalEnvInput,
  options: ValidateLocalEnvironmentOptions = {}
): LocalEnvValidationResult {
  const requireWorkerVars = options.requireWorkerVars ?? true;
  const errors: string[] = [];
  const warnings: string[] = [];

  const appEnv = (input.APP_ENV ?? 'local').trim().toLowerCase();
  if (appEnv !== 'local') {
    errors.push(`APP_ENV must be 'local' for local development startup (got '${input.APP_ENV}').`);
  }

  const baseResult = validateRuntimeConfig(
    { ...input, APP_ENV: 'local' },
    { requireWorkerVars }
  );
  errors.push(...baseResult.errors);
  warnings.push(...baseResult.warnings);

  const webPort = parsePort(input.LOCAL_WEB_PORT, 3000, 'LOCAL_WEB_PORT', errors);
  const workerPort = parsePort(input.INGESTION_HEALTH_PORT, 8081, 'INGESTION_HEALTH_PORT', errors);
  const supabasePort = parsePort(input.LOCAL_SUPABASE_PORT, 54321, 'LOCAL_SUPABASE_PORT', errors);
  const postgresPort = parsePort(input.LOCAL_PG_PORT, 54322, 'LOCAL_PG_PORT', errors);

  const originCheck = parseUrlHost(input.APP_ORIGIN || input.NEXT_PUBLIC_APP_URL);
  if (originCheck.url) {
    if (!LOOPBACK_HOSTS.has(originCheck.hostname)) {
      errors.push(
        `Local APP_ORIGIN must target a loopback host (127.0.0.1/localhost), got remote host '${originCheck.hostname}'.`
      );
    }
    if (FORBIDDEN_TARGET_PATTERNS.some((re) => re.test(originCheck.hostname))) {
      errors.push(`Refusing protected production/staging APP_ORIGIN host '${originCheck.hostname}'.`);
    }
  }

  const supaCheck = parseUrlHost(input.NEXT_PUBLIC_SUPABASE_URL);
  if (supaCheck.url) {
    if (!LOOPBACK_HOSTS.has(supaCheck.hostname)) {
      errors.push(
        `Local NEXT_PUBLIC_SUPABASE_URL must use a loopback host (127.0.0.1/localhost), got remote target '${supaCheck.hostname}'.`
      );
    }
    if (FORBIDDEN_TARGET_PATTERNS.some((re) => re.test(supaCheck.hostname))) {
      errors.push(`Refusing cloud/production NEXT_PUBLIC_SUPABASE_URL host '${supaCheck.hostname}'.`);
    }
  }

  const dbUrlRaw =
    input.INGESTION_DATABASE_URL?.trim() ||
    input.SUPABASE_DB_URL?.trim() ||
    input.DATABASE_URL?.trim() ||
    '';
  if (!dbUrlRaw) {
    if (!errors.some((e) => e.includes('DATABASE_URL'))) {
      errors.push('DATABASE_URL must be configured for local PostgreSQL connectivity.');
    }
  } else {
    const dbParsed = parseUrlHost(dbUrlRaw);
    if (!dbParsed.url || (dbParsed.url.protocol !== 'postgres:' && dbParsed.url.protocol !== 'postgresql:')) {
      if (!errors.some((e) => e.includes('DATABASE_URL'))) {
        errors.push('DATABASE_URL must be a valid postgresql:// URI.');
      }
    } else {
      const dbName = decodeURIComponent(dbParsed.url.pathname.replace(/^\/+/, '')).trim();
      if (!LOOPBACK_HOSTS.has(dbParsed.hostname)) {
        errors.push(
          `Local DATABASE_URL must target loopback (127.0.0.1/localhost); refusing remote DB host '${dbParsed.hostname}'.`
        );
      }
      if (
        FORBIDDEN_TARGET_PATTERNS.some((re) => re.test(dbParsed.hostname) || re.test(dbName))
      ) {
        errors.push(
          `Refusing protected production/staging database target '${dbParsed.hostname}/${dbName}' in local mode.`
        );
      }
      if (containsPlaceholder(dbParsed.url.password || '')) {
        errors.push('DATABASE_URL password must not use placeholder values.');
      }
    }
  }

  const localJwtSecret = input.LOCAL_JWT_SECRET?.trim() || '';
  if (localJwtSecret.length < 32 || containsPlaceholder(localJwtSecret)) {
    errors.push('LOCAL_JWT_SECRET must be at least 32 characters and non-placeholder for local Auth/PostgREST/Storage.');
  }
  const sessionSecret = input.STUDENT_SESSION_SECRET?.trim() || '';
  if (localJwtSecret && sessionSecret && localJwtSecret === sessionSecret) {
    errors.push('LOCAL_JWT_SECRET must be distinct from STUDENT_SESSION_SECRET.');
  }

  const localPgPw = input.LOCAL_PG_PASSWORD?.trim() || '';
  if (!localPgPw || containsPlaceholder(localPgPw)) {
    errors.push('LOCAL_PG_PASSWORD must be non-empty and non-placeholder.');
  }

  if (requireWorkerVars) {
    const geminiKey = input.GEMINI_API_KEY?.trim() || '';
    if (geminiKey.length < 10 || containsPlaceholder(geminiKey)) {
      if (!errors.some((e) => e.includes('GEMINI_API_KEY'))) {
        errors.push('GEMINI_API_KEY must be set and non-placeholder for the ingestion worker.');
      }
    }
  }

  // Ensure server-only secrets cannot accidentally be exposed in NEXT_PUBLIC_* variables.
  const sensitiveValues = [
    ['SUPABASE_SERVICE_ROLE_KEY', input.SUPABASE_SERVICE_ROLE_KEY],
    ['STUDENT_SESSION_SECRET', input.STUDENT_SESSION_SECRET],
    ['LOCAL_JWT_SECRET', input.LOCAL_JWT_SECRET],
    ['LOCAL_PG_PASSWORD', input.LOCAL_PG_PASSWORD],
    ['GEMINI_API_KEY', input.GEMINI_API_KEY],
  ] as const;

  for (const [envKey, envVal] of Object.entries(input)) {
    if (!envKey.startsWith('NEXT_PUBLIC_') || !envVal) continue;
    for (const [secretName, secretVal] of sensitiveValues) {
      const trimmedSecret = secretVal?.trim();
      if (trimmedSecret && trimmedSecret.length >= 8 && envVal.includes(trimmedSecret)) {
        errors.push(`Security violation: ${envKey} contains server-only secret ${secretName}.`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors: Array.from(new Set(errors)),
    warnings: Array.from(new Set(warnings)),
    ports: {
      web: webPort,
      worker: workerPort,
      supabaseGateway: supabasePort,
      postgres: postgresPort,
    },
  };
}

export function redactLocalSecrets(text: string, env: LocalEnvInput): string {
  let sanitized = text;
  const secrets = [
    env.SUPABASE_SERVICE_ROLE_KEY,
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    env.STUDENT_SESSION_SECRET,
    env.LOCAL_JWT_SECRET,
    env.LOCAL_PG_PASSWORD,
    env.GEMINI_API_KEY,
    env.OBSERVABILITY_BEARER_TOKEN,
  ];
  for (const secret of secrets) {
    const trimmed = secret?.trim();
    if (trimmed && trimmed.length >= 6) {
      sanitized = sanitized.split(trimmed).join('[REDACTED]');
    }
  }
  sanitized = sanitized.replace(
    /(postgres(?:ql)?:\/\/[^:\s/]+:)([^@\s]+)(@)/gi,
    '$1[REDACTED]$3'
  );
  return sanitized;
}

function signHs256Jwt(payload: Record<string, unknown>, secret: string): string {
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const data = `${headerB64}.${payloadB64}`;
  const sig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function resolvePythonVenvPaths(
  venvDir: string,
  platform: NodeJS.Platform = process.platform
): { readonly pythonBin: string; readonly pipBin: string } {
  const sep = platform === 'win32' ? '\\' : '/';
  const normalizedDir = venvDir.replace(/[\\/]+$/, '');
  if (platform === 'win32') {
    return {
      pythonBin: `${normalizedDir}${sep}Scripts${sep}python.exe`,
      pipBin: `${normalizedDir}${sep}Scripts${sep}pip.exe`,
    };
  }
  return {
    pythonBin: `${normalizedDir}${sep}bin${sep}python`,
    pipBin: `${normalizedDir}${sep}bin${sep}pip`,
  };
}

export function buildLocalDevEnvTemplate(options?: { geminiApiKey?: string }): string {
  const jwtSecret = crypto.randomBytes(32).toString('hex');
  const studentSessionSecret = crypto.randomBytes(32).toString('hex');
  const pgPassword = crypto.randomBytes(16).toString('hex');
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + 5 * 365 * 24 * 60 * 60;

  const anonKey = signHs256Jwt({ role: 'anon', iss: 'supabase', iat: nowSec, exp: expSec }, jwtSecret);
  const serviceRoleKey = signHs256Jwt(
    { role: 'service_role', iss: 'supabase', iat: nowSec, exp: expSec },
    jwtSecret
  );

  const geminiKey = options?.geminiApiKey?.trim() || 'replace-with-your-gemini-api-key';

  return [
    '# Generated local development configuration (gitignored; local loopback only)',
    'APP_ENV=local',
    'NODE_ENV=development',
    'APP_ORIGIN=http://127.0.0.1:3000',
    'NEXT_PUBLIC_APP_URL=http://127.0.0.1:3000',
    '',
    '# Local Supabase API Gateway (nginx -> PostgREST + GoTrue + Storage)',
    'NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321',
    `NEXT_PUBLIC_SUPABASE_ANON_KEY=${anonKey}`,
    `SUPABASE_SERVICE_ROLE_KEY=${serviceRoleKey}`,
    `LOCAL_JWT_SECRET=${jwtSecret}`,
    '',
    '# Server-Only Session Secret (>= 32 chars, distinct from Supabase keys)',
    `STUDENT_SESSION_SECRET=${studentSessionSecret}`,
    'ALLOW_UNAUTHENTICATED_DEMO=false',
    '',
    '# Local PostgreSQL 16 (Docker Compose loopback only)',
    'LOCAL_PG_PORT=54322',
    'LOCAL_SUPABASE_PORT=54321',
    'LOCAL_WEB_PORT=3000',
    'LOCAL_PG_DATABASE=exam_portal_local',
    `LOCAL_PG_PASSWORD=${pgPassword}`,
    `DATABASE_URL=postgresql://postgres:${pgPassword}@127.0.0.1:54322/exam_portal_local`,
    '',
    '# Python Ingestion Worker (external Gemini key required unless running with --skip-worker)',
    `GEMINI_API_KEY=${geminiKey}`,
    'GEMINI_MODEL=gemini-3.8-flash',
    'INGESTION_WORKER_ID=py-ingestion-worker-local-1',
    'INGESTION_HEALTH_PORT=8081',
    'INGESTION_POLL_INTERVAL_SECONDS=5',
    'INGESTION_MAX_PDF_PAGES=300',
    'LOCAL_WORKER_RUNTIME=auto',
    '',
  ].join('\n');
}
