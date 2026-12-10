import {
  AttemptExpiredError,
  AttemptOwnershipError,
  InvalidAttemptInputError,
  InvalidAttemptTransitionError,
  SessionConflictError,
} from './errors';
import type {
  AttemptState,
  AttemptStatus,
  AttemptTransitionResult,
  CreateAttemptInput,
  MarkAttemptEvaluatedInput,
  StartAttemptInput,
  SubmissionReason,
  SubmitAttemptManuallyInput,
  SubmitAttemptOnExpiryInput,
  TimestampInput,
  ValidateAttemptSessionInput,
} from './types';

const ISO_WITH_TZ_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;

const MS_PER_MINUTE = 60_000;

interface ParsedTimestamp {
  readonly epochMs: number;
  readonly iso: string;
}

function assertNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidAttemptInputError(`${fieldName} must be a non-empty string.`);
  }
  return value;
}

function parseTimestamp(value: TimestampInput, fieldName: string): ParsedTimestamp {
  if (value instanceof Date) {
    const epochMs = value.getTime();
    if (!Number.isFinite(epochMs)) {
      throw new InvalidAttemptInputError(`${fieldName} must be a valid Date.`);
    }
    return { epochMs, iso: new Date(epochMs).toISOString() };
  }

  if (typeof value !== 'string') {
    throw new InvalidAttemptInputError(
      `${fieldName} must be an ISO-8601 timestamp string with timezone or a valid Date.`
    );
  }

  const trimmed = value.trim();
  const match = ISO_WITH_TZ_REGEX.exec(trimmed);
  if (!match) {
    throw new InvalidAttemptInputError(
      `${fieldName} must be a valid ISO-8601 timestamp including UTC 'Z' or offset.`
    );
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fraction = match[7] ?? '';
  const tzToken = match[8];
  const tzSign = match[9];
  const tzHour = match[10] ? Number(match[10]) : 0;
  const tzMinute = match[11] ? Number(match[11]) : 0;

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    tzHour > 23 ||
    tzMinute > 59
  ) {
    throw new InvalidAttemptInputError(`${fieldName} contains out-of-range date/time components.`);
  }

  // Verify calendar date did not overflow (e.g. rejecting Feb 30 or Apr 31).
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    throw new InvalidAttemptInputError(`${fieldName} represents a non-existent calendar date.`);
  }

  const millis = Number((fraction + '000').slice(0, 3));
  const wallUtcMs = Date.UTC(year, month - 1, day, hour, minute, second, millis);
  const offsetMs =
    tzToken === 'Z' ? 0 : (tzSign === '+' ? 1 : -1) * (tzHour * 60 + tzMinute) * MS_PER_MINUTE;
  const epochMs = wallUtcMs - offsetMs;

  if (!Number.isFinite(epochMs)) {
    throw new InvalidAttemptInputError(`${fieldName} could not be resolved to a valid timestamp.`);
  }

  return { epochMs, iso: new Date(epochMs).toISOString() };
}

function assertPositiveDurationMinutes(durationMinutes: number): number {
  if (
    typeof durationMinutes !== 'number' ||
    !Number.isFinite(durationMinutes) ||
    durationMinutes <= 0
  ) {
    throw new InvalidAttemptInputError('durationMinutes must be a positive finite number.');
  }
  return durationMinutes;
}

function assertExpectedStatus(
  attempt: AttemptState,
  expectedStatus: AttemptStatus,
  actionDescription: string
): void {
  if (attempt.status !== expectedStatus) {
    throw new InvalidAttemptTransitionError(
      `Cannot ${actionDescription} when attempt "${attempt.id}" is in status "${attempt.status}". Expected "${expectedStatus}".`
    );
  }
}

function assertOwnership(attempt: AttemptState, actorUserId: string): void {
  if (typeof actorUserId !== 'string' || actorUserId.trim().length === 0) {
    throw new AttemptOwnershipError('actorUserId must be a non-empty string.');
  }
  if (attempt.userId !== actorUserId) {
    throw new AttemptOwnershipError(
      `User "${actorUserId}" is not the owner of attempt "${attempt.id}".`
    );
  }
}

function assertSessionToken(attempt: AttemptState, sessionToken: string): void {
  if (
    typeof sessionToken !== 'string' ||
    sessionToken.trim().length === 0 ||
    attempt.activeSessionToken === null ||
    attempt.activeSessionToken !== sessionToken
  ) {
    throw new SessionConflictError(
      `Active session conflict detected for attempt "${attempt.id}".`
    );
  }
}

