import { gzipSync } from 'node:zlib';
import {
  assertNonProductionTarget,
  type LoadProfileId,
  type LoadTargetEnvironment,
} from './profiles';
import {
  assertLoadArtifactSafe,
  buildSyntheticPaperFixture,
  buildSyntheticStudentCohort,
  getSyntheticDefaultPin,
} from './fixtures';
import {
  buildChangedOnlySyncDelta,
  buildPracticeLifecycleRequests,
  buildStudentCbtFlowRequests,
  createCbtClientState,
  markSyncAcknowledged,
  type HttpRequestSpec,
} from './scenarios';
import { evaluateSloCompliance, type LoadSloEvaluation } from './telemetry';

export interface RouteHttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export type RouteHttpExecutor = (
  spec: HttpRequestSpec,
  cookieJar: Map<string, string>
) => Promise<RouteHttpResponse>;

export interface ConcurrentSimulationInput {
  readonly profileId: LoadProfileId;
  readonly targetUrl: string;
  readonly targetEnv: LoadTargetEnvironment;
  readonly allowStagingRun?: boolean;
  readonly concurrentStudents: number;
  readonly syncWavesPerStudent: number;
  readonly practiceStudents: number;
  readonly paperId?: string;
  readonly subjectId?: string;
  readonly questionCount?: number;
  readonly executor?: RouteHttpExecutor;
  readonly forceExpiryForAttempt?: (attemptId: string) => void;
  readonly inspectInvariants?: () => {
    readonly duplicateActiveAttempts: number;
    readonly duplicateEvaluations: number;
    readonly totalFormalAttempts: number;
    readonly totalEvaluations: number;
    readonly totalPracticeSessions: number;
    readonly practiceRowsStoredInAttempts: number;
    readonly persistedResponsesByAttemptId: Readonly<
      Record<string, Readonly<Record<string, string>>>
    >;
    readonly submissionReasonByAttemptId?: Readonly<Record<string, string | null>>;
  };
  readonly onPayloadInspected?: (label: string, payload: unknown) => void;
}

export interface ConcurrentSimulationReport {
  readonly executed: true;
  readonly profileId: LoadProfileId;
  readonly environmentMode:
    | 'in_process_route_handlers_with_stateful_port'
    | 'live_non_production_http';
  readonly metrics: {
    readonly totalStudentsSimulated: number;
    readonly duplicateActiveAttempts: number;
    readonly duplicateLogicalQuestions: number;
    readonly acknowledgedResponseLoss: number;
    readonly duplicateEvaluations: number;
    readonly practiceIsolationViolations: number;
    readonly staleSessionConflictsDetected: number;
    readonly idempotentSubmitRetriesVerified: number;
    readonly timeExpiredPreservedAckCount: number;
    readonly compressedQuestionPayloadBytes: number;
  };
  readonly sloEvaluation: LoadSloEvaluation;
}

function parseSetCookies(setCookieHeader: string | undefined, jar: Map<string, string>): void {
  if (!setCookieHeader) return;
  const parts = setCookieHeader.split(',');
  for (const part of parts) {
    const firstSegment = part.split(';')[0]?.trim();
    if (!firstSegment) continue;
    const eq = firstSegment.indexOf('=');
    if (eq > 0) {
      const name = firstSegment.slice(0, eq).trim();
      const value = firstSegment.slice(eq + 1).trim();
      jar.set(name, value);
    }
  }
}

