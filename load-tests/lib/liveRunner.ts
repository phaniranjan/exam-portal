import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseRunLockHandle, PostgresDatabaseAdapter } from './adapters';
import {
  assertLoadArtifactSafe,
  buildSyntheticCleanupSql,
  buildSyntheticCleanupVerificationSql,
  buildSyntheticPaperFixture,
  buildSyntheticSeedSql,
  buildSyntheticStudentCohort,
  evaluateCleanupVerification,
  redactSensitiveLoadTestValues,
  type SyntheticCleanupStatus,
  type SyntheticCleanupVerificationCounts,
  type SyntheticCleanupVerificationResult,
  type SyntheticRunManifest,
} from './fixtures';
import {
  LOAD_PROFILES,
  buildLoadStageSchedule,
  evaluateStagingExecutionReadiness,
  getScenarioVuAllocation,
  validateLoadRunId,
  type LoadStageSchedule,
  type LoadTargetEnvironment,
  type NetworkTestMode,
  type Phase5ReadyProfileId,
} from './profiles';
import {
  runConcurrentCbtLoadSimulation,
  type ConcurrentSimulationReport,
  type RouteHttpExecutor,
} from './smokeRunner';
import {
  evaluateSloCompliance,
  formatLoadReportMarkdown,
  type LoadSloEvaluation,
  type PgTelemetrySummary,
} from './telemetry';

export class PartialSeedFailureError extends Error {
  readonly partialManifest: SyntheticRunManifest;

  constructor(message: string, partialManifest: SyntheticRunManifest) {
    super(message);
    this.name = 'PartialSeedFailureError';
    this.partialManifest = partialManifest;
  }
}

export interface LiveRunLifecycleContext {
  readonly runId: string;
  readonly targetOrigin: string;
  readonly targetEnv: LoadTargetEnvironment;
  readonly manifest: SyntheticRunManifest;
  readonly seedSql: string;
  readonly cleanupSql: string;
  readonly cleanupVerificationSql: string;
}

export interface LiveRunLifecycleHooks {
  readonly verifyDatabaseIsolation?: () => Promise<{ readonly databaseName: string; readonly pgVersion: string }>;
  readonly acquireRunOwnershipLock?: (
    runId: string
  ) => Promise<DatabaseRunLockHandle | { readonly release: () => Promise<void> }>;
  readonly seed?: (ctx: LiveRunLifecycleContext) => Promise<void | SyntheticRunManifest>;
  readonly collectPgTelemetry?: (ctx: LiveRunLifecycleContext) => Promise<PgTelemetrySummary>;
  readonly cleanup?: (ctx: LiveRunLifecycleContext) => Promise<void>;
  readonly verifyCleanup?: (
    ctx: LiveRunLifecycleContext
  ) => Promise<SyntheticCleanupVerificationCounts>;
}

export interface RunLiveLoadValidationInput {
  readonly runId: string;
  readonly profileId: Phase5ReadyProfileId;
  readonly targetEnv: LoadTargetEnvironment;
  readonly targetUrl: string;
  readonly requestedVus?: number;
  readonly networkMode?: NetworkTestMode;
  readonly allowStagingRun?: boolean;
  readonly stagingAllowlistOverride?: readonly string[];
  readonly localAllowlistOverride?: readonly string[];
  readonly openDecisionsApproved?: boolean;
  readonly requireFullLifecycle?: boolean;
  readonly operator?: string;
  readonly triggerSource?: string;
  readonly gitSha?: string;
  readonly durationSeconds?: number;
  readonly perRequestTimeoutMs?: number;
  readonly syncWavesPerStudent?: number;
  readonly questionCount?: number;
  readonly paperId?: string;
  readonly subjectId?: string;
  readonly includeQuestionBankInSeed?: boolean;
  readonly outDir: string;
  readonly abortSignal?: AbortSignal;
  readonly executor?: RouteHttpExecutor;
  readonly pgAdapter?: PostgresDatabaseAdapter;
  readonly forceExpiryForAttempt?: (attemptId: string) => void;
  readonly onPayloadInspected?: (label: string, payload: unknown) => void;
  readonly lifecycleHooks?: LiveRunLifecycleHooks;
}

