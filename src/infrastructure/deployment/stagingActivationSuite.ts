import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildTelemetryHeaders } from '@/src/infrastructure/config/runtimeConfig';
import { verifyDeployedStagingEndpoints } from '@/src/infrastructure/deployment/stagingVerifier';

export interface StagingActivationValidationOptions {
  readonly webBaseUrl: string;
  readonly workerBaseUrl?: string;
  readonly workerAuthBearerToken?: string;
  readonly telemetryWebhookUrl?: string;
  readonly telemetryBearerToken?: string;
  readonly expectedCommitSha?: string;
  readonly approvedTargetsPath?: string;
  readonly allowLoopbackTestOnly?: boolean;
}

export interface StagingActivationValidationResult {
  readonly passed: boolean;
  readonly evidenceLevel: 'LOCAL_LOOPBACK_TEST' | 'LIVE_CLOUD_STAGING';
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

function assertNoSensitiveLeak(rawBody: string, contextLabel: string): void {
  if (/correct_option|service_role|eyJ[A-Za-z0-9_-]{8,}\.|postgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@/i.test(rawBody)) {
    throw new Error(`Sensitive payload leakage detected during ${contextLabel}.`);
  }
}

export async function runPhase55StagingActivationValidation(
  options: StagingActivationValidationOptions
): Promise<StagingActivationValidationResult> {
  const webBaseUrl = String(options.webBaseUrl || '').replace(/\/+$/, '');
  const parsedWebUrl = new URL(webBaseUrl);

  const policyPath =
    options.approvedTargetsPath ??
    path.join(process.cwd(), 'load-tests/config/approved-targets.json');
  const policy = JSON.parse(readFileSync(policyPath, 'utf8')) as ApprovedTargetsPolicy;

  const prodPatterns = (policy.protectedProductionPatterns ?? []).map((p) => new RegExp(p, 'i'));
  if (prodPatterns.some((re) => re.test(parsedWebUrl.hostname))) {
    throw new Error(
      `Refusing Phase 5.5 staging validation against protected production hostname: ${parsedWebUrl.hostname}`
    );
  }

  const isLoopback =
    parsedWebUrl.hostname === '127.0.0.1' ||
    parsedWebUrl.hostname === 'localhost' ||
    parsedWebUrl.hostname === '::1';

  const approvedOrigins = (policy.approvedStagingTargets ?? [])
    .map((entry) => entry.origin?.trim().replace(/\/+$/, ''))
    .filter((v): v is string => Boolean(v));
  const isApprovedRemoteStaging = approvedOrigins.includes(parsedWebUrl.origin);

  if (!isApprovedRemoteStaging) {
    if (!isLoopback || !options.allowLoopbackTestOnly) {
      throw new Error(
        `Staging origin '${parsedWebUrl.origin}' is blocked because approvedStagingTargets allowlist does not approve it (OD-TEST-02).`
      );
    }
  } else if (parsedWebUrl.protocol !== 'https:') {
    throw new Error(`Live cloud staging endpoint must use HTTPS (got '${parsedWebUrl.protocol}').`);
  }

  const evidenceLevel: 'LOCAL_LOOPBACK_TEST' | 'LIVE_CLOUD_STAGING' = isApprovedRemoteStaging
    ? 'LIVE_CLOUD_STAGING'
    : 'LOCAL_LOOPBACK_TEST';

  await verifyDeployedStagingEndpoints({
    baseUrl: webBaseUrl,
    expectedCommitSha: options.expectedCommitSha,
  });

  const mocksRes = await fetch(`${webBaseUrl}/api/student/mocks`);
  const mocksBody = await mocksRes.text();
  assertNoSensitiveLeak(mocksBody, 'GET /api/student/mocks');
  if (mocksRes.status !== 401) {
    throw new Error(
      `Expected unauthenticated GET /api/student/mocks to fail closed with 401, got ${mocksRes.status}`
    );
  }

  let workerReady: boolean | null = null;
  let workerMinimalPayloadClean: boolean | null = null;
  if (options.workerBaseUrl?.trim()) {
    const workerUrl = options.workerBaseUrl.trim().replace(/\/+$/, '');
    const workerHeaders: Record<string, string> = {};
    if (options.workerAuthBearerToken?.trim()) {
      workerHeaders.Authorization = `Bearer ${options.workerAuthBearerToken.trim()}`;
    }

    const wHealth = await fetch(`${workerUrl}/health`, { headers: workerHeaders });
    const wHealthText = await wHealth.text();
    assertNoSensitiveLeak(wHealthText, 'worker /health');
    if (wHealth.status !== 200) {
      throw new Error(`Worker /health returned HTTP ${wHealth.status}`);
    }
    const wHealthJson = JSON.parse(wHealthText) as Record<string, unknown>;
    if ('lastJobId' in wHealthJson || 'lastErrorDiagnostic' in wHealthJson) {
      throw new Error('Worker /health exposed disallowed operational diagnostic fields.');
    }

    const wReady = await fetch(`${workerUrl}/ready`, { headers: workerHeaders });
    const wReadyText = await wReady.text();
    assertNoSensitiveLeak(wReadyText, 'worker /ready');
    if (wReady.status !== 200) {
      throw new Error(`Worker /ready returned HTTP ${wReady.status}`);
    }
    const wReadyJson = JSON.parse(wReadyText) as Record<string, unknown>;
    workerReady = wReadyJson.ready === true;
    workerMinimalPayloadClean =
      !('lastJobId' in wReadyJson) && !('lastErrorDiagnostic' in wReadyJson);
  }

  let telemetryTestEventAccepted: boolean | null = null;
  if (options.telemetryWebhookUrl?.trim()) {
    const telUrl = new URL(options.telemetryWebhookUrl.trim());
    if (evidenceLevel === 'LIVE_CLOUD_STAGING' && telUrl.protocol !== 'https:') {
      throw new Error('Live staging telemetry webhook must use https://.');
    }
    const telRes = await fetch(telUrl.toString(), {
      method: 'POST',
      headers: buildTelemetryHeaders(options.telemetryBearerToken),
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
    evidenceLevel,
    webBaseUrl,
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
