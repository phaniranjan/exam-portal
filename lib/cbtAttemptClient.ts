import {
  parseEvaluatedAttemptReview,
  type EvaluatedAttemptReview,
} from '@/src/application/dto/exam';

export interface ClientAttemptSession {
  attemptId: string;
  paperId: string;
  status: string;
  startedAt: string;
  expiresAt: string;
  serverTime?: string;
  durationMinutes: number;
  activeSessionToken: string;
  responses: Record<string, string>;
  paletteStatus: Record<string, string>;
  lastSyncVersion: number;
  resumed: boolean;
  questionOrder?: string[] | null;
  questionOptionOrders?: Record<string, string[]> | null;
}

export type StartAttemptOutcome =
  | { kind: 'active'; session: ClientAttemptSession }
  | { kind: 'unauthenticated' }
  | { kind: 'service_unavailable' }
  | { kind: 'error'; status: number; message: string };

export type SyncAttemptOutcome =
  | {
      kind: 'synced';
      lastSyncVersion: number;
      syncedAt: string;
      expiresAt: string;
    }
  | { kind: 'conflict'; message: string }
  | { kind: 'expired'; message: string }
  | { kind: 'unauthenticated'; message: string }
  | { kind: 'error'; status: number; message: string };

export type SubmitAttemptOutcome =
  | { kind: 'evaluated'; review: EvaluatedAttemptReview }
  | { kind: 'conflict'; message: string }
  | { kind: 'unauthenticated'; message: string }
  | { kind: 'error'; status: number; message: string };

export interface ResponseSnapshot {
  responses: Record<string, string>;
  paletteStatus: Record<string, string>;
}

export interface ManualSubmitFlowInput {
  attemptId: string;
  sessionToken: string;
  idempotencyKey: string;
  expectedSyncVersion: number;
  pendingResponses: Record<string, string>;
  pendingPaletteStatus: Record<string, string>;
  lastAcknowledgedSnapshot: ResponseSnapshot;
  hasPendingChanges: boolean;
  inFlightSyncPromise?: Promise<unknown> | null;
  getSyncVersion?: () => number;
  getHasPendingChanges?: () => boolean;
  getLastAcknowledgedSnapshot?: () => ResponseSnapshot;
  onSyncAcknowledged?: (newVersion: number, snapshot: ResponseSnapshot) => void;
  fetchImpl?: typeof fetch;
}

export interface ExpirySubmitFlowInput {
  attemptId: string;
  sessionToken: string;
  idempotencyKey: string;
  getLastAcknowledgedSnapshot: () => ResponseSnapshot;
  inFlightSyncPromise?: Promise<unknown> | null;
  fetchImpl?: typeof fetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toStringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string') {
      result[k] = v;
    }
  }
  return result;
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const json: unknown = await res.json();
    if (isRecord(json) && typeof json.error === 'string' && json.error.trim().length > 0) {
      return json.error;
    }
  } catch {
    // Ignore non-JSON error responses
  }
  return fallback;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function getAttemptStorageKey(paperId: string, attemptId?: string | null): string {
  const normalizedAttemptId = attemptId?.trim();
  if (normalizedAttemptId) {
    return `cbt_attempt_${paperId}::${normalizedAttemptId}`;
  }
  return `cbt_attempt_${paperId}`;
}

export function getOrPersistAttemptIdempotencyKey(
  attemptId: string,
  generateKey: () => string,
  storage?: StorageLike | null
): string {
  const normalizedAttemptId = attemptId.trim();
  const storageKey = `cbt_submit_key_${normalizedAttemptId}`;
  if (storage) {
    try {
      const existing = storage.getItem(storageKey);
      if (existing && existing.trim().length > 0) {
        return existing.trim();
      }
      const created = generateKey();
      storage.setItem(storageKey, created);
      return created;
    } catch {
      // Fallback to in-memory generated key when storage quota/access throws
    }
  }
  return generateKey();
}

export function clearPersistedAttemptIdempotencyKey(
  attemptId: string,
  storage?: StorageLike | null
): void {
  const normalizedAttemptId = attemptId.trim();
  if (!normalizedAttemptId || !storage) return;
  try {
    storage.removeItem(`cbt_submit_key_${normalizedAttemptId}`);
  } catch {
    // Ignore storage cleanup errors
  }
}

