import type { NetworkTestMode } from './profiles';

export interface HttpRequestSpec {
  readonly method: 'GET' | 'POST' | 'PATCH';
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: Readonly<Record<string, unknown>>;
}

export interface StudentCbtFlowRequests {
  readonly login: HttpRequestSpec;
  readonly dashboard: HttpRequestSpec;
  readonly mocks: HttpRequestSpec;
  readonly mockDetail: HttpRequestSpec;
  readonly startAttempt: HttpRequestSpec;
  readonly makeResumeAttempt: (attemptId: string) => HttpRequestSpec;
  readonly makeResultReview: (attemptId: string) => HttpRequestSpec;
}

export interface PracticeLifecycleRequests {
  readonly start: HttpRequestSpec;
  readonly makeGetSession: (sessionId: string) => HttpRequestSpec;
  readonly makeSync: (input: {
    readonly sessionId: string;
    readonly sessionToken: string;
    readonly expectedSyncVersion: number;
    readonly responses: Readonly<Record<string, string>>;
  }) => HttpRequestSpec;
  readonly makeSubmit: (input: {
    readonly sessionId: string;
    readonly sessionToken?: string;
    readonly idempotencyKey: string;
    readonly responses: Readonly<Record<string, string>>;
  }) => HttpRequestSpec;
  readonly unifiedAnalytics: HttpRequestSpec;
}

function buildSameOriginMutationHeaders(
  targetOrigin: string,
  networkMode: NetworkTestMode,
  clientIp?: string
): Record<string, string> {
  if (clientIp && networkMode !== 'distributed_clients') {
    throw new Error(
      'Spoofed forwarding header blocked: clientIp requires explicit networkMode="distributed_clients" in non-production tests.'
    );
  }
  return {
    'Content-Type': 'application/json',
    Origin: targetOrigin,
    Referer: `${targetOrigin}/`,
    'Sec-Fetch-Site': 'same-origin',
    ...(networkMode === 'distributed_clients' && clientIp ? { 'X-Forwarded-For': clientIp } : {}),
  };
}

export function buildStudentCbtFlowRequests(input: {
  readonly targetOrigin: string;
  readonly paperId: string;
  readonly examSlug: string;
  readonly targetClass: 6 | 9;
  readonly username: string;
  readonly pin: string;
  readonly networkMode?: NetworkTestMode;
  readonly clientIp?: string;
}): StudentCbtFlowRequests {
  const origin = input.targetOrigin.replace(/\/+$/, '');
  const networkMode: NetworkTestMode = input.networkMode ?? 'shared_nat_school';
  const mutationHeaders = buildSameOriginMutationHeaders(origin, networkMode, input.clientIp);

  return {
    login: {
      method: 'POST',
      url: `${origin}/api/auth/student/login`,
      headers: mutationHeaders,
      body: {
        username: input.username,
        pin: input.pin,
        deviceLabel: 'phase5-load-vu',
      },
    },
    dashboard: {
      method: 'GET',
      url: `${origin}/api/student/dashboard`,
      headers: { Accept: 'application/json' },
    },
    mocks: {
      method: 'GET',
      url: `${origin}/api/student/mocks?targetClass=${input.targetClass}`,
      headers: { Accept: 'application/json' },
    },
    mockDetail: {
      method: 'GET',
      url: `${origin}/api/student/mocks/${encodeURIComponent(input.paperId)}`,
      headers: { Accept: 'application/json' },
    },
    startAttempt: {
      method: 'POST',
      url: `${origin}/api/attempts`,
      headers: mutationHeaders,
      body: {
        paperId: input.paperId,
        intent: 'start',
      },
    },
    makeResumeAttempt: (attemptId: string) => ({
      method: 'POST',
      url: `${origin}/api/attempts`,
      headers: mutationHeaders,
      body: {
        paperId: input.paperId,
        intent: 'resume',
        expectedAttemptId: attemptId,
      },
    }),
    makeResultReview: (attemptId: string) => ({
      method: 'GET',
      url: `${origin}/api/student/results/${encodeURIComponent(attemptId)}`,
      headers: { Accept: 'application/json' },
    }),
  };
}

export function buildPracticeLifecycleRequests(input: {
  readonly targetOrigin: string;
  readonly examSlug: string;
  readonly subjectId: string;
  readonly targetClass: 6 | 9;
  readonly questionCount: number;
}): PracticeLifecycleRequests {
  const origin = input.targetOrigin.replace(/\/+$/, '');
  const mutationHeaders = buildSameOriginMutationHeaders(origin, 'shared_nat_school');

  return {
    start: {
      method: 'POST',
      url: `${origin}/api/student/practice-sessions`,
      headers: mutationHeaders,
      body: {
        examSlug: input.examSlug,
        subjectId: input.subjectId,
        targetClass: input.targetClass,
        questionCount: input.questionCount,
        intent: 'start',
      },
    },
    makeGetSession: (sessionId: string) => ({
      method: 'GET',
      url: `${origin}/api/student/practice-sessions/${encodeURIComponent(sessionId)}`,
      headers: { Accept: 'application/json' },
    }),
    makeSync: ({ sessionId, sessionToken, expectedSyncVersion, responses }) => ({
      method: 'PATCH',
      url: `${origin}/api/student/practice-sessions/${encodeURIComponent(sessionId)}/sync`,
      headers: mutationHeaders,
      body: {
        sessionToken,
        expectedSyncVersion,
        responses: { ...responses },
      },
    }),
    makeSubmit: ({ sessionId, sessionToken, idempotencyKey, responses }) => ({
      method: 'POST',
      url: `${origin}/api/student/practice-sessions/${encodeURIComponent(sessionId)}/submit`,
      headers: {
        ...mutationHeaders,
        'Idempotency-Key': idempotencyKey,
      },
      body: {
        idempotencyKey,
        ...(sessionToken ? { sessionToken } : {}),
        responses: { ...responses },
      },
    }),
    unifiedAnalytics: {
      method: 'GET',
      url: `${origin}/api/student/analytics/unified?targetClass=${input.targetClass}`,
      headers: { Accept: 'application/json' },
    },
  };
}

