import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  assertLoadArtifactSafe,
  buildSyntheticCleanupSql,
  buildSyntheticCleanupVerificationSql,
  buildSyntheticPaperFixture,
  buildSyntheticSeedSql,
  buildSyntheticStudentCohort,
  evaluateCleanupVerification,
  redactSensitiveLoadTestValues,
  type SyntheticCleanupVerificationCounts,
  type SyntheticCleanupVerificationResult,
  type SyntheticRunManifest,
} from './fixtures';
import {
  buildLoadStageSchedule,
  evaluateStagingExecutionReadiness,
  getScenarioVuAllocation,
  validateLoadRunId,
  type LoadStageSchedule,
  type LoadTargetEnvironment,
  type NetworkTestMode,
  type Phase5ReadyProfileId,
} from './profiles';
import { runConcurrentCbtLoadSimulation, type ConcurrentSimulationReport, type RouteHttpExecutor } from './smokeRunner';
import {
  evaluateSloCompliance,
  formatLoadReportMarkdown,
  type LoadSloEvaluation,
  type PgTelemetrySummary,
} from './telemetry';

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
  readonly seed?: (ctx: LiveRunLifecycleContext) => Promise<void>;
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
  readonly networkMode?: NetworkTestMode;
  readonly allowStagingRun?: boolean;
  readonly stagingAllowlistOverride?: readonly string[];
  readonly localAllowlistOverride?: readonly string[];
  readonly openDecisionsApproved?: boolean;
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
  readonly forceExpiryForAttempt?: (attemptId: string) => void;
  readonly onPayloadInspected?: (label: string, payload: unknown) => void;
  readonly lifecycleHooks?: LiveRunLifecycleHooks;
}

export interface LiveLoadValidationResult {
  readonly runId: string;
  readonly executed: boolean;
  readonly cancelled: boolean;
  readonly cleanupVerified: boolean;
  readonly cleanupVerification: SyntheticCleanupVerificationResult | null;
  readonly blockers: readonly string[];
  readonly schedule: LoadStageSchedule;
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

export async function runLiveLoadValidation(
  input: RunLiveLoadValidationInput
): Promise<LiveLoadValidationResult> {
  const runId = validateLoadRunId(input.runId);
  const schedule = buildLoadStageSchedule(input.profileId, {
    durationSeconds: input.durationSeconds,
    perRequestTimeoutMs: input.perRequestTimeoutMs,
  });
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

  if (!readiness.ready) {
    const blockedSlo = evaluateSloCompliance({
      profileId: input.profileId,
      targetEnv: readiness.targetEnv,
      executed: false,
      blockedReason: readiness.reason,
      openDecisionBlockers: readiness.blockers,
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
        `Target origin=${readiness.targetOrigin} (env=${readiness.targetEnv}) was blocked fail-closed prior to seeding or traffic generation.`,
      ],
      openDecisionBlockers: readiness.blockers,
    });

    const jsonArtifact = {
      runId,
      operator,
      triggerSource,
      gitSha,
      schedule,
      executed: false,
      cancelled: false,
      cleanupVerified: true,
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
      cleanupVerified: true,
      cleanupVerification: null,
      blockers: readiness.blockers,
      schedule,
      simulation: null,
      pgTelemetrySummary: null,
      sloEvaluation: blockedSlo,
      jsonReportPath,
      markdownReportPath,
    };
  }

  const vuAlloc = getScenarioVuAllocation(input.profileId);
  const cohort = buildSyntheticStudentCohort({
    count: vuAlloc.totalVus,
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
  const cleanupSql = buildSyntheticCleanupSql(manifest);
  const cleanupVerificationSql = buildSyntheticCleanupVerificationSql(manifest);

  const lifecycleCtx: LiveRunLifecycleContext = {
    runId,
    targetOrigin: readiness.targetOrigin,
    targetEnv: readiness.targetEnv,
    manifest,
    seedSql,
    cleanupSql,
    cleanupVerificationSql,
  };

  let cancelled = Boolean(input.abortSignal?.aborted);
  let simulation: ConcurrentSimulationReport | null = null;
  let pgTelemetrySummary: PgTelemetrySummary | null = null;
  let executionError: string | null = null;
  let cleanupVerification: SyntheticCleanupVerificationResult | null = null;
  let cleanupVerified = true;

  try {
    if (!cancelled && input.lifecycleHooks?.seed) {
      await input.lifecycleHooks.seed(lifecycleCtx);
    }

    if (input.abortSignal?.aborted) {
      cancelled = true;
    }

    if (!cancelled) {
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
        cbtStudents: vuAlloc.cbtVus,
        practiceStudents: vuAlloc.practiceVus,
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

      if (!cancelled && input.lifecycleHooks?.collectPgTelemetry) {
        pgTelemetrySummary = await input.lifecycleHooks.collectPgTelemetry(lifecycleCtx);
      }
    }
  } catch (err) {
    if (input.abortSignal?.aborted) {
      cancelled = true;
    } else {
      executionError = err instanceof Error ? err.message : String(err);
    }
  } finally {
    try {
      if (input.lifecycleHooks?.cleanup) {
        await input.lifecycleHooks.cleanup(lifecycleCtx);
      }
      if (input.lifecycleHooks?.verifyCleanup) {
        const counts = await input.lifecycleHooks.verifyCleanup(lifecycleCtx);
        cleanupVerification = evaluateCleanupVerification(counts);
        cleanupVerified = cleanupVerification.verifiedClean;
      }
    } catch (cleanupErr) {
      cleanupVerified = false;
      cleanupVerification = {
        verifiedClean: false,
        mutableResidualCount: -1,
        immutableResidualCount: -1,
        requiresEphemeralDbReset: true,
        details: [cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)],
      };
    }
  }

  const finalSlo = simulation
    ? evaluateSloCompliance({
        profileId: input.profileId,
        targetEnv: readiness.targetEnv,
        executed: simulation.executed,
        cancelled: cancelled || Boolean(executionError),
        cleanupVerified,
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
        cancelled: cancelled || Boolean(executionError),
        cleanupVerified,
        dashboardApiLatenciesMs: [],
        firstQuestionLatenciesMs: [],
        inTestNavigationLatenciesMs: [],
        compressedQuestionPayloadBytes: null,
        acknowledgedResponseLoss: 0,
        duplicateEvaluations: 0,
      });

  // Preserve latencyStats and check results computed inside simulation when run completed
  const mergedSlo: LoadSloEvaluation = simulation
    ? {
        ...simulation.sloEvaluation,
        cancelled,
        cleanupVerified,
        overallStatus:
          cancelled || !cleanupVerified || Boolean(executionError)
            ? 'FAIL'
            : simulation.sloEvaluation.overallStatus,
      }
    : finalSlo;

  const envNotes: string[] = [
    `Target origin=${readiness.targetOrigin} (env=${readiness.targetEnv}, networkMode=${input.networkMode ?? 'shared_nat_school'}).`,
    `Stage schedule: rampUp=${schedule.rampUpSeconds}s, steadyState=${schedule.steadyStateSeconds}s, rampDown=${schedule.rampDownSeconds}s.`,
  ];
  if (executionError) envNotes.push(`Execution error recorded: ${executionError}`);
  if (cleanupVerification && !cleanupVerification.verifiedClean) {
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
    schedule,
    executed: Boolean(simulation),
    cancelled,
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
    cleanupVerified,
    cleanupVerification,
    blockers: readiness.blockers,
    schedule,
    simulation,
    pgTelemetrySummary,
    sloEvaluation: mergedSlo,
    jsonReportPath,
    markdownReportPath,
  };
}