export async function startAttemptSession(
  paperId: string,
  fetchImpl: typeof fetch = fetch,
  options?: {
    readonly intent?: 'start' | 'resume';
    readonly expectedAttemptId?: string;
  }
): Promise<StartAttemptOutcome> {
  const res = await fetchImpl('/api/attempts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      paperId,
      ...(options?.intent ? { intent: options.intent } : {}),
      ...(options?.expectedAttemptId ? { expectedAttemptId: options.expectedAttemptId } : {}),
    }),
  });

  if (res.status === 401) {
    return { kind: 'unauthenticated' };
  }
  if (res.status === 503) {
    return { kind: 'service_unavailable' };
  }
  if (!res.ok) {
    return {
      kind: 'error',
      status: res.status,
      message: await readErrorMessage(res, 'Failed to start exam attempt session.'),
    };
  }

  const raw: unknown = await res.json();
  if (
    !isRecord(raw) ||
    typeof raw.attemptId !== 'string' ||
    typeof raw.paperId !== 'string' ||
    typeof raw.startedAt !== 'string' ||
    typeof raw.expiresAt !== 'string' ||
    typeof raw.activeSessionToken !== 'string' ||
    typeof raw.lastSyncVersion !== 'number'
  ) {
    return {
      kind: 'error',
      status: res.status,
      message: 'Server returned an incomplete attempt session payload.',
    };
  }

  return {
    kind: 'active',
    session: {
      attemptId: raw.attemptId,
      paperId: raw.paperId,
      status: typeof raw.status === 'string' ? raw.status : 'IN_PROGRESS',
      startedAt: raw.startedAt,
      expiresAt: raw.expiresAt,
      serverTime: typeof raw.serverTime === 'string' ? raw.serverTime : undefined,
      durationMinutes: Number(raw.durationMinutes ?? 25),
      activeSessionToken: raw.activeSessionToken,
      responses: toStringRecord(raw.responses),
      paletteStatus: toStringRecord(raw.paletteStatus),
      lastSyncVersion: raw.lastSyncVersion,
      resumed: Boolean(raw.resumed),
      questionOrder: Array.isArray(raw.questionOrder)
        ? raw.questionOrder.filter((id): id is string => typeof id === 'string')
        : null,
      questionOptionOrders: isRecord(raw.questionOptionOrders)
        ? parseOptionOrdersRecord(raw.questionOptionOrders)
        : null,
    },
  };
}

export async function syncAttemptSession(
  input: {
    attemptId: string;
    sessionToken: string;
    expectedSyncVersion: number;
    responses: Record<string, string>;
    paletteStatus: Record<string, string>;
  },
  fetchImpl: typeof fetch = fetch
): Promise<SyncAttemptOutcome> {
  const res = await fetchImpl(`/api/attempts/${encodeURIComponent(input.attemptId)}/sync`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionToken: input.sessionToken,
      expectedSyncVersion: input.expectedSyncVersion,
      responses: input.responses,
      paletteStatus: input.paletteStatus,
    }),
  });

  if (res.status === 401) {
    return {
      kind: 'unauthenticated',
      message: await readErrorMessage(res, 'Session expired. Please sign in again.'),
    };
  }
  if (res.status === 409) {
    return {
      kind: 'conflict',
      message: await readErrorMessage(res, 'Session or sync version conflict detected.'),
    };
  }
  if (res.status === 422) {
    return {
      kind: 'expired',
      message: await readErrorMessage(res, 'Attempt deadline has expired on the server.'),
    };
  }
  if (!res.ok) {
    return {
      kind: 'error',
      status: res.status,
      message: await readErrorMessage(res, 'Unable to synchronize responses.'),
    };
  }

  const raw: unknown = await res.json();
  if (
    !isRecord(raw) ||
    typeof raw.lastSyncVersion !== 'number' ||
    typeof raw.syncedAt !== 'string' ||
    typeof raw.expiresAt !== 'string'
  ) {
    return {
      kind: 'error',
      status: 200,
      message: 'Invalid sync acknowledgement returned by server.',
    };
  }

  return {
    kind: 'synced',
    lastSyncVersion: raw.lastSyncVersion,
    syncedAt: raw.syncedAt,
    expiresAt: raw.expiresAt,
  };
}

