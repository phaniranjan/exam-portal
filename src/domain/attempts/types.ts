export type AttemptStatus = 'CREATED' | 'IN_PROGRESS' | 'SUBMITTED' | 'EVALUATED';

export type SubmissionReason = 'USER_SUBMITTED' | 'TIME_EXPIRED';

/**
 * Authoritative timestamp provided by the server/application boundary.
 * String values must be ISO-8601 UTC/offset datetimes (e.g. `2026-12-10T10:00:00.000Z`).
 */
export type TimestampInput = string | Date;

export interface AttemptState {
  readonly id: string;
  readonly userId: string;
  readonly paperVersionId: string;
  readonly status: AttemptStatus;
  readonly durationMinutes: number;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly expiresAt: string | null;
  readonly submittedAt: string | null;
  readonly evaluatedAt: string | null;
  readonly submissionReason: SubmissionReason | null;
  readonly activeSessionToken: string | null;
}

export interface CreateAttemptInput {
  readonly attemptId: string;
  readonly userId: string;
  readonly paperVersionId: string;
  readonly durationMinutes: number;
  readonly createdAt: TimestampInput;
}

export interface StartAttemptInput {
  readonly attempt: AttemptState;
  readonly actorUserId: string;
  readonly activeSessionToken: string;
  readonly startedAt: TimestampInput;
  /** Optional exam availability window end; expiresAt is min(startedAt + duration, maxWindowEndsAt). */
  readonly maxWindowEndsAt?: TimestampInput;
}

export interface ValidateAttemptSessionInput {
  readonly attempt: AttemptState;
  readonly actorUserId: string;
  readonly sessionToken: string;
  readonly now: TimestampInput;
}

export interface SubmitAttemptManuallyInput {
  readonly attempt: AttemptState;
  readonly actorUserId: string;
  readonly sessionToken: string;
  readonly submittedAt: TimestampInput;
}

export interface SubmitAttemptOnExpiryInput {
  readonly attempt: AttemptState;
  readonly now: TimestampInput;
  /** Optional caller ownership check when triggered by a user-facing endpoint. */
  readonly actorUserId?: string;
  /** Optional session check when triggered by an active tab. */
  readonly sessionToken?: string;
}

export interface MarkAttemptEvaluatedInput {
  readonly attempt: AttemptState;
  readonly evaluatedAt: TimestampInput;
  readonly actorUserId?: string;
}

export interface AttemptTransitionResult {
  readonly attempt: AttemptState;
  readonly previousStatus: AttemptStatus;
  readonly currentStatus: AttemptStatus;
  readonly occurredAt: string;
}
