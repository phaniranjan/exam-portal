import approvedTargetsConfig from '../config/approved-targets.json';

export type LoadProfileId =
  | 'smoke'
  | 'baseline_100'
  | 'mvp_acceptance_500'
  | 'growth_2000'
  | 'expansion_5000';

export type LoadTargetEnvironment = 'local' | 'ci_ephemeral' | 'staging';
export type NetworkTestMode = 'shared_nat_school' | 'distributed_clients';

export interface LoadProfileDefinition {
  readonly id: LoadProfileId;
  readonly label: string;
  readonly concurrentActiveTestTakers: number;
  readonly rampUpSeconds: number;
  readonly syncWindowSeconds: number;
  readonly submitBurstSeconds: number;
  readonly scopeStatus: 'phase_5_1_ready' | 'future_phase_9';
  readonly purpose: string;
}

export interface ScenarioVuAllocation {
  readonly profileId: LoadProfileId;
  readonly totalVus: number;
  readonly cbtVus: number;
  readonly practiceVus: number;
  readonly cbtStudentIndexStart: number;
  readonly cbtStudentIndexEnd: number;
  readonly practiceStudentIndexStart: number;
  readonly practiceStudentIndexEnd: number;
}

export const LOAD_PROFILES: Readonly<Record<LoadProfileId, LoadProfileDefinition>> = {
  smoke: {
    id: 'smoke',
    label: 'Bounded Load Smoke',
    concurrentActiveTestTakers: 10,
    rampUpSeconds: 5,
    syncWindowSeconds: 15,
    submitBurstSeconds: 5,
    scopeStatus: 'phase_5_1_ready',
    purpose: 'Deterministic CI/local route-and-harness smoke validation (8 CBT + 2 Practice = 10 VUs)',
  },
  baseline_100: {
    id: 'baseline_100',
    label: 'Profile 1 — Initial Baseline (100 Total VUs)',
    concurrentActiveTestTakers: 100,
    rampUpSeconds: 30,
    syncWindowSeconds: 90,
    submitBurstSeconds: 20,
    scopeStatus: 'phase_5_1_ready',
    purpose: 'Initial measured baseline (90 CBT + 10 Practice = 100 concurrent active test-takers)',
  },
  mvp_acceptance_500: {
    id: 'mvp_acceptance_500',
    label: 'Profile 2 — MVP 1.0 Acceptance (500 Total VUs)',
    concurrentActiveTestTakers: 500,
    rampUpSeconds: 60,
    syncWindowSeconds: 180,
    submitBurstSeconds: 30,
    scopeStatus: 'phase_5_1_ready',
    purpose: 'MVP 1.0 acceptance gate (450 CBT + 50 Practice = 500 concurrent active test-takers)',
  },
  growth_2000: {
    id: 'growth_2000',
    label: 'Profile 3 — Phase 9 Growth Validation (2,000 VUs)',
    concurrentActiveTestTakers: 2000,
    rampUpSeconds: 180,
    syncWindowSeconds: 300,
    submitBurstSeconds: 45,
    scopeStatus: 'future_phase_9',
    purpose: 'Future Phase 9 growth validation (out of Phase 5.1 execution scope)',
  },
  expansion_5000: {
    id: 'expansion_5000',
    label: 'Profile 4 — Phase 9 Expansion Validation (5,000+ VUs)',
    concurrentActiveTestTakers: 5000,
    rampUpSeconds: 300,
    syncWindowSeconds: 420,
    submitBurstSeconds: 60,
    scopeStatus: 'future_phase_9',
    purpose: 'Future Phase 9 expansion validation (out of Phase 5.1 execution scope)',
  },
};

const SCENARIO_SPLITS: Readonly<Record<'smoke' | 'baseline_100' | 'mvp_acceptance_500', { cbtVus: number; practiceVus: number }>> = {
  smoke: { cbtVus: 8, practiceVus: 2 },
  baseline_100: { cbtVus: 90, practiceVus: 10 },
  mvp_acceptance_500: { cbtVus: 450, practiceVus: 50 },
};