export async function submitAttemptSession(
  input: {
    attemptId: string;
    sessionToken: string;
    idempotencyKey: string;
    responses: Record<string, string>;
    paletteStatus: Record<string, string>;
  },
  fetchImpl: typeof fetch = fetch
): Promise<SubmitAttemptOutcome> {
  const res = await fetchImpl(`/api/attempts/${encodeURIComponent(input.attemptId)}/submit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': input.idempotencyKey,
    },
    body: JSON.stringify({
      idempotencyKey: input.idempotencyKey,
      sessionToken: input.sessionToken,
      responses: input.responses,
      paletteStatus: input.paletteStatus,
    }),
  });

  if (res.status === 401) {
    return {
      kind: 'unauthenticated',
      message: await readErrorMessage(
        res,
        'Please sign in to submit and evaluate your official test attempt.'
      ),
    };
  }
  if (res.status === 409) {
    return {
      kind: 'conflict',
      message: await readErrorMessage(
        res,
        'Attempt submission conflict detected. Refresh or check your submitted results.'
      ),
    };
  }
  if (!res.ok) {
    return {
      kind: 'error',
      status: res.status,
      message: await readErrorMessage(
        res,
        'Unable to evaluate test on the server. Please try submitting again.'
      ),
    };
  }

  const rawPayload: unknown = await res.json();
  const validated = parseEvaluatedAttemptReview(rawPayload);
  if (!validated) {
    return {
      kind: 'error',
      status: 200,
      message: 'Server returned an invalid or incomplete evaluation response. Please try again.',
    };
  }

  return { kind: 'evaluated', review: validated };
}

export async function submitDevDemoPaper(
  input: {
    paperId: string;
    idempotencyKey: string;
    responses: Record<string, string>;
    paletteStatus: Record<string, string>;
  },
  fetchImpl: typeof fetch = fetch
): Promise<SubmitAttemptOutcome> {
  const res = await fetchImpl('/api/submit-test', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': input.idempotencyKey,
    },
    body: JSON.stringify({
      paperId: input.paperId,
      idempotencyKey: input.idempotencyKey,
      responses: input.responses,
      paletteStatus: input.paletteStatus,
    }),
  });

  if (!res.ok) {
    return {
      kind: 'error',
      status: res.status,
      message: await readErrorMessage(
        res,
        'Unable to evaluate test on the server. Please try submitting again.'
      ),
    };
  }

  const rawPayload: unknown = await res.json();
  const validated = parseEvaluatedAttemptReview(rawPayload);
  if (!validated) {
    return {
      kind: 'error',
      status: 200,
      message: 'Server returned an invalid or incomplete evaluation response. Please try again.',
    };
  }

  return { kind: 'evaluated', review: validated };
}


/**
 * Coordinates manual submission so it cannot race with an in-flight sync:
 * 1) waits for any active sync request to settle,
 * 2) flushes remaining local edits and waits for server acknowledgement,
 * 3) if deadline expired during flush, falls back cleanly to submitting ONLY
 *    the last server-acknowledged snapshot.
 */
export async function executeManualSubmitFlow(
  input: ManualSubmitFlowInput
): Promise<SubmitAttemptOutcome> {
  const fetchFn = input.fetchImpl ?? fetch;

  if (input.inFlightSyncPromise) {
    try {
      await input.inFlightSyncPromise;
    } catch {
      // Previous transient sync failure leaves lastAcknowledgedSnapshot intact
    }
  }

  const syncVersion = input.getSyncVersion?.() ?? input.expectedSyncVersion;
  const stillPending = input.getHasPendingChanges?.() ?? input.hasPendingChanges;
  const lastAck = input.getLastAcknowledgedSnapshot?.() ?? input.lastAcknowledgedSnapshot;

  let snapshotToSubmit: ResponseSnapshot = lastAck;

  if (stillPending) {
    const pendingSnapshot: ResponseSnapshot = {
      responses: input.pendingResponses,
      paletteStatus: input.pendingPaletteStatus,
    };
    const syncOutcome = await syncAttemptSession(
      {
        attemptId: input.attemptId,
        sessionToken: input.sessionToken,
        expectedSyncVersion: syncVersion,
        responses: pendingSnapshot.responses,
        paletteStatus: pendingSnapshot.paletteStatus,
      },
      fetchFn
    );

    if (syncOutcome.kind === 'synced') {
      input.onSyncAcknowledged?.(syncOutcome.lastSyncVersion, pendingSnapshot);
      snapshotToSubmit = pendingSnapshot;
    } else if (syncOutcome.kind === 'expired') {
      snapshotToSubmit = lastAck;
    } else if (syncOutcome.kind === 'conflict') {
      return { kind: 'conflict', message: syncOutcome.message };
    } else if (syncOutcome.kind === 'unauthenticated') {
      return { kind: 'unauthenticated', message: syncOutcome.message };
    } else {
      return {
        kind: 'error',
        status: syncOutcome.status,
        message:
          'Could not synchronize your latest answers before submitting. Your answers remain saved locally; please retry.',
      };
    }
  }

  return submitAttemptSession(
    {
      attemptId: input.attemptId,
      sessionToken: input.sessionToken,
      idempotencyKey: input.idempotencyKey,
      responses: snapshotToSubmit.responses,
      paletteStatus: snapshotToSubmit.paletteStatus,
    },
    fetchFn
  );
}

function parseOptionOrdersRecord(raw: Record<string, unknown>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [questionId, value] of Object.entries(raw)) {
    if (Array.isArray(value)) {
      const cleaned = value.filter((item): item is string => typeof item === 'string');
      if (cleaned.length > 0) {
        out[questionId] = cleaned;
      }
    }
  }
  return out;
}

/**
 * Coordinates expiry submission so unacknowledged local edits are never flushed
 * at or after deadline; waits for any in-flight sync to settle and submits only
 * the last server-acknowledged snapshot.
 */
export async function executeExpirySubmitFlow(
  input: ExpirySubmitFlowInput
): Promise<SubmitAttemptOutcome> {
  const fetchFn = input.fetchImpl ?? fetch;

  if (input.inFlightSyncPromise) {
    try {
      await input.inFlightSyncPromise;
    } catch {
      // Preserve last server-acknowledged snapshot on failed/rejected in-flight sync
    }
  }

  const lastAck = input.getLastAcknowledgedSnapshot();
  return submitAttemptSession(
    {
      attemptId: input.attemptId,
      sessionToken: input.sessionToken,
      idempotencyKey: input.idempotencyKey,
      responses: lastAck.responses,
      paletteStatus: lastAck.paletteStatus,
    },
    fetchFn
  );
}