export interface LiveLoadValidationResult {
  readonly runId: string;
  readonly executed: boolean;
  readonly cancelled: boolean;
  readonly cleanupStatus: SyntheticCleanupStatus;
  readonly cleanupVerified: boolean;
  readonly cleanupVerification: SyntheticCleanupVerificationResult | null;
  readonly blockers: readonly string[];
  readonly schedule: LoadStageSchedule;
  readonly environmentModeLabel: string;
  readonly requestedVus: number;
  readonly simulation: ConcurrentSimulationReport | null;
  readonly pgTelemetrySummary: PgTelemetrySummary | null;
  readonly sloEvaluation: LoadSloEvaluation;
  readonly jsonReportPath: string;
  readonly markdownReportPath: string;
}

function writeRedactedArtifactPair(input: {
  readonly outDir: string;
  readonly runId: string;
  readonly jsonPayload: unknown;
  readonly markdownContent: string;
}): { readonly jsonReportPath: string; readonly markdownReportPath: string } {
  mkdirSync(input.outDir, { recursive: true });
  const jsonReportPath = path.join(input.outDir, `load-validation-${input.runId}.json`);
  const markdownReportPath = path.join(input.outDir, `load-validation-${input.runId}.md`);

  const sanitizedJsonText = redactSensitiveLoadTestValues(
    JSON.stringify(input.jsonPayload, null, 2)
  );
  const parsedSafe = JSON.parse(sanitizedJsonText);
  assertLoadArtifactSafe(parsedSafe);

  const sanitizedMd = redactSensitiveLoadTestValues(input.markdownContent);
  writeFileSync(jsonReportPath, sanitizedJsonText, 'utf8');
  writeFileSync(markdownReportPath, sanitizedMd, 'utf8');

  return { jsonReportPath, markdownReportPath };
}

function resolveEffectiveVuSplit(
  profileId: Phase5ReadyProfileId,
  requestedVus?: number
): { readonly totalVus: number; readonly cbtVus: number; readonly practiceVus: number } {
  const baseAlloc = getScenarioVuAllocation(profileId);
  const maxAllowed = LOAD_PROFILES[profileId].concurrentActiveTestTakers;
  if (requestedVus === undefined) {
    return {
      totalVus: baseAlloc.totalVus,
      cbtVus: baseAlloc.cbtVus,
      practiceVus: baseAlloc.practiceVus,
    };
  }
  if (!Number.isInteger(requestedVus) || requestedVus < 1 || requestedVus > maxAllowed) {
    throw new Error(
      `Requested VUs (${requestedVus}) must be between 1 and ${maxAllowed} for profile "${profileId}".`
    );
  }
  if (requestedVus === baseAlloc.totalVus) {
    return {
      totalVus: baseAlloc.totalVus,
      cbtVus: baseAlloc.cbtVus,
      practiceVus: baseAlloc.practiceVus,
    };
  }
  const practiceVus = requestedVus >= 2 ? Math.max(1, Math.round(requestedVus * 0.1)) : 0;
  return {
    totalVus: requestedVus,
    cbtVus: requestedVus - practiceVus,
    practiceVus,
  };
}

function buildEffectiveHooks(input: RunLiveLoadValidationInput): LiveRunLifecycleHooks {
  const adapter = input.pgAdapter;
  const hooks = input.lifecycleHooks ?? {};
  return {
    verifyDatabaseIsolation:
      hooks.verifyDatabaseIsolation ?? (adapter ? () => adapter.verifyDatabaseIsolation() : undefined),
    acquireRunOwnershipLock:
      hooks.acquireRunOwnershipLock ??
      (adapter ? (runId: string) => adapter.acquireRunOwnershipLock(runId) : undefined),
    seed:
      hooks.seed ??
      (adapter
        ? async (ctx) => {
            await adapter.executeSqlStatements(ctx.seedSql);
            return ctx.manifest;
          }
        : undefined),
    collectPgTelemetry:
      hooks.collectPgTelemetry ?? (adapter ? () => adapter.collectPgTelemetry() : undefined),
    cleanup:
      hooks.cleanup ?? (adapter ? (ctx) => adapter.executeSqlStatements(ctx.cleanupSql) : undefined),
    verifyCleanup:
      hooks.verifyCleanup ??
      (adapter ? (ctx) => adapter.verifyCleanupQuery(ctx.cleanupVerificationSql) : undefined),
  };
}