export interface CbtClientSyncState {
  readonly attemptId: string;
  readonly sessionToken: string;
  readonly lastAcknowledgedVersion: number;
  readonly acknowledgedResponses: Readonly<Record<string, string>>;
  readonly acknowledgedPalette: Readonly<Record<string, string>>;
  readonly pendingResponses: Readonly<Record<string, string>>;
  readonly pendingPalette: Readonly<Record<string, string>>;
}

export function createCbtClientState(input: {
  readonly attemptId: string;
  readonly sessionToken: string;
  readonly initialSyncVersion: number;
  readonly initialResponses?: Readonly<Record<string, string>>;
  readonly initialPalette?: Readonly<Record<string, string>>;
}): CbtClientSyncState {
  return {
    attemptId: input.attemptId,
    sessionToken: input.sessionToken,
    lastAcknowledgedVersion: input.initialSyncVersion,
    acknowledgedResponses: { ...(input.initialResponses ?? {}) },
    acknowledgedPalette: { ...(input.initialPalette ?? {}) },
    pendingResponses: {},
    pendingPalette: {},
  };
}

export interface ChangedOnlySyncDelta {
  readonly changedQuestionIds: readonly string[];
  readonly sentResponses: Readonly<Record<string, string>>;
  readonly sentPalette: Readonly<Record<string, string>>;
  readonly body: {
    readonly sessionToken: string;
    readonly expectedSyncVersion: number;
    readonly responses: Readonly<Record<string, string>>;
    readonly paletteStatus: Readonly<Record<string, string>>;
  };
}

/**
 * Computes changed-only delta relative to last server-acknowledged answers.
 * Note: `PATCH /api/attempts/[id]/sync` carries full desired answer snapshot in DB
 * (`sync_attempt_responses_tx` writes `responses = COALESCE(p_responses, '{}')`),
 * while client dirty-tracking avoids redundant sync calls when no changes exist and
 * tracks exact changed IDs for durability reconciliation.
 */
export function buildChangedOnlySyncDelta(
  state: CbtClientSyncState
): ChangedOnlySyncDelta | null {
  const changedIds = new Set<string>();
  for (const [qId, opt] of Object.entries(state.pendingResponses)) {
    if (state.acknowledgedResponses[qId] !== opt) {
      changedIds.add(qId);
    }
  }
  for (const [qId, pal] of Object.entries(state.pendingPalette)) {
    if (state.acknowledgedPalette[qId] !== pal) {
      changedIds.add(qId);
    }
  }

  if (changedIds.size === 0) {
    return null;
  }

  const mergedResponses: Record<string, string> = {
    ...state.acknowledgedResponses,
    ...state.pendingResponses,
  };
  const mergedPalette: Record<string, string> = {
    ...state.acknowledgedPalette,
    ...state.pendingPalette,
  };

  return {
    changedQuestionIds: Array.from(changedIds),
    sentResponses: mergedResponses,
    sentPalette: mergedPalette,
    body: {
      sessionToken: state.sessionToken,
      expectedSyncVersion: state.lastAcknowledgedVersion,
      responses: mergedResponses,
      paletteStatus: mergedPalette,
    },
  };
}

export function markSyncAcknowledged(
  state: CbtClientSyncState,
  ackedResponses: Readonly<Record<string, string>>,
  ackedPalette: Readonly<Record<string, string>>,
  newSyncVersion: number
): CbtClientSyncState {
  const remainingResponses: Record<string, string> = {};
  for (const [qId, opt] of Object.entries(state.pendingResponses)) {
    if (ackedResponses[qId] !== opt) {
      remainingResponses[qId] = opt;
    }
  }

  const remainingPalette: Record<string, string> = {};
  for (const [qId, pal] of Object.entries(state.pendingPalette)) {
    if (ackedPalette[qId] !== pal) {
      remainingPalette[qId] = pal;
    }
  }

  return {
    attemptId: state.attemptId,
    sessionToken: state.sessionToken,
    lastAcknowledgedVersion: newSyncVersion,
    acknowledgedResponses: { ...ackedResponses },
    acknowledgedPalette: { ...ackedPalette },
    pendingResponses: remainingResponses,
    pendingPalette: remainingPalette,
  };
}