export function getScenarioVuAllocation(
  profileId: 'smoke' | 'baseline_100' | 'mvp_acceptance_500'
): ScenarioVuAllocation {
  const split = SCENARIO_SPLITS[profileId];
  const totalVus = LOAD_PROFILES[profileId].concurrentActiveTestTakers;
  if (split.cbtVus + split.practiceVus !== totalVus) {
    throw new Error(
      `Invalid VU budget for ${profileId}: ${split.cbtVus} + ${split.practiceVus} !== ${totalVus}`
    );
  }
  return {
    profileId,
    totalVus,
    cbtVus: split.cbtVus,
    practiceVus: split.practiceVus,
    cbtStudentIndexStart: 1,
    cbtStudentIndexEnd: split.cbtVus,
    practiceStudentIndexStart: split.cbtVus + 1,
    practiceStudentIndexEnd: totalVus,
  };
}

export interface MvpPerformanceTargets {
  readonly dashboardApiP95Ms: number;
  readonly firstQuestionAvailabilityP95Ms: number;
  readonly inTestNavigationP95Ms: number;
  readonly maxQuestionPayloadBytes: number;
  readonly maxAcknowledgedResponseLoss: number;
  readonly maxDuplicateEvaluations: number;
}

/**
 * Authoritative MVP 1.0 targets from docs/TEST_STRATEGY.md Section 3.1.
 * Do not modify thresholds here without updating TEST_STRATEGY.md and PRD NFRs.
 */
export const MVP_PERFORMANCE_TARGETS: MvpPerformanceTargets = {
  dashboardApiP95Ms: 500,
  firstQuestionAvailabilityP95Ms: 2000,
  inTestNavigationP95Ms: 200,
  maxQuestionPayloadBytes: 1_048_576,
  maxAcknowledgedResponseLoss: 0,
  maxDuplicateEvaluations: 0,
};

export const CI_BOUNDED_MAX_VUS = 500;
export const CI_BOUNDED_MAX_DURATION_SECONDS = 900;

interface ApprovedTargetsShape {
  readonly approvedLocalOrigins: readonly string[];
  readonly approvedStagingTargets: readonly { readonly origin: string }[];
  readonly protectedProductionPatterns: readonly string[];
}

const TARGET_POLICY = approvedTargetsConfig as ApprovedTargetsShape;

const FORBIDDEN_PROD_HOST_PATTERNS = TARGET_POLICY.protectedProductionPatterns.map(
  (pattern) => new RegExp(pattern, 'i')
);

export interface NonProductionTargetInput {
  readonly targetUrl: string;
  readonly targetEnv: LoadTargetEnvironment;
  readonly allowStagingRun?: boolean;
  readonly stagingAllowlistOverride?: readonly string[];
  readonly localAllowlistOverride?: readonly string[];
}

export interface ValidatedNonProductionTarget {
  readonly normalizedUrl: string;
  readonly origin: string;
  readonly targetEnv: LoadTargetEnvironment;
}

export function buildTargetOrigin(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Load target URL must use http or https protocol (received ${parsed.protocol}).`);
  }
  return parsed.origin;
}

export function assertNonProductionTarget(
  input: NonProductionTargetInput
): ValidatedNonProductionTarget {
  const rawEnv = String(input.targetEnv ?? '').trim().toLowerCase();
  if (rawEnv === 'production' || rawEnv === 'prod') {
    throw new Error('Load tests are strictly prohibited from targeting production environments.');
  }
  if (rawEnv !== 'local' && rawEnv !== 'ci_ephemeral' && rawEnv !== 'staging') {
    throw new Error(
      `Unsupported targetEnv "${String(input.targetEnv)}". Expected local, ci_ephemeral, or staging.`
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(input.targetUrl.trim());
  } catch {
    throw new Error(`Invalid load-test targetUrl "${input.targetUrl}".`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Load target URL must use http or https (received ${parsed.protocol}).`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Load target URL must never contain embedded credentials.');
  }
  if (FORBIDDEN_PROD_HOST_PATTERNS.some((pattern) => pattern.test(parsed.hostname))) {
    throw new Error(
      `Load target hostname "${parsed.hostname}" matches a protected production domain pattern.`
    );
  }

  if (rawEnv === 'staging') {
    if (!input.allowStagingRun) {
      throw new Error(
        'Staging load tests require explicit allowStagingRun=true confirmation after OD-TEST-02 approval.'
      );
    }
    const configuredOrigins = new Set<string>(
      [
        ...TARGET_POLICY.approvedStagingTargets.map((t) => t.origin),
        ...(input.stagingAllowlistOverride ?? []),
      ].map((o) => o.trim().replace(/\/+$/, ''))
    );
    if (!configuredOrigins.has(parsed.origin)) {
      throw new Error(
        `Staging origin "${parsed.origin}" is not in the approved staging targets allowlist (load-tests/config/approved-targets.json).`
      );
    }
  }

  if (rawEnv === 'local' || rawEnv === 'ci_ephemeral') {
    const allowedLocals =
      input.localAllowlistOverride && input.localAllowlistOverride.length > 0
        ? input.localAllowlistOverride
        : TARGET_POLICY.approvedLocalOrigins;
    if (!allowedLocals.includes(parsed.origin)) {
      throw new Error(
        `targetEnv="${rawEnv}" only permits approved loopback origins (${allowedLocals.join(', ')}), received "${parsed.origin}".`
      );
    }
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return {
    normalizedUrl: `${parsed.origin}${normalizedPath}`,
    origin: parsed.origin,
    targetEnv: rawEnv,
  };
}