function buildTransitionResult(
  previousStatus: AttemptStatus,
  nextAttempt: AttemptState,
  occurredAt: string
): AttemptTransitionResult {
  const frozenAttempt = Object.freeze({ ...nextAttempt });
  return Object.freeze({
    attempt: frozenAttempt,
    previousStatus,
    currentStatus: frozenAttempt.status,
    occurredAt,
  });
}

function transitionToSubmitted(
  attempt: AttemptState,
  submittedAtIso: string,
  submissionReason: SubmissionReason
): AttemptTransitionResult {
  return buildTransitionResult(
    attempt.status,
    {
      ...attempt,
      status: 'SUBMITTED',
      submittedAt: submittedAtIso,
      submissionReason,
    },
    submittedAtIso
  );
}

/**
 * Initializes a durable attempt record in `CREATED` status using the server's clock.
 */
export function createAttempt(input: CreateAttemptInput): AttemptState {
  const attemptId = assertNonEmptyString(input.attemptId, 'attemptId');
  const userId = assertNonEmptyString(input.userId, 'userId');
  const paperVersionId = assertNonEmptyString(input.paperVersionId, 'paperVersionId');
  const durationMinutes = assertPositiveDurationMinutes(input.durationMinutes);
  const created = parseTimestamp(input.createdAt, 'createdAt');

  return Object.freeze({
    id: attemptId,
    userId,
    paperVersionId,
    status: 'CREATED',
    durationMinutes,
    createdAt: created.iso,
    startedAt: null,
    expiresAt: null,
    submittedAt: null,
    evaluatedAt: null,
    submissionReason: null,
    activeSessionToken: null,
  });
}

/**
 * Starts an attempt (`CREATED -> IN_PROGRESS`), binding an active session token and
 * computing the authoritative UTC `expiresAt` deadline with zero grace period.
 */
export function startAttempt(input: StartAttemptInput): AttemptTransitionResult {
  const { attempt } = input;
  assertExpectedStatus(attempt, 'CREATED', 'start attempt');
  assertOwnership(attempt, input.actorUserId);

  const activeSessionToken = assertNonEmptyString(input.activeSessionToken, 'activeSessionToken');
  const durationMinutes = assertPositiveDurationMinutes(attempt.durationMinutes);
  const created = parseTimestamp(attempt.createdAt, 'attempt.createdAt');
  const started = parseTimestamp(input.startedAt, 'startedAt');

  if (started.epochMs < created.epochMs) {
    throw new InvalidAttemptInputError('startedAt cannot precede attempt createdAt.');
  }

  const durationExpiresMs = started.epochMs + Math.round(durationMinutes * MS_PER_MINUTE);
  let expiresAtMs = durationExpiresMs;

  if (input.maxWindowEndsAt !== undefined) {
    const windowEnd = parseTimestamp(input.maxWindowEndsAt, 'maxWindowEndsAt');
    if (windowEnd.epochMs <= started.epochMs) {
      throw new AttemptExpiredError(
        'Cannot start attempt because the examination availability window has already closed.'
      );
    }
    expiresAtMs = Math.min(durationExpiresMs, windowEnd.epochMs);
  }

  return buildTransitionResult(
    attempt.status,
    {
      ...attempt,
      status: 'IN_PROGRESS',
      startedAt: started.iso,
      expiresAt: new Date(expiresAtMs).toISOString(),
      activeSessionToken,
    },
    started.iso
  );
}

/**
 * Evaluates the zero-grace-period deadline rule (`now >= expiresAt`).
 */
export function isAttemptExpired(
  attempt: Pick<AttemptState, 'expiresAt'>,
  now: TimestampInput
): boolean {
  if (attempt.expiresAt === null) {
    throw new InvalidAttemptInputError('Attempt has no expiresAt timestamp.');
  }
  const expires = parseTimestamp(attempt.expiresAt, 'attempt.expiresAt');
  const current = parseTimestamp(now, 'now');
  return current.epochMs >= expires.epochMs;
}

/**
 * Verifies that an attempt is `IN_PROGRESS`, owned by the caller, bound to the matching
 * active session token, and has not reached its authoritative deadline.
 */
