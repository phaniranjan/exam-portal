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
  durationMinutes: number;
  activeSessionToken: string;
  responses: Record<string, string>;
  paletteStatus: Record<string, string>;
  lastSyncVersion: number;
  resumed: boolean;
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

export async function startAttemptSession(
  paperId: string,
  fetchImpl: typeof fetch = fetch
): Promise<StartAttemptOutcome> {
  const res = await fetchImpl('/api/attempts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paperId }),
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
      durationMinutes: Number(raw.durationMinutes ?? 25),
      activeSessionToken: raw.activeSessionToken,
      responses: toStringRecord(raw.responses),
      paletteStatus: toStringRecord(raw.paletteStatus),
      lastSyncVersion: raw.lastSyncVersion,
      resumed: Boolean(raw.resumed),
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