export async function runLiveLoadValidation(
  input: RunLiveLoadValidationInput
): Promise<LiveLoadValidationResult> {
  const runId = validateLoadRunId(input.runId);
  const schedule = buildLoadStageSchedule(input.profileId, {
    durationSeconds: input.durationSeconds,
    perRequestTimeoutMs: input.perRequestTimeoutMs,
  });
  const vuSplit = resolveEffectiveVuSplit(input.profileId, input.requestedVus);
  const gitSha = input.gitSha ?? 'unknown';
  const operator = input.operator ?? 'manual-operator';
  const triggerSource = input.triggerSource ?? 'cli';

  const readiness = evaluateStagingExecutionReadiness({
    targetUrl: input.targetUrl,
    targetEnv: input.targetEnv,
    allowStagingRun: input.allowStagingRun,
    stagingAllowlistOverride: input.stagingAllowlistOverride,
    localAllowlistOverride: input.localAllowlistOverride,
    openDecisionsApproved: input.openDecisionsApproved,
  });

  const environmentModeLabel = input.executor
    ? 'in_process_simulation'
    : readiness.targetEnv === 'staging'
      ? 'live_staging_http'
      : readiness.targetEnv === 'ci_ephemeral'
        ? 'ci_ephemeral_http'
        : 'local_http';

  if (!readiness.ready) {
    const blockedSlo = evaluateSloCompliance({
      profileId: input.profileId,
      targetEnv: readiness.targetEnv,
      executed: false,
      blockedReason: readiness.reason,
      openDecisionBlockers: readiness.blockers,
      cleanupStatus: 'NOT_REQUIRED',
      cleanupVerified: false,
      environmentModeLabel,
      dashboardApiLatenciesMs: [],
      firstQuestionLatenciesMs: [],
      inTestNavigationLatenciesMs: [],
      compressedQuestionPayloadBytes: null,
      acknowledgedResponseLoss: 0,
      duplicateEvaluations: 0,
      httpStatusCounts: {
        status2xx: 0,
        status401: 0,
        status403: 0,
        status409: 0,
        status422: 0,
        status429: 0,
        status5xx: 0,
        statusOther: 0,
      },
      requestsPerSecond: 0,
      timeoutCount: 0,
      authFailureCount: 0,
      syncRetriesTotal: 0,
    });

    const md = formatLoadReportMarkdown({
      report: blockedSlo,
      gitSha,
      runner: 'live-staging-runner',
      runId,
      operator,
      triggerSource,
      environmentNotes: [
        `Target origin=${readiness.targetOrigin} (env=${readiness.targetEnv}, mode=${environmentModeLabel}) was blocked fail-closed prior to seeding or traffic generation.`,
      ],
      openDecisionBlockers: readiness.blockers,
    });

    const jsonArtifact = {
      runId,
      operator,
      triggerSource,
      gitSha,
      environmentModeLabel,
      requestedVus: vuSplit.totalVus,
      schedule,
      executed: false,
      cancelled: false,
      cleanupStatus: 'NOT_REQUIRED' as const,
      cleanupVerified: false,
      blockers: readiness.blockers,
      sloEvaluation: blockedSlo,
    };
    const { jsonReportPath, markdownReportPath } = writeRedactedArtifactPair({
      outDir: input.outDir,
      runId,
      jsonPayload: jsonArtifact,
      markdownContent: md,
    });

    return {
      runId,
      executed: false,
      cancelled: false,
      cleanupStatus: 'NOT_REQUIRED',
      cleanupVerified: false,
      cleanupVerification: null,
      blockers: readiness.blockers,
      schedule,
      environmentModeLabel,
      requestedVus: vuSplit.totalVus,
      simulation: null,
      pgTelemetrySummary: null,
      sloEvaluation: blockedSlo,
      jsonReportPath,
      markdownReportPath,
    };
  }

  const effectiveHooks = buildEffectiveHooks(input);
  const mandatoryLifecycleRequired =
    readiness.targetEnv === 'staging' || Boolean(input.requireFullLifecycle);

  if (
    mandatoryLifecycleRequired &&
    (!effectiveHooks.acquireRunOwnershipLock ||
      !effectiveHooks.seed ||
      !effectiveHooks.collectPgTelemetry ||
      !effectiveHooks.cleanup ||
      !effectiveHooks.verifyCleanup)
  ) {
    const missingNames = [
      !effectiveHooks.acquireRunOwnershipLock ? 'acquireRunOwnershipLock' : null,
      !effectiveHooks.seed ? 'seed' : null,
      !effectiveHooks.collectPgTelemetry ? 'collectPgTelemetry' : null,
      !effectiveHooks.cleanup ? 'cleanup' : null,
      !effectiveHooks.verifyCleanup ? 'verifyCleanup' : null,
    ].filter((n): n is string => Boolean(n));

    const notExecReason = `Mandatory live lifecycle steps missing (${missingNames.join(', ')}). Refusing execution.`;
    const slo = evaluateSloCompliance({
      profileId: input.profileId,
      targetEnv: readiness.targetEnv,
      executed: false,
      cleanupStatus: 'NOT_REQUIRED',
      cleanupVerified: false,
      environmentModeLabel,
      dashboardApiLatenciesMs: [],
      firstQuestionLatenciesMs: [],
      inTestNavigationLatenciesMs: [],
      compressedQuestionPayloadBytes: null,
      acknowledgedResponseLoss: 0,
      duplicateEvaluations: 0,
    });

    const md = formatLoadReportMarkdown({
      report: slo,
      gitSha,
      runner: 'live-staging-runner',
      runId,
      operator,
      triggerSource,
      environmentNotes: [notExecReason],
      openDecisionBlockers: readiness.blockers,
    });

    const { jsonReportPath, markdownReportPath } = writeRedactedArtifactPair({
      outDir: input.outDir,
      runId,
      jsonPayload: {
        runId,
        operator,
        triggerSource,
        gitSha,
        environmentModeLabel,
        requestedVus: vuSplit.totalVus,
        schedule,
        executed: false,
        cancelled: false,
        cleanupStatus: 'NOT_REQUIRED',
        cleanupVerified: false,
        executionError: notExecReason,
        sloEvaluation: slo,
      },
      markdownContent: md,
    });

    return {
      runId,
      executed: false,
      cancelled: false,
      cleanupStatus: 'NOT_REQUIRED',
      cleanupVerified: false,
      cleanupVerification: null,
      blockers: readiness.blockers,
      schedule,
      environmentModeLabel,
      requestedVus: vuSplit.totalVus,
      simulation: null,
      pgTelemetrySummary: null,
      sloEvaluation: slo,
      jsonReportPath,
      markdownReportPath,
    };
  }

  const cohort = buildSyntheticStudentCohort({
    count: vuSplit.totalVus,
    runPrefix: runId,
    targetClass: 6,
  });
  const paperFixture = buildSyntheticPaperFixture({
    examSlug: 'aissee',
    targetClass: 6,
    questionCount: input.questionCount ?? 10,
    runPrefix: runId,
  });
  const { seedSql, manifest } = buildSyntheticSeedSql({
    runId,
    cohort,
    paperFixture,
    includeQuestionBank: input.includeQuestionBankInSeed,
  });

  let activeManifest: SyntheticRunManifest = manifest;
  const makeCtx = (m: SyntheticRunManifest): LiveRunLifecycleContext => ({
    runId,
    targetOrigin: readiness.targetOrigin,
    targetEnv: readiness.targetEnv,
    manifest: m,
    seedSql,
    cleanupSql: buildSyntheticCleanupSql(m),
    cleanupVerificationSql: buildSyntheticCleanupVerificationSql(m),
  });

  let cancelled = Boolean(input.abortSignal?.aborted);
  let simulation: ConcurrentSimulationReport | null = null;
  let httpExecutionStarted = false;
  let pgTelemetrySummary: PgTelemetrySummary | null = null;
  let executionError: string | null = null;
  let seedConfirmed = false;
  let shouldRunCleanup = false;
  let cleanupVerification: SyntheticCleanupVerificationResult | null = null;
  let cleanupStatus: SyntheticCleanupStatus = 'NOT_REQUIRED';
  let heldRunLock: { readonly release: () => Promise<void> } | null = null;

  try {
    if (!cancelled && effectiveHooks.verifyDatabaseIsolation) {
      await effectiveHooks.verifyDatabaseIsolation();
    }

    if (!cancelled && effectiveHooks.acquireRunOwnershipLock) {
      heldRunLock = await effectiveHooks.acquireRunOwnershipLock(runId);
    }

    if (!cancelled && effectiveHooks.seed) {
      try {
        const seedRes = await effectiveHooks.seed(makeCtx(manifest));
        if (seedRes && typeof seedRes === 'object') {
          activeManifest = seedRes;
        }
        seedConfirmed = true;
        shouldRunCleanup = true;
      } catch (seedErr) {
        if (seedErr instanceof PartialSeedFailureError) {
          activeManifest = seedErr.partialManifest;
          shouldRunCleanup = true;
          executionError = seedErr.message;
        } else {
          const msg = seedErr instanceof Error ? seedErr.message : String(seedErr);
          executionError = msg;
          // Never run cleanup against colliding pre-existing data on P0409 collision
          shouldRunCleanup = !/P0409|Refusing load seed/i.test(msg);
        }
        throw seedErr;
      }
    }

    if (input.abortSignal?.aborted) {
      cancelled = true;
      shouldRunCleanup = Boolean(effectiveHooks.cleanup);
    }

    if (mandatoryLifecycleRequired && !seedConfirmed) {
      throw new Error('Staging lifecycle cannot execute HTTP load without a confirmed seed manifest.');
    }

    if (!cancelled) {
      httpExecutionStarted = true;
      simulation = await runConcurrentCbtLoadSimulation({
        profileId: input.profileId,
        runPrefix: runId,
        targetUrl: readiness.targetOrigin,
        targetEnv: readiness.targetEnv,
        networkMode: input.networkMode ?? 'shared_nat_school',
        allowRateLimitBlocks: (input.networkMode ?? 'shared_nat_school') === 'shared_nat_school',
        allowStagingRun: input.allowStagingRun,
        stagingAllowlistOverride: input.stagingAllowlistOverride,
        localAllowlistOverride: input.localAllowlistOverride,
        cbtStudents: vuSplit.cbtVus,
        practiceStudents: vuSplit.practiceVus,
        syncWavesPerStudent: input.syncWavesPerStudent ?? 2,
        paperId: input.paperId ?? paperFixture.paperId,
        subjectId: input.subjectId ?? paperFixture.subjectId,
        questionCount: input.questionCount ?? 10,
        perRequestTimeoutMs: schedule.perRequestTimeoutMs,
        abortSignal: input.abortSignal,
        executor: input.executor,
        forceExpiryForAttempt: input.forceExpiryForAttempt,
        onPayloadInspected: input.onPayloadInspected,
      });

      if (simulation.metrics.cancelled || input.abortSignal?.aborted) {
        cancelled = true;
      }

      if (!cancelled && effectiveHooks.collectPgTelemetry) {
        pgTelemetrySummary = await effectiveHooks.collectPgTelemetry(makeCtx(activeManifest));
        if (
          (pgTelemetrySummary.databaseErrors?.length ?? 0) > 0 ||
          (pgTelemetrySummary.duplicateActiveAttempts ?? 0) > 0 ||
          (pgTelemetrySummary.duplicateEvaluations ?? 0) > 0 ||
          (pgTelemetrySummary.duplicateActivePracticeSessions ?? 0) > 0
        ) {
          executionError = [
            ...(pgTelemetrySummary.databaseErrors ?? []),
            (pgTelemetrySummary.duplicateActiveAttempts ?? 0) > 0
              ? `Duplicate active attempts detected (${pgTelemetrySummary.duplicateActiveAttempts})`
              : '',
            (pgTelemetrySummary.duplicateEvaluations ?? 0) > 0
              ? `Duplicate evaluations detected (${pgTelemetrySummary.duplicateEvaluations})`
              : '',
            (pgTelemetrySummary.duplicateActivePracticeSessions ?? 0) > 0
              ? `Duplicate active practice sessions detected (${pgTelemetrySummary.duplicateActivePracticeSessions})`
              : '',
          ]
            .filter(Boolean)
            .join('; ');
        }
      }
    }
  } catch (err) {
    if (input.abortSignal?.aborted) {
      cancelled = true;
      shouldRunCleanup = Boolean(effectiveHooks.cleanup);
    } else if (!executionError) {
      executionError = err instanceof Error ? err.message : String(err);
    }
    if (seedConfirmed && !cancelled && effectiveHooks.collectPgTelemetry && !pgTelemetrySummary) {
      try {
        pgTelemetrySummary = await effectiveHooks.collectPgTelemetry(makeCtx(activeManifest));
      } catch {
        // Ignore telemetry error after primary execution failure; preserve original error
      }
    }
  } finally {
    const cleanupContext = makeCtx(activeManifest);
    if (shouldRunCleanup && (effectiveHooks.cleanup || effectiveHooks.verifyCleanup)) {
      try {
        if (effectiveHooks.cleanup) {
          await effectiveHooks.cleanup(cleanupContext);
        }
        if (effectiveHooks.verifyCleanup) {
          const counts = await effectiveHooks.verifyCleanup(cleanupContext);
          cleanupVerification = evaluateCleanupVerification(counts);
          cleanupStatus = cleanupVerification.status;
        } else if (mandatoryLifecycleRequired) {
          cleanupStatus = 'FAILED';
        }
      } catch (cleanupErr) {
        cleanupStatus = 'FAILED';
        cleanupVerification = {
          status: 'FAILED',
          verifiedClean: false,
          mutableResidualCount: -1,
          immutableResidualCount: -1,
          requiresEphemeralDbReset: true,
          details: [cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)],
        };
      }
    }
    if (heldRunLock) {
      try {
        await heldRunLock.release();
      } catch (lockReleaseErr) {
        if (!executionError) {
          executionError =
            lockReleaseErr instanceof Error
              ? lockReleaseErr.message
              : String(lockReleaseErr);
        }
      }
    }
  }

  const cleanupVerified = cleanupStatus === 'VERIFIED';

  const baseSlo = simulation
    ? evaluateSloCompliance({
        profileId: input.profileId,
        targetEnv: readiness.targetEnv,
        executed: simulation.executed,
        cancelled,
        cleanupStatus,
        cleanupVerified,
        environmentModeLabel,
        executionError,
        requestsPerSecond: simulation.metrics.requestsPerSecond,
        timeoutCount: simulation.metrics.timeoutCount,
        authFailureCount: simulation.metrics.authFailureCount,
        syncRetriesTotal: simulation.metrics.syncRetriesTotal,
        httpStatusCounts: simulation.metrics.httpStatusCounts,
        dashboardApiLatenciesMs: [],
        firstQuestionLatenciesMs: [],
        inTestNavigationLatenciesMs: [],
        compressedQuestionPayloadBytes: simulation.metrics.compressedQuestionPayloadBytes,
        acknowledgedResponseLoss: simulation.metrics.acknowledgedResponseLoss,
        unacknowledgedSyncRequests: simulation.metrics.unacknowledgedSyncRequests,
        duplicateEvaluations:
          pgTelemetrySummary?.duplicateEvaluations ?? simulation.metrics.duplicateEvaluations,
      })
    : evaluateSloCompliance({
        profileId: input.profileId,
        targetEnv: readiness.targetEnv,
        executed: false,
        cancelled,
        cleanupStatus,
        cleanupVerified,
        environmentModeLabel,
        executionError,
        dashboardApiLatenciesMs: [],
        firstQuestionLatenciesMs: [],
        inTestNavigationLatenciesMs: [],
        compressedQuestionPayloadBytes: null,
        acknowledgedResponseLoss: 0,
        duplicateEvaluations: 0,
      });

  const mergedOverallStatus: LoadSloEvaluation['overallStatus'] =
    cleanupStatus === 'FAILED'
      ? 'CLEANUP_FAILED'
      : cancelled
        ? 'CANCELLED'
        : executionError
          ? simulation || httpExecutionStarted
            ? 'FAIL'
            : 'NOT_EXECUTED'
          : simulation
            ? simulation.sloEvaluation.overallStatus
            : baseSlo.overallStatus;

  const mergedSlo: LoadSloEvaluation = simulation
    ? {
        ...simulation.sloEvaluation,
        cancelled,
        cleanupVerified,
        cleanupStatus,
        environmentModeLabel,
        overallStatus: mergedOverallStatus,
      }
    : {
        ...baseSlo,
        overallStatus: mergedOverallStatus,
      };

  const envNotes: string[] = [
    `Execution mode: ${environmentModeLabel} | target=${readiness.targetOrigin} (env=${readiness.targetEnv}, networkMode=${input.networkMode ?? 'shared_nat_school'}, VUs=${vuSplit.totalVus}).`,
    `Stage schedule: rampUp=${schedule.rampUpSeconds}s, steadyState=${schedule.steadyStateSeconds}s, rampDown=${schedule.rampDownSeconds}s.`,
  ];
  if (!input.executor && readiness.targetEnv !== 'staging') {
    envNotes.push(
      'Local/ci_ephemeral execution metrics reflect non-staging infrastructure only and do not establish live staging 500-VU capacity.'
    );
  }
  if (executionError) envNotes.push(`Execution failure recorded: ${executionError}`);
  if (cleanupVerification && cleanupVerification.details.length > 0) {
    envNotes.push(...cleanupVerification.details);
  }

  const md = formatLoadReportMarkdown({
    report: mergedSlo,
    gitSha,
    runner: 'live-staging-runner',
    runId,
    operator,
    triggerSource,
    environmentNotes: envNotes,
    openDecisionBlockers: readiness.blockers,
    pgTelemetrySummary: pgTelemetrySummary ?? undefined,
  });

  const jsonArtifact = {
    runId,
    operator,
    triggerSource,
    gitSha,
    environmentModeLabel,
    requestedVus: vuSplit.totalVus,
    schedule,
    executed: Boolean(simulation),
    cancelled,
    cleanupStatus,
    cleanupVerified,
    cleanupVerification,
    executionError,
    pgTelemetrySummary,
    simulation,
    sloEvaluation: mergedSlo,
  };

  const { jsonReportPath, markdownReportPath } = writeRedactedArtifactPair({
    outDir: input.outDir,
    runId,
    jsonPayload: jsonArtifact,
    markdownContent: md,
  });

  return {
    runId,
    executed: Boolean(simulation),
    cancelled,
    cleanupStatus,
    cleanupVerified,
    cleanupVerification,
    blockers: readiness.blockers,
    schedule,
    environmentModeLabel,
    requestedVus: vuSplit.totalVus,
    simulation,
    pgTelemetrySummary,
    sloEvaluation: mergedSlo,
    jsonReportPath,
    markdownReportPath,
  };
}