export function createFetchRouteExecutor(): RouteHttpExecutor {
  return async (spec, cookieJar) => {
    const cookieHeader = Array.from(cookieJar.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    const res = await fetch(spec.url, {
      method: spec.method,
      headers: {
        ...spec.headers,
        ...(cookieHeader ? { cookie: cookieHeader } : {}),
      },
      body: spec.body ? JSON.stringify(spec.body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie') ?? undefined;
    parseSetCookies(setCookie, cookieJar);
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    return { status: res.status, headers, body };
  };
}

async function timedCall(
  fn: () => Promise<RouteHttpResponse>
): Promise<{ readonly response: RouteHttpResponse; readonly elapsedMs: number }> {
  const start = performance.now();
  const response = await fn();
  const elapsedMs = Number((performance.now() - start).toFixed(3));
  return { response, elapsedMs };
}

export async function runConcurrentCbtLoadSimulation(
  input: ConcurrentSimulationInput
): Promise<ConcurrentSimulationReport> {
  const target = assertNonProductionTarget({
    targetUrl: input.targetUrl,
    targetEnv: input.targetEnv,
    allowStagingRun: input.allowStagingRun,
  });

  const executor = input.executor ?? createFetchRouteExecutor();
  const executorIsInProcess = Boolean(input.executor);
  const paperFixture = buildSyntheticPaperFixture({
    examSlug: 'aissee',
    targetClass: 6,
    questionCount: input.questionCount ?? 50,
  });
  const effectivePaperId = input.paperId ?? paperFixture.paperId;
  const effectiveSubjectId = input.subjectId ?? paperFixture.subjectId;
  const cohort = buildSyntheticStudentCohort({
    count: input.concurrentStudents,
    runPrefix: 'sim',
    targetClass: 6,
  });

  const compressedPayloadBytes = gzipSync(
    Buffer.from(JSON.stringify(paperFixture.publicPaperBundle), 'utf8')
  ).byteLength;

  const dashboardLatencies: number[] = [];
  const firstQuestionLatencies: number[] = [];
  const syncLatencies: number[] = [];
  const submitLatencies: number[] = [];
  const practiceLatencies: number[] = [];

  let acknowledgedLossCount = 0;
  let duplicateQuestionCount = 0;
  let staleConflicts = 0;
  let idempotentRetries = 0;
  let expiredPreservedCount = 0;

  const questionIds = paperFixture.questions.map((q) => q.id);
  const pin = getSyntheticDefaultPin();

  await Promise.all(
    cohort.map(async (student, studentIdx) => {
      const jar = new Map<string, string>();
      const syntheticClientIp = `198.51.${Math.floor(studentIdx / 250) + 1}.${(studentIdx % 250) + 1}`;
      const reqs = buildStudentCbtFlowRequests({
        targetOrigin: target.origin,
        paperId: effectivePaperId,
        examSlug: 'aissee',
        targetClass: 6,
        username: student.username,
        pin,
        clientIp: syntheticClientIp,
      });

      const loginTimed = await timedCall(() => executor(reqs.login, jar));
      if (loginTimed.response.status !== 200) {
        throw new Error(`Student ${student.username} login failed with ${loginTimed.response.status}`);
      }

      const dashTimed = await timedCall(() => executor(reqs.dashboard, jar));
      if (dashTimed.response.status !== 200) {
        throw new Error(
          `Dashboard failed for ${student.username}: ${dashTimed.response.status} ${JSON.stringify(dashTimed.response.body)}`
        );
      }
      dashboardLatencies.push(dashTimed.elapsedMs);
      input.onPayloadInspected?.('dashboard', dashTimed.response.body);

      const mocksTimed = await timedCall(() => executor(reqs.mocks, jar));
      if (mocksTimed.response.status !== 200) {
        throw new Error(
          `Mocks listing failed for ${student.username}: ${mocksTimed.response.status} ${JSON.stringify(mocksTimed.response.body)}`
        );
      }
      dashboardLatencies.push(mocksTimed.elapsedMs);
      input.onPayloadInspected?.('mocks', mocksTimed.response.body);

      // Concurrent double-start check on every 5th student
      const startPromises = [
        timedCall(() => executor(reqs.startAttempt, jar)),
        ...(studentIdx % 5 === 0 ? [timedCall(() => executor(reqs.startAttempt, jar))] : []),
      ];
      const startResults = await Promise.all(startPromises);
      firstQuestionLatencies.push(startResults[0]!.elapsedMs);
      const primaryStart = startResults[0]!.response;
      if (primaryStart.status !== 200 && primaryStart.status !== 201) {
        throw new Error(
          `Start attempt failed for ${student.username}: ${primaryStart.status} ${JSON.stringify(primaryStart.body)}`
        );
      }
      input.onPayloadInspected?.('attemptStart', primaryStart.body);

      const startBody = primaryStart.body as {
        readonly attemptId: string;
        readonly activeSessionToken: string;
        readonly lastSyncVersion: number;
        readonly questionOrder?: readonly string[];
      };

      if (startBody.questionOrder) {
        const uniqueQ = new Set(startBody.questionOrder);
        if (uniqueQ.size !== startBody.questionOrder.length) {
          duplicateQuestionCount += startBody.questionOrder.length - uniqueQ.size;
        }
      }

      let syncState = createCbtClientState({
        attemptId: startBody.attemptId,
        sessionToken: startBody.activeSessionToken,
        initialSyncVersion: startBody.lastSyncVersion,
      });

      const expectedPersistedResponses: Record<string, string> = {};

      for (let w = 0; w < input.syncWavesPerStudent; w++) {
        const qId = questionIds[w % questionIds.length]!;
        const choice = (['A', 'B', 'C', 'D'] as const)[(studentIdx + w) % 4]!;
        syncState = {
          ...syncState,
          pendingResponses: { ...syncState.pendingResponses, [qId]: choice },
          pendingPalette: { ...syncState.pendingPalette, [qId]: 'answered' },
        };

        // Multi-tab stale token conflict probe on first wave of every 5th student
        if (w === 0 && studentIdx % 5 === 0) {
          const conflictRes = await executor(
            {
              method: 'PATCH',
              url: `${target.origin}/api/attempts/${encodeURIComponent(startBody.attemptId)}/sync`,
              headers: {
                'Content-Type': 'application/json',
                Origin: target.origin,
                'Sec-Fetch-Site': 'same-origin',
              },
              body: {
                sessionToken: 'stale-second-tab-token',
                expectedSyncVersion: syncState.lastAcknowledgedVersion,
                responses: { [qId]: choice },
                paletteStatus: { [qId]: 'answered' },
              },
            },
            jar
          );
          if (conflictRes.status === 409) {
            staleConflicts += 1;
          }
        }

        const delta = buildChangedOnlySyncDelta(syncState);
        if (delta) {
          const syncTimed = await timedCall(() =>
            executor(
              {
                method: 'PATCH',
                url: `${target.origin}/api/attempts/${encodeURIComponent(startBody.attemptId)}/sync`,
                headers: {
                  'Content-Type': 'application/json',
                  Origin: target.origin,
                  'Sec-Fetch-Site': 'same-origin',
                },
                body: delta.body,
              },
              jar
            )
          );
          syncLatencies.push(syncTimed.elapsedMs);
          if (syncTimed.response.status === 200) {
            const ack = syncTimed.response.body as { readonly lastSyncVersion: number };
            syncState = markSyncAcknowledged(
              syncState,
              delta.sentResponses,
              delta.sentPalette,
              ack.lastSyncVersion
            );
            Object.assign(expectedPersistedResponses, delta.sentResponses);
          } else {
            acknowledgedLossCount += 1;
          }
        }
      }

      // Submission vs expiry burst: mark subset as expired after last server ack
      const isExpiryCohort = studentIdx < Math.max(5, Math.floor(cohort.length * 0.2));
      if (isExpiryCohort && input.forceExpiryForAttempt) {
        input.forceExpiryForAttempt(startBody.attemptId);
      }

      const submitIdempotencyKey = `submit-${startBody.attemptId}-burst`;
      const unsyncedLateAnswer = isExpiryCohort ? { late_unsynced_q: 'D' } : {};
      const submittedPayloadResponses = {
        ...syncState.acknowledgedResponses,
        ...unsyncedLateAnswer,
      };

      const buildSubmitSpec = (): HttpRequestSpec => ({
        method: 'POST',
        url: `${target.origin}/api/attempts/${encodeURIComponent(startBody.attemptId)}/submit`,
        headers: {
          'Content-Type': 'application/json',
          Origin: target.origin,
          'Sec-Fetch-Site': 'same-origin',
          'Idempotency-Key': submitIdempotencyKey,
        },
        body: {
          idempotencyKey: submitIdempotencyKey,
          sessionToken: startBody.activeSessionToken,
          responses: submittedPayloadResponses,
          paletteStatus: syncState.acknowledgedPalette,
        },
      });

      const burstCalls = [
        timedCall(() => executor(buildSubmitSpec(), jar)),
        ...(studentIdx % 4 === 0 ? [timedCall(() => executor(buildSubmitSpec(), jar))] : []),
      ];
      const submitResults = await Promise.all(burstCalls);
      for (const sRes of submitResults) {
        submitLatencies.push(sRes.elapsedMs);
      }
      if (burstCalls.length > 1 && submitResults.every((r) => r.response.status === 200)) {
        idempotentRetries += 1;
      }

      const submitBody = submitResults[0]!.response.body as {
        readonly submissionReason?: string;
        readonly evaluationId?: string;
      };
      const snap = input.inspectInvariants?.();
      if (snap) {
        const persisted = snap.persistedResponsesByAttemptId[startBody.attemptId] ?? {};
        for (const [qId, ackOpt] of Object.entries(expectedPersistedResponses)) {
          if (persisted[qId] !== ackOpt) {
            acknowledgedLossCount += 1;
          }
        }
        const persistedReason = snap.submissionReasonByAttemptId?.[startBody.attemptId];
        if (
          isExpiryCohort &&
          (persistedReason === 'TIME_EXPIRED' || submitBody.submissionReason === 'TIME_EXPIRED') &&
          persisted.late_unsynced_q === undefined
        ) {
          expiredPreservedCount += 1;
        }
      } else if (isExpiryCohort && submitBody.submissionReason === 'TIME_EXPIRED') {
        expiredPreservedCount += 1;
      }

      // Separate Practice Lifecycle check for designated slice
      if (studentIdx < input.practiceStudents) {
        const pReqs = buildPracticeLifecycleRequests({
          targetOrigin: target.origin,
          examSlug: 'aissee',
          subjectId: effectiveSubjectId,
          targetClass: 6,
          questionCount: 5,
        });
        const pStart = await timedCall(() => executor(pReqs.start, jar));
        practiceLatencies.push(pStart.elapsedMs);
        input.onPayloadInspected?.('practiceStart', pStart.response.body);
        const pBody = pStart.response.body as {
          readonly sessionId: string;
          readonly activeSessionToken: string;
          readonly lastSyncVersion: number;
        };
        const pSync = await timedCall(() =>
          executor(
            pReqs.makeSync({
              sessionId: pBody.sessionId,
              sessionToken: pBody.activeSessionToken,
              expectedSyncVersion: pBody.lastSyncVersion,
              responses: { [questionIds[0]!]: 'A' },
            }),
            jar
          )
        );
        practiceLatencies.push(pSync.elapsedMs);
        const pSubmit = await timedCall(() =>
          executor(
            pReqs.makeSubmit({
              sessionId: pBody.sessionId,
              sessionToken: pBody.activeSessionToken,
              idempotencyKey: `practice-submit-${pBody.sessionId}`,
              responses: { [questionIds[0]!]: 'A' },
            }),
            jar
          )
        );
        practiceLatencies.push(pSubmit.elapsedMs);
      }
    })
  );

  const postState = input.inspectInvariants?.();
  const duplicateActiveAttempts = postState?.duplicateActiveAttempts ?? 0;
  const duplicateEvaluations = postState?.duplicateEvaluations ?? 0;
  const practiceIsolationViolations = postState?.practiceRowsStoredInAttempts ?? 0;

  const sloEvaluation = evaluateSloCompliance({
    profileId: input.profileId,
    targetEnv: target.targetEnv,
    executed: true,
    dashboardApiLatenciesMs: dashboardLatencies,
    firstQuestionLatenciesMs: firstQuestionLatencies,
    inTestNavigationLatenciesMs: [],
    syncApiLatenciesMs: syncLatencies,
    submitApiLatenciesMs: submitLatencies,
    practiceApiLatenciesMs: practiceLatencies,
    compressedQuestionPayloadBytes: compressedPayloadBytes,
    acknowledgedResponseLoss: acknowledgedLossCount,
    duplicateEvaluations,
  });

  const report: ConcurrentSimulationReport = {
    executed: true,
    profileId: input.profileId,
    environmentMode: executorIsInProcess
      ? 'in_process_route_handlers_with_stateful_port'
      : 'live_non_production_http',
    metrics: {
      totalStudentsSimulated: cohort.length,
      duplicateActiveAttempts,
      duplicateLogicalQuestions: duplicateQuestionCount,
      acknowledgedResponseLoss: acknowledgedLossCount,
      duplicateEvaluations,
      practiceIsolationViolations,
      staleSessionConflictsDetected: staleConflicts,
      idempotentSubmitRetriesVerified: idempotentRetries,
      timeExpiredPreservedAckCount: expiredPreservedCount,
      compressedQuestionPayloadBytes: compressedPayloadBytes,
    },
    sloEvaluation,
  };

  assertLoadArtifactSafe(report);
  return report;
}