export function validateAttemptSession(input: ValidateAttemptSessionInput): void {
  const { attempt } = input;
  assertExpectedStatus(attempt, 'IN_PROGRESS', 'validate active session');
  assertOwnership(attempt, input.actorUserId);
  assertSessionToken(attempt, input.sessionToken);

  if (isAttemptExpired(attempt, input.now)) {
    throw new AttemptExpiredError(
      `Attempt "${attempt.id}" expired at "${attempt.expiresAt}".`
    );
  }
}

/**
 * Performs an on-time manual submission (`IN_PROGRESS -> SUBMITTED` with `USER_SUBMITTED`).
 * Rejects submissions at or after `expiresAt` (`now >= expiresAt`) so expired attempts
 * cannot be recorded as on-time manual submissions.
 */
export function submitAttemptManually(input: SubmitAttemptManuallyInput): AttemptTransitionResult {
  const { attempt } = input;
  assertExpectedStatus(attempt, 'IN_PROGRESS', 'manually submit attempt');
  assertOwnership(attempt, input.actorUserId);
  assertSessionToken(attempt, input.sessionToken);

  if (attempt.startedAt === null || attempt.expiresAt === null) {
    throw new InvalidAttemptInputError('IN_PROGRESS attempt is missing startedAt or expiresAt.');
  }

  const started = parseTimestamp(attempt.startedAt, 'attempt.startedAt');
  const submitted = parseTimestamp(input.submittedAt, 'submittedAt');
  if (submitted.epochMs < started.epochMs) {
    throw new InvalidAttemptInputError('submittedAt cannot precede attempt startedAt.');
  }

  if (isAttemptExpired(attempt, submitted.iso)) {
    throw new AttemptExpiredError(
      `Attempt "${attempt.id}" expired at "${attempt.expiresAt}" and cannot be manually submitted as on time.`
    );
  }

  return transitionToSubmitted(attempt, submitted.iso, 'USER_SUBMITTED');
}

/**
 * Transitions an expired attempt (`IN_PROGRESS -> SUBMITTED` with `TIME_EXPIRED`) when
 * the server clock satisfies `now >= expiresAt`.
 */
export function submitAttemptOnExpiry(input: SubmitAttemptOnExpiryInput): AttemptTransitionResult {
  const { attempt } = input;
  assertExpectedStatus(attempt, 'IN_PROGRESS', 'auto-submit expired attempt');

  if (input.actorUserId !== undefined) {
    assertOwnership(attempt, input.actorUserId);
  }
  if (input.sessionToken !== undefined) {
    assertSessionToken(attempt, input.sessionToken);
  }

  if (attempt.expiresAt === null) {
    throw new InvalidAttemptInputError('IN_PROGRESS attempt is missing expiresAt.');
  }

  const nowParsed = parseTimestamp(input.now, 'now');
  if (!isAttemptExpired(attempt, nowParsed.iso)) {
    throw new InvalidAttemptTransitionError(
      `Cannot auto-submit attempt "${attempt.id}" for TIME_EXPIRED before deadline "${attempt.expiresAt}".`
    );
  }

  return transitionToSubmitted(attempt, nowParsed.iso, 'TIME_EXPIRED');
}

/**
 * Finalizes evaluation (`SUBMITTED -> EVALUATED`), preserving `submissionReason` and preventing reopening.
 */
export function markAttemptEvaluated(input: MarkAttemptEvaluatedInput): AttemptTransitionResult {
  const { attempt } = input;
  assertExpectedStatus(attempt, 'SUBMITTED', 'mark attempt evaluated');

  if (input.actorUserId !== undefined) {
    assertOwnership(attempt, input.actorUserId);
  }

  if (attempt.submittedAt === null || attempt.submissionReason === null) {
    throw new InvalidAttemptInputError(
      'SUBMITTED attempt is missing submittedAt or submissionReason.'
    );
  }

  const submitted = parseTimestamp(attempt.submittedAt, 'attempt.submittedAt');
  const evaluated = parseTimestamp(input.evaluatedAt, 'evaluatedAt');
  if (evaluated.epochMs < submitted.epochMs) {
    throw new InvalidAttemptInputError('evaluatedAt cannot precede attempt submittedAt.');
  }

  return buildTransitionResult(
    attempt.status,
    {
      ...attempt,
      status: 'EVALUATED',
      evaluatedAt: evaluated.iso,
    },
    evaluated.iso
  );
}
