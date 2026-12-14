import { gzipSync } from 'node:zlib';
import {
  assertNonProductionTarget,
  type LoadProfileId,
  type LoadTargetEnvironment,
  type NetworkTestMode,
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
  readonly runPrefix?: string;
  readonly targetUrl: string;
  readonly targetEnv: LoadTargetEnvironment;
  readonly networkMode?: NetworkTestMode;
  readonly allowRateLimitBlocks?: boolean;
  readonly allowStagingRun?: boolean;
  readonly stagingAllowlistOverride?: readonly string[];
  readonly cbtStudents?: number;
  readonly practiceStudents: number;
  readonly concurrentStudents?: number;
  readonly syncWavesPerStudent: number;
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
  readonly networkMode: NetworkTestMode;
  readonly environmentMode:
    | 'in_process_route_handlers_with_stateful_port'
    | 'live_non_production_http';
  readonly metrics: {
    readonly totalStudentsSimulated: number;
    readonly cbtStudentsSimulated: number;
    readonly practiceStudentsSimulated: number;
    readonly loginSuccessCount: number;
    readonly loginRateLimitedCount: number;
    readonly duplicateActiveAttempts: number;
    readonly duplicateLogicalQuestions: number;
    readonly syncRequestsTotal: number;
    readonly syncAcknowledgedTotal: number;
    readonly syncConflictsTotal: number;
    readonly syncRejectionsTotal: number;
    readonly syncRetriesTotal: number;
    readonly unacknowledgedSyncRequests: number;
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

function isValidSyncAck(
  res: RouteHttpResponse,
  expectedAttemptId: string,
  expectedPrevVersion: number
): res is RouteHttpResponse & {
  readonly body: { readonly attemptId: string; readonly lastSyncVersion: number };
} {
  if (res.status !== 200 || !res.body || typeof res.body !== 'object') return false;
  const body = res.body as Record<string, unknown>;
  return (
    body.attemptId === expectedAttemptId &&
    Number(body.lastSyncVersion) === expectedPrevVersion + 1
  );
}

export async function runConcurrentCbtLoadSimulation(
  input: ConcurrentSimulationInput
): Promise<ConcurrentSimulationReport> {
  const target = assertNonProductionTarget({
    targetUrl: input.targetUrl,
    targetEnv: input.targetEnv,
    allowStagingRun: input.allowStagingRun,
    stagingAllowlistOverride: input.stagingAllowlistOverride,
  });

  const networkMode: NetworkTestMode = input.networkMode ?? 'shared_nat_school';
  const executor = input.executor ?? createFetchRouteExecutor();
  const executorIsInProcess = Boolean(input.executor);
  const runPrefix = input.runPrefix ?? 'sim';
  const cbtCount = input.cbtStudents ?? input.concurrentStudents ?? 10;
  const practiceCount = input.practiceStudents;
  const totalCohortSize = cbtCount + practiceCount;

  const paperFixture = buildSyntheticPaperFixture({
    examSlug: 'aissee',
    targetClass: 6,
    questionCount: input.questionCount ?? 50,
    runPrefix,
  });
  const effectivePaperId = input.paperId ?? paperFixture.paperId;
  const effectiveSubjectId = input.subjectId ?? paperFixture.subjectId;
  const fullCohort = buildSyntheticStudentCohort({
    count: totalCohortSize,
    runPrefix,
    targetClass: 6,
  });
  // Disjoint account slices: [0 .. cbtCount-1] for CBT, [cbtCount .. total-1] for Practice
  const cbtCohort = fullCohort.slice(0, cbtCount);
  const practiceCohort = fullCohort.slice(cbtCount, cbtCount + practiceCount);

  const compressedPayloadBytes = gzipSync(
    Buffer.from(JSON.stringify(paperFixture.publicPaperBundle), 'utf8')
  ).byteLength;

  const dashboardLatencies: number[] = [];
  const firstQuestionLatencies: number[] = [];
  const syncLatencies: number[] = [];
  const submitLatencies: number[] = [];
  const practiceLatencies: number[] = [];

  let loginSuccessCount = 0;
  let loginRateLimitedCount = 0;
  let syncRequestsTotal = 0;
  let syncAcknowledgedTotal = 0;
  let syncConflictsTotal = 0;
  let syncRejectionsTotal = 0;
  const syncRetriesTotal = 0;
  let unacknowledgedSyncRequests = 0;
  let acknowledgedLossCount = 0;
  let duplicateQuestionCount = 0;
  let staleConflicts = 0;
  let idempotentRetries = 0;
  let expiredPreservedCount = 0;

  const questionIds = paperFixture.questions.map((q) => q.id);
  const pin = getSyntheticDefaultPin();

  const runSingleCbtStudent = async (
    student: (typeof cbtCohort)[number],
    studentIdx: number
  ): Promise<void> => {
    const jar = new Map<string, string>();
    const syntheticIp =
      networkMode === 'distributed_clients'
        ? `198.51.${Math.floor(studentIdx / 250) + 1}.${(studentIdx % 250) + 1}`
        : undefined;
    const reqs = buildStudentCbtFlowRequests({
      targetOrigin: target.origin,
      paperId: effectivePaperId,
      examSlug: paperFixture.examSlug,
      targetClass: 6,
      username: student.username,
      pin,
      networkMode,
      clientIp: syntheticIp,
    });

    const loginTimed = await timedCall(() => executor(reqs.login, jar));
    if (loginTimed.response.status === 429 && input.allowRateLimitBlocks) {
      loginRateLimitedCount += 1;
      return;
    }
    if (loginTimed.response.status !== 200) {
      throw new Error(`Student ${student.username} login failed with ${loginTimed.response.status}`);
    }
    loginSuccessCount += 1;

    const dashTimed = await timedCall(() => executor(reqs.dashboard, jar));
    if (dashTimed.response.status !== 200) {
      throw new Error(`Dashboard failed for ${student.username}: ${dashTimed.response.status}`);
    }
    dashboardLatencies.push(dashTimed.elapsedMs);
    input.onPayloadInspected?.('dashboard', dashTimed.response.body);

    const mocksTimed = await timedCall(() => executor(reqs.mocks, jar));
    if (mocksTimed.response.status !== 200) {
      throw new Error(`Mocks failed for ${student.username}: ${mocksTimed.response.status}`);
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
      throw new Error(`Start attempt failed for ${student.username}: ${primaryStart.status}`);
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

      // Stale multi-tab conflict probe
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
        syncRequestsTotal += 1;
        const expectedPrevVer = syncState.lastAcknowledgedVersion;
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
        if (isValidSyncAck(syncTimed.response, startBody.attemptId, expectedPrevVer)) {
          syncAcknowledgedTotal += 1;
          syncState = markSyncAcknowledged(
            syncState,
            delta.sentResponses,
            delta.sentPalette,
            syncTimed.response.body.lastSyncVersion
          );
          Object.assign(expectedPersistedResponses, delta.sentResponses);
        } else {
          unacknowledgedSyncRequests += 1;
          if (syncTimed.response.status === 409) syncConflictsTotal += 1;
          else syncRejectionsTotal += 1;
        }
      }
    }

    const isExpiryCohort = studentIdx < Math.max(5, Math.floor(cbtCohort.length * 0.2));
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
      readonly answerKey?: readonly { readonly questionId: string; readonly userOption: string | null }[];
    };
    const answerKeyList = Array.isArray(submitBody?.answerKey) ? submitBody.answerKey : null;
    if (!answerKeyList || answerKeyList.length === 0) {
      acknowledgedLossCount += Math.max(1, Object.keys(expectedPersistedResponses).length);
    } else {
      const answerByQ = new Map(answerKeyList.map((item) => [item.questionId, item.userOption]));
      for (const [qId, ackOpt] of Object.entries(expectedPersistedResponses)) {
        if (answerByQ.get(qId) !== ackOpt) {
          acknowledgedLossCount += 1;
        }
      }
    }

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
  };

  const runSinglePracticeStudent = async (
    student: (typeof practiceCohort)[number],
    practiceIdx: number
  ): Promise<void> => {
    const jar = new Map<string, string>();
    const syntheticIp =
      networkMode === 'distributed_clients'
        ? `198.51.${Math.floor((cbtCount + practiceIdx) / 250) + 1}.${((cbtCount + practiceIdx) % 250) + 1}`
        : undefined;
    const authReqs = buildStudentCbtFlowRequests({
      targetOrigin: target.origin,
      paperId: effectivePaperId,
      examSlug: paperFixture.examSlug,
      targetClass: 6,
      username: student.username,
      pin,
      networkMode,
      clientIp: syntheticIp,
    });

    const loginRes = await executor(authReqs.login, jar);
    if (loginRes.status === 429 && input.allowRateLimitBlocks) {
      loginRateLimitedCount += 1;
      return;
    }
    if (loginRes.status !== 200) {
      throw new Error(`Practice student ${student.username} login failed with ${loginRes.status}`);
    }
    loginSuccessCount += 1;

    const pReqs = buildPracticeLifecycleRequests({
      targetOrigin: target.origin,
      examSlug: paperFixture.examSlug,
      subjectId: effectiveSubjectId,
      targetClass: 6,
      questionCount: 5,
    });
    const pStart = await timedCall(() => executor(pReqs.start, jar));
    practiceLatencies.push(pStart.elapsedMs);
    if (pStart.response.status !== 200 && pStart.response.status !== 201) {
      throw new Error(`Practice start failed: ${pStart.response.status}`);
    }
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
    if (
      pSync.response.status !== 200 ||
      Number((pSync.response.body as Record<string, unknown> | null)?.lastSyncVersion) !==
        pBody.lastSyncVersion + 1
    ) {
      throw new Error(`Practice sync failed acknowledgement check: ${pSync.response.status}`);
    }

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
    if (pSubmit.response.status !== 200) {
      throw new Error(`Practice submit failed: ${pSubmit.response.status}`);
    }
  };

  await Promise.all([
    ...cbtCohort.map((s, idx) => runSingleCbtStudent(s, idx)),
    ...practiceCohort.map((s, idx) => runSinglePracticeStudent(s, idx)),
  ]);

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
    unacknowledgedSyncRequests,
    duplicateEvaluations,
  });

  const report: ConcurrentSimulationReport = {
    executed: true,
    profileId: input.profileId,
    networkMode,
    environmentMode: executorIsInProcess
      ? 'in_process_route_handlers_with_stateful_port'
      : 'live_non_production_http',
    metrics: {
      totalStudentsSimulated: totalCohortSize,
      cbtStudentsSimulated: cbtCohort.length,
      practiceStudentsSimulated: practiceCohort.length,
      loginSuccessCount,
      loginRateLimitedCount,
      duplicateActiveAttempts,
      duplicateLogicalQuestions: duplicateQuestionCount,
      syncRequestsTotal,
      syncAcknowledgedTotal,
      syncConflictsTotal,
      syncRejectionsTotal,
      syncRetriesTotal,
      unacknowledgedSyncRequests,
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
