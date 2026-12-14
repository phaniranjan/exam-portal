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
import {
  evaluateSloCompliance,
  type HttpStatusBreakdown,
  type LoadSloEvaluation,
} from './telemetry';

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
  readonly localAllowlistOverride?: readonly string[];
  readonly cbtStudents?: number;
  readonly practiceStudents: number;
  readonly concurrentStudents?: number;
  readonly syncWavesPerStudent: number;
  readonly paperId?: string;
  readonly subjectId?: string;
  readonly questionCount?: number;
  readonly perRequestTimeoutMs?: number;
  readonly abortSignal?: AbortSignal;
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
    readonly resumeOrderMismatches: number;
    readonly markedForReviewVerifiedCount: number;
    readonly postSubmitResultsVerifiedCount: number;
    readonly timeoutCount: number;
    readonly authFailureCount: number;
    readonly requestsPerSecond: number;
    readonly cancelled: boolean;
    readonly httpStatusCounts: HttpStatusBreakdown;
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

export function createFetchRouteExecutor(perRequestTimeoutMs = 10_000): RouteHttpExecutor {
  return async (spec, cookieJar) => {
    const cookieHeader = Array.from(cookieJar.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort('request_timeout'), perRequestTimeoutMs);
    try {
      const res = await fetch(spec.url, {
        method: spec.method,
        headers: {
          ...spec.headers,
          ...(cookieHeader ? { cookie: cookieHeader } : {}),
        },
        body: spec.body ? JSON.stringify(spec.body) : undefined,
        signal: controller.signal,
      });
      const anyHeaders = res.headers as unknown as { getSetCookie?: () => string[] };
      const setCookies =
        typeof anyHeaders.getSetCookie === 'function'
          ? anyHeaders.getSetCookie()
          : res.headers.get('set-cookie')
            ? [res.headers.get('set-cookie')!]
            : [];
      for (const raw of setCookies) {
        parseSetCookies(raw, cookieJar);
      }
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
    } finally {
      clearTimeout(timer);
    }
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
  const simStartMs = performance.now();
  const target = assertNonProductionTarget({
    targetUrl: input.targetUrl,
    targetEnv: input.targetEnv,
    allowStagingRun: input.allowStagingRun,
    stagingAllowlistOverride: input.stagingAllowlistOverride,
    localAllowlistOverride: input.localAllowlistOverride,
  });

  const networkMode: NetworkTestMode = input.networkMode ?? 'shared_nat_school';
  const baseExecutor = input.executor ?? createFetchRouteExecutor(input.perRequestTimeoutMs);
  const executorIsInProcess = Boolean(input.executor);

  const statusCounts = {
    status2xx: 0,
    status401: 0,
    status403: 0,
    status409: 0,
    status422: 0,
    status429: 0,
    status5xx: 0,
    statusOther: 0,
  };
  let timeoutCount = 0;
  let authFailureCount = 0;
  let totalHttpRequests = 0;

  const executor: RouteHttpExecutor = async (spec, cookieJar) => {
    if (input.abortSignal?.aborted) {
      throw new Error('Load simulation aborted');
    }
    totalHttpRequests += 1;
    try {
      const res = await baseExecutor(spec, cookieJar);
      if (res.status >= 200 && res.status < 300) statusCounts.status2xx += 1;
      else if (res.status === 401) {
        statusCounts.status401 += 1;
        authFailureCount += 1;
      } else if (res.status === 403) {
        statusCounts.status403 += 1;
        authFailureCount += 1;
      } else if (res.status === 409) statusCounts.status409 += 1;
      else if (res.status === 422) statusCounts.status422 += 1;
      else if (res.status === 429) statusCounts.status429 += 1;
      else if (res.status >= 500) statusCounts.status5xx += 1;
      else statusCounts.statusOther += 1;
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/timeout|abort/i.test(msg)) {
        timeoutCount += 1;
      }
      throw err;
    }
  };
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
  let syncRetriesTotal = 0;
  let unacknowledgedSyncRequests = 0;
  let acknowledgedLossCount = 0;
  let duplicateQuestionCount = 0;
  let staleConflicts = 0;
  let idempotentRetries = 0;
  let expiredPreservedCount = 0;
  let resumeOrderMismatches = 0;
  let markedForReviewVerifiedCount = 0;
  let postSubmitResultsVerifiedCount = 0;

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

    const mockDetailTimed = await timedCall(() => executor(reqs.mockDetail, jar));
    if (mockDetailTimed.response.status === 200) {
      dashboardLatencies.push(mockDetailTimed.elapsedMs);
      input.onPayloadInspected?.('mockDetail', mockDetailTimed.response.body);
    }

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
      readonly questionOptionOrders?: Readonly<Record<string, readonly string[]>>;
    };

    if (startBody.questionOrder) {
      const uniqueQ = new Set(startBody.questionOrder);
      if (uniqueQ.size !== startBody.questionOrder.length) {
        duplicateQuestionCount += startBody.questionOrder.length - uniqueQ.size;
      }

      if (studentIdx % 4 === 0) {
        const resumeTimed = await timedCall(() =>
          executor(reqs.makeResumeAttempt(startBody.attemptId), jar)
        );
        if (resumeTimed.response.status === 200 && resumeTimed.response.body) {
          input.onPayloadInspected?.('attemptResume', resumeTimed.response.body);
          const rBody = resumeTimed.response.body as {
            readonly questionOrder?: readonly string[];
            readonly questionOptionOrders?: Readonly<Record<string, readonly string[]>>;
          };
          if (
            JSON.stringify(rBody.questionOrder ?? []) !== JSON.stringify(startBody.questionOrder) ||
            JSON.stringify(rBody.questionOptionOrders ?? {}) !==
              JSON.stringify(startBody.questionOptionOrders ?? {})
          ) {
            resumeOrderMismatches += 1;
          }
        }
      }
    }

    let syncState = createCbtClientState({
      attemptId: startBody.attemptId,
      sessionToken: startBody.activeSessionToken,
      initialSyncVersion: startBody.lastSyncVersion,
    });

    const expectedPersistedResponses: Record<string, string> = {};

    for (let w = 0; w < input.syncWavesPerStudent; w++) {
      if (input.abortSignal?.aborted) break;
      const qId = questionIds[w % questionIds.length]!;
      const choice = (['A', 'B', 'C', 'D'] as const)[(studentIdx + w) % 4]!;
      const paletteState = w % 2 === 1 ? 'marked_for_review' : 'answered';
      syncState = {
        ...syncState,
        pendingResponses: { ...syncState.pendingResponses, [qId]: choice },
        pendingPalette: { ...syncState.pendingPalette, [qId]: paletteState },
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
        let waveAcked = false;
        let expectedPrevVer = syncState.lastAcknowledgedVersion;
        for (let attemptIdx = 0; attemptIdx < 2 && !waveAcked; attemptIdx++) {
          syncRequestsTotal += 1;
          if (attemptIdx > 0) {
            syncRetriesTotal += 1;
          }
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
                body: {
                  ...delta.body,
                  expectedSyncVersion: expectedPrevVer,
                },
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
            if (Object.values(delta.sentPalette).includes('marked_for_review')) {
              markedForReviewVerifiedCount += 1;
            }
            waveAcked = true;
          } else if (syncTimed.response.status === 409) {
            syncConflictsTotal += 1;
            const conflictVer = Number(
              (syncTimed.response.body as Record<string, unknown> | null)?.currentSyncVersion
            );
            if (Number.isInteger(conflictVer) && conflictVer >= 0) {
              expectedPrevVer = conflictVer;
            }
          } else {
            syncRejectionsTotal += 1;
          }
        }
        if (!waveAcked) {
          unacknowledgedSyncRequests += 1;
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
    const resultRes = await timedCall(() => executor(reqs.makeResultReview(startBody.attemptId), jar));
    if (resultRes.response.status === 200) {
      postSubmitResultsVerifiedCount += 1;
    }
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

    const pGet = await timedCall(() => executor(pReqs.makeGetSession(pBody.sessionId), jar));
    practiceLatencies.push(pGet.elapsedMs);
    if (pGet.response.status === 200) {
      input.onPayloadInspected?.('practiceSessionGet', pGet.response.body);
    }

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

    const pAnalytics = await timedCall(() => executor(pReqs.unifiedAnalytics, jar));
    if (pAnalytics.response.status === 200) {
      practiceLatencies.push(pAnalytics.elapsedMs);
    }
  };

  let cancelled = Boolean(input.abortSignal?.aborted);
  try {
    await Promise.all([
      ...cbtCohort.map((s, idx) => runSingleCbtStudent(s, idx)),
      ...practiceCohort.map((s, idx) => runSinglePracticeStudent(s, idx)),
    ]);
  } catch (err) {
    if (input.abortSignal?.aborted) {
      cancelled = true;
    } else {
      throw err;
    }
  }

  const elapsedSeconds = Math.max(0.001, (performance.now() - simStartMs) / 1000);
  const requestsPerSecond = Number((totalHttpRequests / elapsedSeconds).toFixed(2));
  const postState = input.inspectInvariants?.();
  const duplicateActiveAttempts = postState?.duplicateActiveAttempts ?? 0;
  const duplicateEvaluations = postState?.duplicateEvaluations ?? 0;
  const practiceIsolationViolations = postState?.practiceRowsStoredInAttempts ?? 0;

  const sloEvaluation = evaluateSloCompliance({
    profileId: input.profileId,
    targetEnv: target.targetEnv,
    executed: true,
    cancelled,
    requestsPerSecond,
    timeoutCount,
    authFailureCount,
    syncRetriesTotal,
    httpStatusCounts: statusCounts,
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
      resumeOrderMismatches,
      markedForReviewVerifiedCount,
      postSubmitResultsVerifiedCount,
      timeoutCount,
      authFailureCount,
      requestsPerSecond,
      cancelled,
      httpStatusCounts: statusCounts,
    },
    sloEvaluation,
  };

  assertLoadArtifactSafe(report);
  return report;
}
