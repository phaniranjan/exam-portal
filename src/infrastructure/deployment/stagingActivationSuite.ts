import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildTelemetryHeaders } from '@/src/infrastructure/config/runtimeConfig';
import { assertSafeOperationalResponse } from '@/src/infrastructure/deployment/responseLeakValidator';
import { verifyDeployedStagingEndpoints } from '@/src/infrastructure/deployment/stagingVerifier';

export type StagingValidationProfile = 'WEB_ONLY' | 'FULL_STAGING';

export interface StagingActivationValidationOptions {
  readonly profile?: StagingValidationProfile;
  readonly webBaseUrl: string;
  readonly workerBaseUrl?: string;
  readonly workerAuthBearerToken?: string;
  readonly telemetryWebhookUrl?: string;
  readonly telemetryBearerToken?: string;
  readonly expectedCommitSha?: string;
  readonly approvedTargetsPath?: string;
  readonly approvedServiceTargetsPath?: string;
  readonly allowLoopbackTestOnly?: boolean;
  readonly timeoutMs?: number;
}

export interface StagingActivationValidationResult {
  readonly passed: boolean;
  readonly profile: StagingValidationProfile;
  readonly evidenceLevel: 'LOCAL_LOOPBACK_TEST' | 'LIVE_CLOUD_STAGING';
  readonly commitShaMatched: boolean;
  readonly webBaseUrl: string;
  readonly executedAt: string;
  readonly checks: {
    readonly webCorePassed: boolean;
    readonly unauthenticatedMocksStatus: number;
    readonly zeroSensitiveLeakInPublicProbe: boolean;
    readonly workerReady: boolean | null;
    readonly workerMinimalPayloadClean: boolean | null;
    readonly telemetryTestEventAccepted: boolean | null;
  };
}

interface ApprovedTargetsPolicy {
  readonly approvedStagingTargets?: Array<{ readonly origin?: string }>;
  readonly protectedProductionPatterns?: readonly string[];
}

type ServiceAllowlistEntry = string | { readonly origin?: string; readonly url?: string };

interface ApprovedServiceTargetsPolicy {
  readonly approvedWorkerTargets?: readonly ServiceAllowlistEntry[];
  readonly approvedTelemetryTargets?: readonly ServiceAllowlistEntry[];
  readonly protectedTargetPatterns?: readonly string[];
}

const DEFAULT_VALIDATION_TIMEOUT_MS = 10_000;

const ALLOWED_WORKER_PROBE_KEYS = new Set<string>([
  'status',
  'ready',
  'service',
  'commitSha',
  'startedAt',
  'lastCycleAt',
  'cyclesCompleted',
  'jobsProcessed',
  'consecutiveFailures',
  'hasError',
]);

function extractAllowlistOrigins(entries: readonly ServiceAllowlistEntry[] | undefined): string[] {
  const origins: string[] = [];
  for (const entry of entries ?? []) {
    const raw =
      typeof entry === 'string'
        ? entry.trim()
        : (entry?.origin ?? entry?.url ?? '').trim();
    if (!raw) {
      continue;
    }
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') {
      throw new Error(`Allowlisted remote staging service entry must use https://: ${parsed.origin}`);
    }
    origins.push(parsed.origin);
  }
  return origins;
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

interface ValidatedTargetUrl {
  readonly normalizedUrl: string;
  readonly parsed: URL;
  readonly isApprovedRemote: boolean;
  readonly isLoopback: boolean;
}

function validateTargetUrl(
  rawUrl: string,
  targetKind: 'web' | 'worker' | 'telemetry',
  approvedOrigins: readonly string[],
  protectedPatterns: readonly RegExp[],
  allowLoopbackTestOnly: boolean
): ValidatedTargetUrl {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  const parsed = new URL(trimmed);

  if (parsed.username || parsed.password) {
    throw new Error(`${targetKind} URL must not embed credentials.`);
  }

  if (protectedPatterns.some((re) => re.test(parsed.hostname))) {
    throw new Error(
      `Refusing Phase 5.5 staging validation against protected production hostname: ${parsed.hostname}`
    );
  }

  const loopback = isLoopbackHost(parsed.hostname);
  const approvedRemote = approvedOrigins.includes(parsed.origin);

  if (approvedRemote) {
    if (parsed.protocol !== 'https:') {
      throw new Error(
        `Live cloud staging ${targetKind} endpoint must use HTTPS (got '${parsed.protocol}').`
      );
    }
    return { normalizedUrl: trimmed, parsed, isApprovedRemote: true, isLoopback: false };
  }

  if (loopback) {
    if (!allowLoopbackTestOnly) {
      throw new Error(
        `Staging ${targetKind} origin '${parsed.origin}' is blocked because allowlist does not approve it (OD-TEST-02).`
      );
    }
    return { normalizedUrl: trimmed, parsed, isApprovedRemote: false, isLoopback: true };
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(
      `Remote ${targetKind} endpoint '${parsed.origin}' must use HTTPS and be explicitly approved in allowlist.`
    );
  }

  throw new Error(
    `Remote ${targetKind} endpoint '${parsed.origin}' is blocked because it is not listed in the approved allowlist (OD-TEST-02).`
  );
}

