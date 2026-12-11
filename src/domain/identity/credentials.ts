import { CredentialPolicyError, InvalidIdentityInputError } from './errors';
import { addMinutes, parseTimestamp } from './time';
import type {
  CredentialLoginEligibilityResult,
  LockoutPolicy,
  PinPolicyOptions,
  PinValidationResult,
  RecordFailedPinAttemptResult,
  StudentCredentialState,
  TimestampInput,
} from './types';

const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$/;
const REPEATED_SEPARATOR_PATTERN = /(\.\.|__|-{2})/;
const RESERVED_USERNAMES = new Set([
  'admin',
  'administrator',
  'root',
  'system',
  'support',
  'moderator',
  'guardian',
]);

const DEFAULT_PIN_LENGTH = 6;
const DEFAULT_LOCKOUT_POLICY: LockoutPolicy = {
  maxFailedAttempts: 5,
  lockoutMinutes: 15,
};

function isSequentialDigits(pin: string): boolean {
  let ascending = true;
  let descending = true;
  for (let i = 1; i < pin.length; i += 1) {
    const prev = pin.charCodeAt(i - 1);
    const curr = pin.charCodeAt(i);
    if (curr - prev !== 1) ascending = false;
    if (prev - curr !== 1) descending = false;
  }
  return ascending || descending;
}

/**
 * Normalizes a candidate student username by trimming whitespace and lowercasing.
 */
export function normalizeUsername(rawUsername: string): string {
  if (typeof rawUsername !== 'string') {
    throw new CredentialPolicyError('INVALID_USERNAME', 'Username must be a string.');
  }
  return rawUsername.trim().toLowerCase();
}

/**
 * Validates and returns the normalized canonical student username.
 */
export function validateUsername(rawUsername: string): string {
  const normalized = normalizeUsername(rawUsername);

  if (
    !USERNAME_PATTERN.test(normalized) ||
    REPEATED_SEPARATOR_PATTERN.test(normalized)
  ) {
    throw new CredentialPolicyError(
      'INVALID_USERNAME',
      'Username must be 3-32 lowercase alphanumeric characters (allowing single ".", "_" or "-" separators internally).'
    );
  }

  if (RESERVED_USERNAMES.has(normalized)) {
    throw new CredentialPolicyError('INVALID_USERNAME', 'This username is reserved.');
  }

  return normalized;
}

/**
 * Validates student PIN complexity without returning or logging the plaintext PIN.
 */
export function validatePinPolicy(
  rawPin: string,
  options: PinPolicyOptions = {}
): PinValidationResult {
  const exactLength = options.exactLength ?? DEFAULT_PIN_LENGTH;
  if (!Number.isInteger(exactLength) || exactLength < 4 || exactLength > 12) {
    throw new InvalidIdentityInputError('exactLength must be an integer between 4 and 12.');
  }

  if (typeof rawPin !== 'string' || rawPin.length !== exactLength || !/^\d+$/.test(rawPin)) {
    throw new CredentialPolicyError(
      'INVALID_PIN_POLICY',
      `PIN must consist of exactly ${exactLength} numeric digits.`
    );
  }

  if (new Set(rawPin).size === 1) {
    throw new CredentialPolicyError(
      'INVALID_PIN_POLICY',
      'PIN cannot repeat a single digit for all characters.'
    );
  }

  if (isSequentialDigits(rawPin)) {
    throw new CredentialPolicyError(
      'INVALID_PIN_POLICY',
      'PIN cannot be a strictly sequential ascending or descending digit pattern.'
    );
  }

  return Object.freeze({ valid: true, length: exactLength });
}

/**
 * Checks whether a student credential state permits attempting PIN verification at `now`.
 */
