import { assertSafeOperationalResponse } from '@/src/infrastructure/deployment/responseLeakValidator';

export interface VerifyDeployedStagingOptions {
  readonly baseUrl: string;
  readonly expectedCommitSha?: string;
  readonly timeoutMs?: number;
}

export interface VerifyDeployedStagingResult {
  readonly passed: boolean;
  readonly baseUrl: string;
  readonly commitShaMatched: boolean;
  readonly checks: {
    readonly healthStatus: number;
    readonly readyStatus: number;
    readonly csrfStatus: number;
    readonly studentAuthStatus: number;
    readonly adminAuthStatus: number;
  };
}

const DEFAULT_FETCH_TIMEOUT_MS = 10_000;

async function fetchWithBoundedTimeout(
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number
): Promise<Response> {
  return fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export async function verifyDeployedStagingEndpoints(
  options: VerifyDeployedStagingOptions
): Promise<VerifyDeployedStagingResult> {
  const baseUrl = String(options.baseUrl || '').replace(/\/+$/, '');
  const parsed = new URL(baseUrl);
  if (parsed.username || parsed.password) {
    throw new Error('Staging verification URL must not embed credentials.');
  }

  if (
    /(^|\.)prod(\.|$)|(^|\.)production(\.|$)|^exam-portal\.(in|com|org|vercel\.app)$/i.test(
      parsed.hostname
    )
  ) {
    throw new Error(
      `Refusing staging verification against protected production host: ${parsed.hostname}`
    );
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`Invalid timeoutMs '${String(options.timeoutMs)}': must be a positive number.`);
  }

  const healthRes = await fetchWithBoundedTimeout(`${baseUrl}/api/health`, undefined, timeoutMs);
  const healthBody = await healthRes.text();
  assertSafeOperationalResponse(healthBody, 'GET /api/health');
  if (healthRes.status !== 200) {
    throw new Error(`/api/health returned HTTP ${healthRes.status}`);
  }
  const healthJson = JSON.parse(healthBody) as { status?: string; commitSha?: string | null };
  if (healthJson.status !== 'ok') {
    throw new Error(`/api/health reported unexpected status: ${String(healthJson.status)}`);
  }

  let commitShaMatched = false;
  if (options.expectedCommitSha && options.expectedCommitSha.trim()) {
    const actualSha = String(healthJson.commitSha ?? '').trim();
    if (!actualSha || !actualSha.startsWith(options.expectedCommitSha.trim().slice(0, 7))) {
      throw new Error(
        `Deployed commitSha mismatch: expected prefix '${options.expectedCommitSha}', got '${actualSha}'.`
      );
    }
    commitShaMatched = true;
  }

  const readyRes = await fetchWithBoundedTimeout(`${baseUrl}/api/ready`, undefined, timeoutMs);
  const readyBody = await readyRes.text();
  assertSafeOperationalResponse(readyBody, 'GET /api/ready');
  if (readyRes.status !== 200) {
    throw new Error(`/api/ready returned HTTP ${readyRes.status}`);
  }
  const readyJson = JSON.parse(readyBody) as {
    status?: string;
    checks?: {
      supabaseConfigured?: boolean;
      serviceRoleConfigured?: boolean;
      studentSessionConfigured?: boolean;
      databaseReachable?: boolean;
    };
  };
  if (readyJson.status !== 'ready') {
    throw new Error(`/api/ready status was '${String(readyJson.status)}'`);
  }
  const checks = readyJson.checks;
  if (
    !checks ||
    checks.supabaseConfigured !== true ||
    checks.serviceRoleConfigured !== true ||
    checks.studentSessionConfigured !== true ||
    checks.databaseReachable !== true
  ) {
    throw new Error(
      `/api/ready reported incomplete runtime readiness checks (databaseReachable=${String(checks?.databaseReachable)}, supabaseConfigured=${String(checks?.supabaseConfigured)}, serviceRoleConfigured=${String(checks?.serviceRoleConfigured)}, studentSessionConfigured=${String(checks?.studentSessionConfigured)}).`
    );
  }

  for (const requiredHeader of [
    'x-content-type-options',
    'x-frame-options',
    'referrer-policy',
    'permissions-policy',
    'cross-origin-opener-policy',
    'content-security-policy',
  ]) {
    if (!healthRes.headers.get(requiredHeader)) {
      throw new Error(
        `Missing required HTTP security header '${requiredHeader}' on ${baseUrl}/api/health`
      );
    }
  }
  if (healthRes.headers.get('x-powered-by')) {
    throw new Error('Unexpected X-Powered-By header present in deployed response.');
  }
  if (healthRes.headers.get('cache-control') !== 'no-store') {
    throw new Error(
      `Expected Cache-Control: no-store on /api/health, got '${healthRes.headers.get('cache-control')}'`
    );
  }

  const csrfRes = await fetchWithBoundedTimeout(
    `${baseUrl}/api/submit-test`,
    {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        Cookie: 'ep-student-session=verify-dummy',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ paperId: 'verify-probe', responses: {} }),
    },
    timeoutMs
  );
  const csrfBody = await csrfRes.text();
  assertSafeOperationalResponse(csrfBody, 'POST /api/submit-test CSRF probe');
  if (csrfRes.status !== 403) {
    throw new Error(`Cross-origin CSRF check on /api/submit-test expected 403, got ${csrfRes.status}`);
  }

  const studentRes = await fetchWithBoundedTimeout(
    `${baseUrl}/api/student/dashboard`,
    undefined,
    timeoutMs
  );
  const studentBody = await studentRes.text();
  assertSafeOperationalResponse(studentBody, 'GET /api/student/dashboard');
  if (studentRes.status !== 401) {
    throw new Error(`Unauthenticated /api/student/dashboard expected 401, got ${studentRes.status}`);
  }

  const adminRes = await fetchWithBoundedTimeout(
    `${baseUrl}/api/admin/dashboard`,
    undefined,
    timeoutMs
  );
  const adminBody = await adminRes.text();
  assertSafeOperationalResponse(adminBody, 'GET /api/admin/dashboard');
  if (adminRes.status !== 401) {
    throw new Error(`Unauthenticated /api/admin/dashboard expected 401, got ${adminRes.status}`);
  }

  return {
    passed: true,
    baseUrl,
    commitShaMatched,
    checks: {
      healthStatus: healthRes.status,
      readyStatus: readyRes.status,
      csrfStatus: csrfRes.status,
      studentAuthStatus: studentRes.status,
      adminAuthStatus: adminRes.status,
    },
  };
}