export function assertBoundedCiRun(input: {
  readonly profileId: LoadProfileId;
  readonly maxVus: number;
  readonly durationSeconds: number;
}): void {
  const profile = LOAD_PROFILES[input.profileId];
  if (profile.scopeStatus !== 'phase_5_1_ready') {
    throw new Error(
      `Profile "${input.profileId}" is reserved for future Phase 9 scaling and cannot run in Phase 5.1.`
    );
  }
  if (!Number.isInteger(input.maxVus) || input.maxVus < 1 || input.maxVus > CI_BOUNDED_MAX_VUS) {
    throw new Error(
      `CI load runs must stay bounded between 1 and ${CI_BOUNDED_MAX_VUS} VUs (received ${input.maxVus}).`
    );
  }
  if (!Number.isInteger(input.durationSeconds) ||
    input.durationSeconds < 5 ||
    input.durationSeconds > CI_BOUNDED_MAX_DURATION_SECONDS
  ) {
    throw new Error(
      `CI load run duration must stay between 5 and ${CI_BOUNDED_MAX_DURATION_SECONDS} seconds (received ${input.durationSeconds}).`
    );
  }
}

export const OPEN_STAGING_BLOCKER_IDS = [
  'OD-ARCH-01',
  'OD-TEST-01',
  'OD-TEST-02',
  'OD-PRD-01',
] as const;

/**
 * Validates that a run identifier is URL/SQL-safe and keeps `load_s_<runId>_0001` within
 * PostgreSQL's 32-char username limit (`student_credentials.username` check constraint).
 */
export function validateLoadRunId(rawRunId: string): string {
  const trimmed = typeof rawRunId === 'string' ? rawRunId.trim() : '';
  if (
    !/^[a-z0-9][a-z0-9_-]{1,18}[a-z0-9]$/.test(trimmed) ||
    /(__|--)/.test(trimmed)
  ) {
    throw new Error(
      `Invalid runId "${String(rawRunId)}": expected 3-20 lowercase [a-z0-9_-] chars without repeated separators.`
    );
  }
  return trimmed;
}

export interface StagingExecutionReadinessResult {
  readonly ready: boolean;
  readonly status: 'READY' | 'BLOCKED';
  readonly blockers: readonly string[];
  readonly targetOrigin: string;
  readonly targetEnv: LoadTargetEnvironment;
  readonly reason: string;
}

