import {
  MVP_PERFORMANCE_TARGETS,
  type LoadProfileId,
  type LoadTargetEnvironment,
} from './profiles';

export interface PercentileStats {
  readonly count: number;
  readonly minMs: number;
  readonly meanMs: number;
  readonly p50Ms: number;
  readonly p90Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly maxMs: number;
}

export type SloCheckStatus = 'PASS' | 'FAIL' | 'UNMEASURED';

export interface SloCheckResult {
  readonly status: SloCheckStatus;
  readonly targetLabel: string;
  readonly measuredLabel: string;
  readonly note?: string;
}

export interface LoadSloEvaluation {
  readonly profileId: LoadProfileId;
  readonly targetEnv: LoadTargetEnvironment;
  readonly executed: boolean;
  readonly overallStatus: 'PASS' | 'FAIL' | 'PARTIAL_UNMEASURED' | 'NOT_EXECUTED';
  readonly latencyStats: {
    readonly dashboardApi: PercentileStats;
    readonly firstQuestionAvailability: PercentileStats;
    readonly inTestNavigation: PercentileStats;
    readonly attemptSyncApi?: PercentileStats;
    readonly submitApi?: PercentileStats;
    readonly practiceApi?: PercentileStats;
  };
  readonly checks: {
    readonly dashboardApiLatency: SloCheckResult;
    readonly firstQuestionAvailability: SloCheckResult;
    readonly inTestQuestionNavigation: SloCheckResult;
    readonly compressedQuestionPayload: SloCheckResult;
    readonly acknowledgedResponseLoss: SloCheckResult;
    readonly duplicateEvaluations: SloCheckResult;
  };
}

function percentileNearestRank(sortedAsc: readonly number[], percentile: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * sortedAsc.length) - 1)
  );
  return Number(sortedAsc[idx]!.toFixed(2));
}

export function aggregateLatencySamples(samplesMs: readonly number[]): PercentileStats {
  const valid = samplesMs
    .filter((v) => Number.isFinite(v) && v >= 0)
    .slice()
    .sort((a, b) => a - b);

  if (valid.length === 0) {
    return {
      count: 0,
      minMs: 0,
      meanMs: 0,
      p50Ms: 0,
      p90Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      maxMs: 0,
    };
  }

  const total = valid.reduce((acc, n) => acc + n, 0);
  return {
    count: valid.length,
    minMs: Number(valid[0]!.toFixed(2)),
    meanMs: Number((total / valid.length).toFixed(2)),
    p50Ms: percentileNearestRank(valid, 50),
    p90Ms: percentileNearestRank(valid, 90),
    p95Ms: percentileNearestRank(valid, 95),
    p99Ms: percentileNearestRank(valid, 99),
    maxMs: Number(valid[valid.length - 1]!.toFixed(2)),
  };
}

function evaluateLatencyThreshold(
  stats: PercentileStats,
  targetP95Ms: number,
  unmeasuredNote: string
): SloCheckResult {
  if (stats.count === 0) {
    return {
      status: 'UNMEASURED',
      targetLabel: `p95 < ${targetP95Ms} ms`,
      measuredLabel: '0 samples',
      note: unmeasuredNote,
    };
  }
  return {
    status: stats.p95Ms < targetP95Ms ? 'PASS' : 'FAIL',
    targetLabel: `p95 < ${targetP95Ms} ms`,
    measuredLabel: `p95=${stats.p95Ms} ms (p50=${stats.p50Ms}, p90=${stats.p90Ms}, p99=${stats.p99Ms}, n=${stats.count})`,
  };
}

