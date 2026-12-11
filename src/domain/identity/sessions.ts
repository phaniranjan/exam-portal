import { AuthSessionError, InvalidIdentityInputError } from './errors';
import { addMinutes, assertNonEmptyString, parseTimestamp } from './time';
import type {
  AuthSession,
  CreateAuthSessionInput,
  RevokeAuthSessionInput,
  SessionKind,
  TimestampInput,
  ValidateAuthSessionInput,
} from './types';

const GUARDIAN_SESSION_KINDS = new Set<SessionKind>(['guardian_web']);
const STUDENT_SESSION_KINDS = new Set<SessionKind>(['student_web', 'student_mobile_future']);
const MIN_TOKEN_HASH_LENGTH = 32;

/**
 * Creates an opaque authentication session strictly aligned to guardian vs student role
 * and independent from examination attempt concurrency tokens.
 */
export function createAuthSession(input: CreateAuthSessionInput): AuthSession {
  const id = assertNonEmptyString(input.id, 'id');
  const userId = assertNonEmptyString(input.account.id, 'account.id');
  const tokenHash = assertNonEmptyString(input.tokenHash, 'tokenHash');

  if (tokenHash.length < MIN_TOKEN_HASH_LENGTH) {
    throw new InvalidIdentityInputError(
      `tokenHash must be a digest of at least ${MIN_TOKEN_HASH_LENGTH} characters.`
    );
  }

  if (input.account.accountStatus !== 'active') {
    throw new AuthSessionError(
      'INVALID_SESSION_TRANSITION',
      `Cannot issue auth session for account in status "${input.account.accountStatus}".`
    );
  }

  if (GUARDIAN_SESSION_KINDS.has(input.sessionKind) && input.account.accountType !== 'guardian') {
    throw new AuthSessionError(
      'SESSION_TYPE_MISMATCH',
      'Guardian session kind requires a guardian account.'
    );
  }

  if (STUDENT_SESSION_KINDS.has(input.sessionKind) && input.account.accountType !== 'student') {
    throw new AuthSessionError(
      'SESSION_TYPE_MISMATCH',
      'Student session kind requires a student account.'
    );
  }

  if (!GUARDIAN_SESSION_KINDS.has(input.sessionKind) && !STUDENT_SESSION_KINDS.has(input.sessionKind)) {
    throw new InvalidIdentityInputError(`Unsupported sessionKind "${String(input.sessionKind)}".`);
  }

  const issued = parseTimestamp(input.issuedAt, 'issuedAt');
  const expiresAt = addMinutes(issued.epochMs, input.ttlMinutes);
  const deviceLabel =
    typeof input.deviceLabel === 'string' && input.deviceLabel.trim().length > 0
      ? input.deviceLabel.trim()
      : null;

  return Object.freeze({
    id,
    userId,
    accountType: input.account.accountType,
    sessionKind: input.sessionKind,
    tokenHash,
    issuedAt: issued.iso,
    expiresAt,
    lastSeenAt: issued.iso,
    revokedAt: null,
    revokedReason: null,
    deviceLabel,
  });
}

/**
 * Returns true once authoritative `now` reaches or exceeds session expiry (`now >= expiresAt`).
 */
export function isAuthSessionExpired(session: AuthSession, now: TimestampInput): boolean {
  const nowEpoch = parseTimestamp(now, 'now').epochMs;
  const expiresEpoch = parseTimestamp(session.expiresAt, 'session.expiresAt').epochMs;
  return nowEpoch >= expiresEpoch;
}

/**
 * Validates that an auth session is unrevoked, unexpired, and matches expected role/kind bounds.
 */
export function validateAuthSession(input: ValidateAuthSessionInput): AuthSession {
  const { session, expectedSessionKinds, expectedAccountTypes } = input;

  if (session.revokedAt !== null) {
    throw new AuthSessionError('SESSION_REVOKED', 'Authentication session has been revoked.');
  }

  if (isAuthSessionExpired(session, input.now)) {
    throw new AuthSessionError('SESSION_EXPIRED', 'Authentication session has expired.');
  }

  if (expectedSessionKinds && !expectedSessionKinds.includes(session.sessionKind)) {
    throw new AuthSessionError(
      'SESSION_TYPE_MISMATCH',
      `Session kind "${session.sessionKind}" is not permitted for this operation.`
    );
  }

  if (expectedAccountTypes && !expectedAccountTypes.includes(session.accountType)) {
    throw new AuthSessionError(
      'SESSION_TYPE_MISMATCH',
      `Account type "${session.accountType}" is not permitted for this operation.`
    );
  }

  return session;
}

/**
 * Records activity timestamp updates on an active, unrevoked session immutably.
 */
export function touchAuthSession(session: AuthSession, now: TimestampInput): AuthSession {
  validateAuthSession({ session, now });
  const nowParsed = parseTimestamp(now, 'now');
  const issuedEpoch = parseTimestamp(session.issuedAt, 'session.issuedAt').epochMs;

  if (nowParsed.epochMs < issuedEpoch) {
    throw new InvalidIdentityInputError('now cannot be earlier than session issuedAt.');
  }

  return Object.freeze({
    ...session,
    lastSeenAt: nowParsed.iso,
  });
}

/**
 * Revokes an active auth session immutably and rejects repeated revocation attempts.
 */
export function revokeAuthSession(input: RevokeAuthSessionInput): AuthSession {
  const { session, reason } = input;

  if (session.revokedAt !== null) {
    throw new AuthSessionError(
      'INVALID_SESSION_TRANSITION',
      'Authentication session is already revoked.'
    );
  }

  const revoked = parseTimestamp(input.revokedAt, 'revokedAt');
  const issuedEpoch = parseTimestamp(session.issuedAt, 'session.issuedAt').epochMs;
  if (revoked.epochMs < issuedEpoch) {
    throw new InvalidIdentityInputError('revokedAt cannot be earlier than session issuedAt.');
  }

  return Object.freeze({
    ...session,
    revokedAt: revoked.iso,
    revokedReason: reason,
  });
}