function validateMinimalWorkerProbePayload(
  rawBody: string,
  endpointLabel: 'worker /health' | 'worker /ready',
  requireReadyTrue: boolean
): Record<string, unknown> {
  assertSafeOperationalResponse(rawBody, endpointLabel);

  const parsed: unknown = JSON.parse(rawBody);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${endpointLabel} must return a JSON object.`);
  }

  const record = parsed as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ALLOWED_WORKER_PROBE_KEYS.has(key)) {
      throw new Error(
        `Disallowed operational field '${key}' present in ${endpointLabel} payload.`
      );
    }
  }

  if (typeof record.service !== 'string' || !record.service.trim()) {
    throw new Error(`${endpointLabel} payload missing non-empty service identifier.`);
  }
  if (record.status !== 'ok' && record.status !== 'ready') {
    throw new Error(`${endpointLabel} reported unexpected status '${String(record.status)}'.`);
  }
  if (requireReadyTrue && record.ready !== true) {
    throw new Error(
      `Worker /ready returned HTTP 200 but reported ready=${String(record.ready)} (not ready).`
    );
  }

  return record;
}

export async function runPhase55StagingActivationValidation(
  options: StagingActivationValidationOptions
): Promise<StagingActivationValidationResult> {
  const profile: StagingValidationProfile = options.profile ?? 'FULL_STAGING';
  if (profile !== 'WEB_ONLY' && profile !== 'FULL_STAGING') {
    throw new Error(`Invalid staging validation profile '${String(options.profile)}'.`);
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_VALIDATION_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`Invalid timeoutMs '${String(options.timeoutMs)}': must be positive.`);
  }

  if (profile === 'FULL_STAGING') {
    if (!options.expectedCommitSha?.trim()) {
      throw new Error('FULL_STAGING validation requires expectedCommitSha.');
    }
    if (!options.workerBaseUrl?.trim()) {
      throw new Error('FULL_STAGING validation requires workerBaseUrl.');
    }
    if (!options.telemetryWebhookUrl?.trim()) {
      throw new Error('FULL_STAGING validation requires telemetryWebhookUrl.');
    }
  }

  const policyPath =
    options.approvedTargetsPath ??
    path.join(process.cwd(), 'load-tests/config/approved-targets.json');
  const policy = JSON.parse(readFileSync(policyPath, 'utf8')) as ApprovedTargetsPolicy;

  const servicePolicyPath =
    options.approvedServiceTargetsPath ??
    path.join(process.cwd(), 'infra/staging/approved-service-targets.json');
  const servicePolicy = JSON.parse(
    readFileSync(servicePolicyPath, 'utf8')
  ) as ApprovedServiceTargetsPolicy;

  const protectedPatterns = [
    ...(policy.protectedProductionPatterns ?? []),
    ...(servicePolicy.protectedTargetPatterns ?? []),
  ].map((p) => new RegExp(p, 'i'));

  const allowLoopback = options.allowLoopbackTestOnly === true;

  const approvedWebOrigins = (policy.approvedStagingTargets ?? [])
    .map((entry) => entry.origin?.trim().replace(/\/+$/, ''))
    .filter((v): v is string => Boolean(v));
  const approvedWorkerOrigins = extractAllowlistOrigins(servicePolicy.approvedWorkerTargets);
  const approvedTelemetryOrigins = extractAllowlistOrigins(servicePolicy.approvedTelemetryTargets);

  // Validate ALL URLs up front BEFORE making any network calls or transmitting any bearer tokens.
  const validatedWeb = validateTargetUrl(
    String(options.webBaseUrl || ''),
    'web',
    approvedWebOrigins,
    protectedPatterns,
    allowLoopback
  );

  const validatedWorker = options.workerBaseUrl?.trim()
    ? validateTargetUrl(
        options.workerBaseUrl,
        'worker',
        approvedWorkerOrigins,
        protectedPatterns,
        allowLoopback
      )
    : null;

  const validatedTelemetry = options.telemetryWebhookUrl?.trim()
    ? validateTargetUrl(
        options.telemetryWebhookUrl,
        'telemetry',
        approvedTelemetryOrigins,
        protectedPatterns,
        allowLoopback
      )
    : null;

  const evidenceLevel: 'LOCAL_LOOPBACK_TEST' | 'LIVE_CLOUD_STAGING' =
    validatedWeb.isApprovedRemote ? 'LIVE_CLOUD_STAGING' : 'LOCAL_LOOPBACK_TEST';

  if (evidenceLevel === 'LIVE_CLOUD_STAGING') {
    if (validatedWorker && !validatedWorker.isApprovedRemote) {
      throw new Error('LIVE_CLOUD_STAGING cannot pair remote web target with non-allowlisted worker.');
    }
    if (validatedTelemetry && !validatedTelemetry.isApprovedRemote) {
      throw new Error(
        'LIVE_CLOUD_STAGING cannot pair remote web target with non-allowlisted telemetry sink.'
      );
    }
  }

  const webVerify = await verifyDeployedStagingEndpoints({
    baseUrl: validatedWeb.normalizedUrl,
    expectedCommitSha: options.expectedCommitSha,
    timeoutMs,
  });

  const mocksRes = await fetch(`${validatedWeb.normalizedUrl}/api/student/mocks`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  const mocksBody = await mocksRes.text();
  assertSafeOperationalResponse(mocksBody, 'GET /api/student/mocks');
  if (mocksRes.status !== 401) {
    throw new Error(
      `Expected unauthenticated GET /api/student/mocks to fail closed with 401, got ${mocksRes.status}`
    );
  }

  let workerReady: boolean | null = null;
  let workerMinimalPayloadClean: boolean | null = null;
  if (validatedWorker) {
    const workerHeaders: Record<string, string> = {};
    if (options.workerAuthBearerToken?.trim()) {
      workerHeaders.Authorization = `Bearer ${options.workerAuthBearerToken.trim()}`;
    }

    const wHealth = await fetch(`${validatedWorker.normalizedUrl}/health`, {
      headers: workerHeaders,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const wHealthText = await wHealth.text();
    validateMinimalWorkerProbePayload(wHealthText, 'worker /health', false);
    if (wHealth.status !== 200) {
      throw new Error(`Worker /health returned HTTP ${wHealth.status}`);
    }

    const wReady = await fetch(`${validatedWorker.normalizedUrl}/ready`, {
      headers: workerHeaders,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const wReadyText = await wReady.text();
    if (wReady.status !== 200) {
      assertSafeOperationalResponse(wReadyText, 'worker /ready');
      throw new Error(`Worker /ready returned HTTP ${wReady.status}`);
    }
    const wReadyJson = validateMinimalWorkerProbePayload(wReadyText, 'worker /ready', true);
    workerReady = wReadyJson.ready === true;
    workerMinimalPayloadClean = true;
  }

  let telemetryTestEventAccepted: boolean | null = null;
  if (validatedTelemetry) {
    const telRes = await fetch(validatedTelemetry.parsed.toString(), {
      method: 'POST',
      headers: buildTelemetryHeaders(options.telemetryBearerToken),
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        service: 'exam-portal',
        environment: 'staging',
        commitSha: options.expectedCommitSha ?? null,
        event: {
          timestamp: new Date().toISOString(),
          category: 'auth_failure',
          route: '/api/health',
          detail: 'Phase 5.5 controlled telemetry delivery smoke event',
        },
      }),
    });
    telemetryTestEventAccepted = telRes.ok;
    if (!telRes.ok) {
      throw new Error(`Controlled telemetry test delivery failed with HTTP ${telRes.status}`);
    }
  }

  return {
    passed: true,
    profile,
    evidenceLevel,
    commitShaMatched: webVerify.commitShaMatched,
    webBaseUrl: validatedWeb.normalizedUrl,
    executedAt: new Date().toISOString(),
    checks: {
      webCorePassed: true,
      unauthenticatedMocksStatus: mocksRes.status,
      zeroSensitiveLeakInPublicProbe: true,
      workerReady,
      workerMinimalPayloadClean,
      telemetryTestEventAccepted,
    },
  };
}