export function evaluateSloCompliance(input: {
  readonly profileId: LoadProfileId;
  readonly targetEnv: LoadTargetEnvironment;
  readonly executed: boolean;
  readonly dashboardApiLatenciesMs: readonly number[];
  readonly firstQuestionLatenciesMs: readonly number[];
  readonly inTestNavigationLatenciesMs: readonly number[];
  readonly syncApiLatenciesMs?: readonly number[];
  readonly submitApiLatenciesMs?: readonly number[];
  readonly practiceApiLatenciesMs?: readonly number[];
  readonly compressedQuestionPayloadBytes: number | null;
  readonly acknowledgedResponseLoss: number | null;
  readonly unacknowledgedSyncRequests?: number | null;
  readonly duplicateEvaluations: number | null;
}): LoadSloEvaluation {
  const dashboardStats = aggregateLatencySamples(input.dashboardApiLatenciesMs);
  const firstQuestionStats = aggregateLatencySamples(input.firstQuestionLatenciesMs);
  const navigationStats = aggregateLatencySamples(input.inTestNavigationLatenciesMs);
  const syncStats = input.syncApiLatenciesMs
    ? aggregateLatencySamples(input.syncApiLatenciesMs)
    : undefined;
  const submitStats = input.submitApiLatenciesMs
    ? aggregateLatencySamples(input.submitApiLatenciesMs)
    : undefined;
  const practiceStats = input.practiceApiLatenciesMs
    ? aggregateLatencySamples(input.practiceApiLatenciesMs)
    : undefined;

  const checks: LoadSloEvaluation['checks'] = {
    dashboardApiLatency: evaluateLatencyThreshold(
      dashboardStats,
      MVP_PERFORMANCE_TARGETS.dashboardApiP95Ms,
      'Dashboard endpoint was not sampled in this run.'
    ),
    firstQuestionAvailability: evaluateLatencyThreshold(
      firstQuestionStats,
      MVP_PERFORMANCE_TARGETS.firstQuestionAvailabilityP95Ms,
      'First-question availability was not sampled in this run.'
    ),
    inTestQuestionNavigation: evaluateLatencyThreshold(
      navigationStats,
      MVP_PERFORMANCE_TARGETS.inTestNavigationP95Ms,
      'Client-side UI navigation requires Playwright/browser instrumentation.'
    ),
    compressedQuestionPayload:
      input.compressedQuestionPayloadBytes === null
        ? {
            status: 'UNMEASURED',
            targetLabel: `< ${MVP_PERFORMANCE_TARGETS.maxQuestionPayloadBytes} bytes`,
            measuredLabel: 'Unmeasured',
          }
        : {
            status:
              input.compressedQuestionPayloadBytes < MVP_PERFORMANCE_TARGETS.maxQuestionPayloadBytes
                ? 'PASS'
                : 'FAIL',
            targetLabel: `< ${MVP_PERFORMANCE_TARGETS.maxQuestionPayloadBytes} bytes`,
            measuredLabel: `${input.compressedQuestionPayloadBytes} bytes gzip`,
          },
    acknowledgedResponseLoss:
      input.acknowledgedResponseLoss === null
        ? {
            status: 'UNMEASURED',
            targetLabel: `<= ${MVP_PERFORMANCE_TARGETS.maxAcknowledgedResponseLoss}`,
            measuredLabel: 'Unmeasured',
          }
        : {
            status:
              input.acknowledgedResponseLoss <= MVP_PERFORMANCE_TARGETS.maxAcknowledgedResponseLoss &&
              (input.unacknowledgedSyncRequests ?? 0) === 0
                ? 'PASS'
                : 'FAIL',
            targetLabel: `<= ${MVP_PERFORMANCE_TARGETS.maxAcknowledgedResponseLoss} loss, 0 unacknowledged syncs`,
            measuredLabel: `loss=${input.acknowledgedResponseLoss}, unacknowledged=${input.unacknowledgedSyncRequests ?? 0}`,
          },
    duplicateEvaluations:
      input.duplicateEvaluations === null
        ? {
            status: 'UNMEASURED',
            targetLabel: `<= ${MVP_PERFORMANCE_TARGETS.maxDuplicateEvaluations}`,
            measuredLabel: 'Unmeasured',
          }
        : {
            status:
              input.duplicateEvaluations <= MVP_PERFORMANCE_TARGETS.maxDuplicateEvaluations
                ? 'PASS'
                : 'FAIL',
            targetLabel: `<= ${MVP_PERFORMANCE_TARGETS.maxDuplicateEvaluations}`,
            measuredLabel: `${input.duplicateEvaluations}`,
          },
  };

  let overallStatus: LoadSloEvaluation['overallStatus'];
  if (!input.executed) {
    overallStatus = 'NOT_EXECUTED';
  } else {
    const statuses = Object.values(checks).map((c) => c.status);
    if (statuses.includes('FAIL')) {
      overallStatus = 'FAIL';
    } else if (statuses.includes('UNMEASURED')) {
      overallStatus = 'PARTIAL_UNMEASURED';
    } else {
      overallStatus = 'PASS';
    }
  }

  return {
    profileId: input.profileId,
    targetEnv: input.targetEnv,
    executed: input.executed,
    overallStatus,
    latencyStats: {
      dashboardApi: dashboardStats,
      firstQuestionAvailability: firstQuestionStats,
      inTestNavigation: navigationStats,
      ...(syncStats ? { attemptSyncApi: syncStats } : {}),
      ...(submitStats ? { submitApi: submitStats } : {}),
      ...(practiceStats ? { practiceApi: practiceStats } : {}),
    },
    checks,
  };
}

export function formatLoadReportMarkdown(input: {
  readonly report: LoadSloEvaluation;
  readonly gitSha: string;
  readonly runner: string;
  readonly environmentNotes: readonly string[];
  readonly openDecisionBlockers: readonly string[];
}): string {
  const { report } = input;
  const rows = [
    ['Dashboard API Latency', report.checks.dashboardApiLatency],
    ['First Question Availability', report.checks.firstQuestionAvailability],
    ['In-Test Question Navigation', report.checks.inTestQuestionNavigation],
    ['Compressed Question Payload', report.checks.compressedQuestionPayload],
    ['Acknowledged Response Loss', report.checks.acknowledgedResponseLoss],
    ['Duplicate Evaluations', report.checks.duplicateEvaluations],
  ] as const;

  const lines = [
    `# Load Test Evaluation Report (${report.profileId})`,
    '',
    `- **Overall Status:** \`${report.overallStatus}\``,
    `- **Executed:** \`${report.executed}\``,
    `- **Target Environment:** \`${report.targetEnv}\``,
    `- **Git SHA:** \`${input.gitSha}\``,
    `- **Runner:** \`${input.runner}\``,
    '',
    '## MVP Performance Thresholds',
    '',
    '| Metric | Target | Measured | Status | Note |',
    '| :--- | :--- | :--- | :--- | :--- |',
    ...rows.map(
      ([label, res]) =>
        `| ${label} | ${res.targetLabel} | ${res.measuredLabel} | **${res.status}** | ${res.note ?? ''} |`
    ),
    '',
    '## Environment Limitations & Notes',
    ...input.environmentNotes.map((n) => `- ${n}`),
    '',
    '## Open Decisions / Unresolved Blockers',
    ...input.openDecisionBlockers.map((d) => `- ${d}`),
  ];

  return lines.join('\n');
}