export function evaluateCredentialLoginEligibility(
  credential: StudentCredentialState,
  now: TimestampInput
): CredentialLoginEligibilityResult {
  const nowParsed = parseTimestamp(now, 'now');

  if (!credential.pinHashPresent) {
    return Object.freeze({
      allowed: false,
      reason: 'CREDENTIAL_UNSET',
      lockedUntil: null,
    });
  }

  if (credential.pinResetRequired) {
    return Object.freeze({
      allowed: false,
      reason: 'PIN_RESET_REQUIRED',
      lockedUntil: null,
    });
  }

  if (credential.lockedUntil !== null) {
    const lockedUntilEpoch = parseTimestamp(credential.lockedUntil, 'credential.lockedUntil').epochMs;
    if (nowParsed.epochMs < lockedUntilEpoch) {
      return Object.freeze({
        allowed: false,
        reason: 'ACCOUNT_LOCKED',
        lockedUntil: credential.lockedUntil,
      });
    }
  }

  return Object.freeze({
    allowed: true,
    reason: 'ALLOWED',
    lockedUntil: null,
  });
}

/**
 * Advances failed PIN attempt state and activates temporary lockout once the threshold is reached.
 */
export function recordFailedPinAttempt(
  credential: StudentCredentialState,
  now: TimestampInput,
  policy: LockoutPolicy = DEFAULT_LOCKOUT_POLICY
): RecordFailedPinAttemptResult {
  if (!Number.isInteger(policy.maxFailedAttempts) || policy.maxFailedAttempts < 1) {
    throw new InvalidIdentityInputError('policy.maxFailedAttempts must be a positive integer.');
  }
  if (!Number.isFinite(policy.lockoutMinutes) || policy.lockoutMinutes <= 0) {
    throw new InvalidIdentityInputError('policy.lockoutMinutes must be positive.');
  }

  const nowParsed = parseTimestamp(now, 'now');

  // If a prior lockout already expired before this attempt, start a fresh counter window.
  const priorLockExpired =
    credential.lockedUntil !== null &&
    nowParsed.epochMs >= parseTimestamp(credential.lockedUntil, 'credential.lockedUntil').epochMs;

  if (credential.lockedUntil !== null && !priorLockExpired) {
    return Object.freeze({
      credential: Object.freeze({ ...credential, lastFailedAt: nowParsed.iso }),
      isLocked: true,
      remainingAttempts: 0,
      lockedUntil: credential.lockedUntil,
    });
  }

  const baseCount = priorLockExpired ? 0 : credential.failedPinAttempts;
  const nextFailures = baseCount + 1;
  const shouldLock = nextFailures >= policy.maxFailedAttempts;
  const nextLockedUntil = shouldLock ? addMinutes(nowParsed.epochMs, policy.lockoutMinutes) : null;

  return Object.freeze({
    credential: Object.freeze({
      ...credential,
      failedPinAttempts: nextFailures,
      lastFailedAt: nowParsed.iso,
      lockedUntil: nextLockedUntil,
    }),
    isLocked: shouldLock,
    remainingAttempts: shouldLock ? 0 : policy.maxFailedAttempts - nextFailures,
    lockedUntil: nextLockedUntil,
  });
}

/**
 * Clears failure and lockout counters upon successful student PIN authentication.
 */
export function recordSuccessfulPinLogin(
  credential: StudentCredentialState
): StudentCredentialState {
  return Object.freeze({
    ...credential,
    failedPinAttempts: 0,
    lastFailedAt: null,
    lockedUntil: null,
  });
}

/**
 * Forces a guardian PIN reset before further student logins are permitted.
 */
export function markPinResetRequired(credential: StudentCredentialState): StudentCredentialState {
  return Object.freeze({
    ...credential,
    pinResetRequired: true,
  });
}

/**
 * Completes a guardian-authorized PIN reset, clearing failure lockouts and updating pinUpdatedAt.
 */
export function completePinReset(
  credential: StudentCredentialState,
  updatedAt: TimestampInput
): StudentCredentialState {
  const updated = parseTimestamp(updatedAt, 'updatedAt').iso;
  return Object.freeze({
    ...credential,
    pinHashPresent: true,
    pinUpdatedAt: updated,
    pinResetRequired: false,
    failedPinAttempts: 0,
    lastFailedAt: null,
    lockedUntil: null,
  });
}
