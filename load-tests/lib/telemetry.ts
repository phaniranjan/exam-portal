import type { SyntheticCleanupStatus } from './fixtures';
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

export type SloCheckStatus = 'PASS' | 'FAIL' | 'UNMEASURED' | 'BLOCKED';

export interface HttpStatusBreakdown {
  readonly status2xx: number;
  readonly status401: number;
  readonly status403: number;
  readonly status409: number;
  readonly status422: number;
  readonly status429: number;
  readonly status5xx: number;
  readonly statusOther: number;
}

export interface PgTelemetrySummary {
  readonly activeConnections: number | null;
  readonly longRunningQueries: number | null;
  readonly lockWaits: number | null;
  readonly poolNumBackends?: number | null;
  readonly xactRollbacks?: number | null;
  readonly deadlocks?: number | null;
  readonly duplicateActiveAttempts: number | null;
  readonly duplicateEvaluations: number | null;
  readonly duplicateActivePracticeSessions: number | null;
  readonly activeAuthSessions?: number | null;
  readonly pgStatStatementsStatus?: 'AVAILABLE' | 'UNMEASURED';
  readonly databaseErrors?: readonly string[];
}

export interface InfraVsAppLatencyBreakdown {
  readonly appRouteP95Ms?: number;
  readonly transportOverheadP95Ms?: number;
}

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
  readonly overallStatus:
    | 'PASS'
    | 'FAIL'
    | 'PARTIAL_UNMEASURED'
    | 'BLOCKED'
    | 'NOT_EXECUTED'
    | 'CANCELLED'
    | 'CLEANUP_FAILED';
  readonly blockedReason?: string;
  readonly openDecisionBlockers?: readonly string[];
  readonly cancelled?: boolean;
  readonly cleanupVerified?: boolean;
  readonly cleanupStatus?: SyntheticCleanupStatus;
  readonly environmentModeLabel?: string;
  readonly requestsPerSecond?: number;
  readonly timeoutCount?: number;
  readonly authFailureCount?: number;
  readonly syncRetriesTotal?: number;
  readonly httpStatusCounts?: HttpStatusBreakdown;
  readonly infraVsAppLatency?: InfraVsAppLatencyBreakdown;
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
  readonly blockedReason?: string;
  readonly openDecisionBlockers?: readonly string[];
  readonly cancelled?: boolean;
  readonly cleanupVerified?: boolean;
  readonly cleanupStatus?: SyntheticCleanupStatus;
  readonly environmentModeLabel?: string;
  readonly executionError?: string | null;
  readonly httpStatusCounts?: Partial<HttpStatusBreakdown>;
  readonly requestsPerSecond?: number;
  readonly timeoutCount?: number;
  readonly authFailureCount?: number;
  readonly syncRetriesTotal?: number;
  readonly infraVsAppLatency?: InfraVsAppLatencyBreakdown;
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

  const isBlocked = !input.executed && Boolean(input.blockedReason);
  const blockedNote = input.blockedReason;

  const checks: LoadSloEvaluation['checks'] = isBlocked
    ? {
        dashboardApiLatency: {
          status: 'BLOCKED',
          targetLabel: `p95 < ${MVP_PERFORMANCE_TARGETS.dashboardApiP95Ms} ms`,
          measuredLabel: 'Blocked',
          note: blockedNote,
        },
        firstQuestionAvailability: {
          status: 'BLOCKED',
          targetLabel: `p95 < ${MVP_PERFORMANCE_TARGETS.firstQuestionAvailabilityP95Ms} ms`,
          measuredLabel: 'Blocked',
          note: blockedNote,
        },
        inTestQuestionNavigation: {
          status: 'BLOCKED',
          targetLabel: `p95 < ${MVP_PERFORMANCE_TARGETS.inTestNavigationP95Ms} ms`,
          measuredLabel: 'Blocked',
          note: blockedNote,
        },
        compressedQuestionPayload: {
          status: 'BLOCKED',
          targetLabel: `< ${MVP_PERFORMANCE_TARGETS.maxQuestionPayloadBytes} bytes`,
          measuredLabel: 'Blocked',
          note: blockedNote,
        },
        acknowledgedResponseLoss: {
          status: 'BLOCKED',
          targetLabel: `<= ${MVP_PERFORMANCE_TARGETS.maxAcknowledgedResponseLoss}`,
          measuredLabel: 'Blocked',
          note: blockedNote,
        },
        duplicateEvaluations: {
          status: 'BLOCKED',
          targetLabel: `<= ${MVP_PERFORMANCE_TARGETS.maxDuplicateEvaluations}`,
          measuredLabel: 'Blocked',
          note: blockedNote,
        },
      }
    : {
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
                  input.compressedQuestionPayloadBytes <
                  MVP_PERFORMANCE_TARGETS.maxQuestionPayloadBytes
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
                  input.acknowledgedResponseLoss <=
                    MVP_PERFORMANCE_TARGETS.maxAcknowledgedResponseLoss &&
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
  if (isBlocked) {
    overallStatus = 'BLOCKED';
  } else if (
    input.cleanupStatus === 'FAILED' ||
    (input.cleanupStatus !== 'NOT_REQUIRED' &&
      input.cleanupStatus !== 'REQUIRES_DB_RESET' &&
      input.cleanupVerified === false)
  ) {
    overallStatus = 'CLEANUP_FAILED';
  } else if (input.cancelled) {
    overallStatus = 'CANCELLED';
  } else if (!input.executed) {
    overallStatus = input.executionError ? 'FAIL' : 'NOT_EXECUTED';
  } else if (input.executionError) {
    overallStatus = 'FAIL';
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

  const normalizedStatuses: HttpStatusBreakdown | undefined = input.httpStatusCounts
    ? {
        status2xx: input.httpStatusCounts.status2xx ?? 0,
        status401: input.httpStatusCounts.status401 ?? 0,
        status403: input.httpStatusCounts.status403 ?? 0,
        status409: input.httpStatusCounts.status409 ?? 0,
        status422: input.httpStatusCounts.status422 ?? 0,
        status429: input.httpStatusCounts.status429 ?? 0,
        status5xx: input.httpStatusCounts.status5xx ?? 0,
        statusOther: input.httpStatusCounts.statusOther ?? 0,
      }
    : undefined;

  return {
    profileId: input.profileId,
    targetEnv: input.targetEnv,
    executed: input.executed,
    overallStatus,
    ...(input.blockedReason ? { blockedReason: input.blockedReason } : {}),
    ...(input.openDecisionBlockers ? { openDecisionBlockers: [...input.openDecisionBlockers] } : {}),
    ...(input.cancelled !== undefined ? { cancelled: input.cancelled } : {}),
    ...(input.cleanupVerified !== undefined ? { cleanupVerified: input.cleanupVerified } : {}),
    ...(input.cleanupStatus ? { cleanupStatus: input.cleanupStatus } : {}),
    ...(input.environmentModeLabel ? { environmentModeLabel: input.environmentModeLabel } : {}),
    ...(input.requestsPerSecond !== undefined ? { requestsPerSecond: input.requestsPerSecond } : {}),
    ...(input.timeoutCount !== undefined ? { timeoutCount: input.timeoutCount } : {}),
    ...(input.authFailureCount !== undefined ? { authFailureCount: input.authFailureCount } : {}),
    ...(input.syncRetriesTotal !== undefined ? { syncRetriesTotal: input.syncRetriesTotal } : {}),
    ...(normalizedStatuses ? { httpStatusCounts: normalizedStatuses } : {}),
    ...(input.infraVsAppLatency ? { infraVsAppLatency: input.infraVsAppLatency } : {}),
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
  readonly runId?: string;
  readonly operator?: string;
  readonly triggerSource?: string;
  readonly environmentNotes?: readonly string[];
  readonly openDecisionBlockers: readonly string[];
  readonly pgTelemetrySummary?: PgTelemetrySummary;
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
    ...(report.environmentModeLabel
      ? [`- **Execution Mode:** \`${report.environmentModeLabel}\``]
      : []),
    ...(input.runId ? [`- **Run ID:** \`${input.runId}\``] : []),
    ...(input.operator ? [`- **Operator:** \`${input.operator}\``] : []),
    ...(input.triggerSource ? [`- **Trigger Source:** \`${input.triggerSource}\``] : []),
    ...(report.blockedReason ? [`- **Blocked Reason:** ${report.blockedReason}`] : []),
    ...(report.cancelled !== undefined ? [`- **Cancelled:** \`${report.cancelled}\``] : []),
    ...(report.cleanupStatus ? [`- **Cleanup Status:** \`${report.cleanupStatus}\``] : []),
    ...(report.cleanupVerified !== undefined
      ? [`- **Cleanup Verified:** \`${report.cleanupVerified}\``]
      : []),
    ...(report.requestsPerSecond !== undefined
      ? [
          `- **Throughput / Reliability:** rps=\`${report.requestsPerSecond}\`, timeouts=\`${report.timeoutCount ?? 0}\`, authFailures=\`${report.authFailureCount ?? 0}\`, syncRetries=\`${report.syncRetriesTotal ?? 0}\``,
        ]
      : []),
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
    '## HTTP Status Breakdown',
    '',
    report.httpStatusCounts
      ? `\`2xx=${report.httpStatusCounts.status2xx}\`, \`401=${report.httpStatusCounts.status401}\`, \`403=${report.httpStatusCounts.status403}\`, \`409=${report.httpStatusCounts.status409}\`, \`422=${report.httpStatusCounts.status422}\`, \`429=${report.httpStatusCounts.status429}\`, \`5xx=${report.httpStatusCounts.status5xx}\`, \`other=${report.httpStatusCounts.statusOther}\``
      : '- No HTTP requests executed in this run (`UNMEASURED` / `BLOCKED`).',
    '',
    '## PostgreSQL Telemetry Summary',
    '',
    input.pgTelemetrySummary
      ? `activeConnections=\`${input.pgTelemetrySummary.activeConnections ?? 'UNMEASURED'}\`, longRunningQueries=\`${input.pgTelemetrySummary.longRunningQueries ?? 'UNMEASURED'}\`, lockWaits=\`${input.pgTelemetrySummary.lockWaits ?? 'UNMEASURED'}\`, poolBackends=\`${input.pgTelemetrySummary.poolNumBackends ?? 'UNMEASURED'}\`, deadlocks=\`${input.pgTelemetrySummary.deadlocks ?? 'UNMEASURED'}\`, duplicateActiveAttempts=\`${input.pgTelemetrySummary.duplicateActiveAttempts ?? 'UNMEASURED'}\`, duplicateEvaluations=\`${input.pgTelemetrySummary.duplicateEvaluations ?? 'UNMEASURED'}\`, duplicateActivePracticeSessions=\`${input.pgTelemetrySummary.duplicateActivePracticeSessions ?? 'UNMEASURED'}\`, activeAuthSessions=\`${input.pgTelemetrySummary.activeAuthSessions ?? 'UNMEASURED'}\`, pg_stat_statements=\`${input.pgTelemetrySummary.pgStatStatementsStatus ?? 'UNMEASURED'}\`, dbErrors=\`${input.pgTelemetrySummary.databaseErrors?.length ?? 0}\``
      : '- PostgreSQL telemetry probes were not connected (`UNMEASURED`).',
    '',
    '## Environment Limitations & Notes',
    ...(input.environmentNotes ?? ['None recorded.']).map((n) => `- ${n}`),
    '',
    '## Open Decisions / Unresolved Blockers',
    ...(input.openDecisionBlockers.length > 0
      ? input.openDecisionBlockers.map((d) => `- ${d}`)
      : ['- None']),
  ];

  return lines.join('\n');
}