export function evaluateStagingExecutionReadiness(input: {
  readonly targetUrl: string;
  readonly targetEnv: LoadTargetEnvironment;
  readonly allowStagingRun?: boolean;
  readonly stagingAllowlistOverride?: readonly string[];
  readonly localAllowlistOverride?: readonly string[];
  readonly openDecisionsApproved?: boolean;
}): StagingExecutionReadinessResult {
  const rawEnv = String(input.targetEnv ?? '').trim().toLowerCase();
  if (rawEnv === 'production' || rawEnv === 'prod') {
    throw new Error('Load tests are strictly prohibited from targeting production environments.');
  }
  if (rawEnv !== 'local' && rawEnv !== 'ci_ephemeral' && rawEnv !== 'staging') {
    throw new Error(`Unsupported targetEnv "${String(input.targetEnv)}".`);
  }

  const parsed = new URL(input.targetUrl.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Load target URL must use http or https (received ${parsed.protocol}).`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Load target URL must never contain embedded credentials.');
  }
  if (FORBIDDEN_PROD_HOST_PATTERNS.some((pattern) => pattern.test(parsed.hostname))) {
    throw new Error(
      `Load target hostname "${parsed.hostname}" matches a protected production domain pattern.`
    );
  }

  if (rawEnv === 'staging') {
    const approvedStaging = [
      ...TARGET_POLICY.approvedStagingTargets.map((t) => t.origin),
      ...(input.stagingAllowlistOverride ?? []),
    ]
      .map((o) => o.trim().replace(/\/+$/, ''))
      .filter(Boolean);

    const blockers: string[] = [];
    if (!input.allowStagingRun) {
      blockers.push('ALLOW_STAGING_CONFIRMATION_REQUIRED');
    }
    if (!approvedStaging.includes(parsed.origin)) {
      blockers.push('OD-TEST-02');
    }
    if (!input.openDecisionsApproved && TARGET_POLICY.approvedStagingTargets.length === 0) {
      for (const id of OPEN_STAGING_BLOCKER_IDS) {
        if (!blockers.includes(id)) blockers.push(id);
      }
    }

    if (blockers.length > 0) {
      return {
        ready: false,
        status: 'BLOCKED',
        blockers,
        targetOrigin: parsed.origin,
        targetEnv: rawEnv,
        reason: `Staging execution blocked pending ${blockers.join(', ')} (approvedStagingTargets empty or unapproved origin).`,
      };
    }

    return {
      ready: true,
      status: 'READY',
      blockers: [],
      targetOrigin: parsed.origin,
      targetEnv: rawEnv,
      reason: 'Approved non-production staging target ready.',
    };
  }

  const allowedLocals =
    input.localAllowlistOverride && input.localAllowlistOverride.length > 0
      ? input.localAllowlistOverride
      : TARGET_POLICY.approvedLocalOrigins;
  if (!allowedLocals.includes(parsed.origin)) {
    throw new Error(
      `targetEnv="${rawEnv}" only permits approved loopback origins (${allowedLocals.join(', ')}), received "${parsed.origin}".`
    );
  }

  return {
    ready: true,
    status: 'READY',
    blockers: [],
    targetOrigin: parsed.origin,
    targetEnv: rawEnv,
    reason: 'Approved loopback execution target ready.',
  };
}

export type Phase5ReadyProfileId = 'smoke' | 'baseline_100' | 'mvp_acceptance_500';

export interface LoadStageSchedule {
  readonly profileId: Phase5ReadyProfileId;
  readonly rampUpSeconds: number;
  readonly steadyStateSeconds: number;
  readonly rampDownSeconds: number;
  readonly totalDurationSeconds: number;
  readonly perRequestTimeoutMs: number;
  readonly maxRunTimeoutMs: number;
}

export function buildLoadStageSchedule(
  profileId: Phase5ReadyProfileId,
  overrides?: {
    readonly durationSeconds?: number;
    readonly perRequestTimeoutMs?: number;
  }
): LoadStageSchedule {
  const profile = LOAD_PROFILES[profileId];
  if (profile.scopeStatus !== 'phase_5_1_ready') {
    throw new Error(`Profile "${profileId}" is reserved for future Phase 9 scaling.`);
  }
  const profileTotalSeconds =
    profile.rampUpSeconds + profile.syncWindowSeconds + profile.submitBurstSeconds;
  const totalDurationSeconds = Math.max(
    5,
    Math.min(900, Math.floor(overrides?.durationSeconds ?? profileTotalSeconds))
  );
  const rampUpSeconds = Math.max(1, Math.floor(totalDurationSeconds * 0.15));
  const rampDownSeconds = Math.max(1, Math.floor(totalDurationSeconds * 0.15));
  const steadyStateSeconds = Math.max(1, totalDurationSeconds - rampUpSeconds - rampDownSeconds);
  const perRequestTimeoutMs = Math.max(
    1000,
    Math.min(60_000, Math.floor(overrides?.perRequestTimeoutMs ?? 10_000))
  );
  return {
    profileId,
    rampUpSeconds,
    steadyStateSeconds,
    rampDownSeconds,
    totalDurationSeconds,
    perRequestTimeoutMs,
    maxRunTimeoutMs: (totalDurationSeconds + 60) * 1000,
  };
}
