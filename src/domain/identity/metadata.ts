import { InvalidIdentityInputError } from './errors';
import { assertNonEmptyString, parseTimestamp } from './time';
import type {
  AccountRecoveryEvent,
  CreateAccountRecoveryEventInput,
} from './types';

const MAX_METADATA_DEPTH = 16;

const FORBIDDEN_SINGLE_TOKENS = new Set([
  'pin',
  'pins',
  'passcode',
  'password',
  'passwords',
  'pwd',
  'passwd',
  'otp',
  'otps',
  'totp',
  'secret',
  'secrets',
  'token',
  'tokens',
  'jwt',
  'bearer',
  'apikey',
]);

const FORBIDDEN_COLLAPSED_KEYS = new Set([
  'pinhash',
  'pincode',
  'pinvalue',
  'rawpin',
  'passwordhash',
  'credentialhash',
  'credentialhashes',
  'sessiontoken',
  'accesstoken',
  'refreshtoken',
  'rawtoken',
  'recoverytoken',
  'apikey',
  'privatekey',
  'secretkey',
]);

const SENSITIVE_PREFIX_TOKENS = new Set(['credential', 'credentials', 'auth', 'secret']);
const SENSITIVE_SUFFIX_TOKENS = new Set(['hash', 'hashes', 'material', 'key', 'digest']);

/**
 * Splits camelCase, PascalCase, snake_case, kebab-case, and mixed-case keys
 * into normalized lowercase tokens so secret checks cannot be bypassed by casing
 * or punctuation variations while avoiding false positives like "opinion".
 */
function isSensitiveMetadataKey(rawKey: string): boolean {
  const spaced = rawKey
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .toLowerCase();

  if (spaced.length === 0) {
    return false;
  }

  const tokens = spaced.split(/\s+/);
  const collapsed = tokens.join('');

  if (FORBIDDEN_COLLAPSED_KEYS.has(collapsed)) {
    return true;
  }

  if (tokens.some((token) => FORBIDDEN_SINGLE_TOKENS.has(token))) {
    return true;
  }

  const hasPrefix = tokens.some((token) => SENSITIVE_PREFIX_TOKENS.has(token));
  const hasSuffix = tokens.some((token) => SENSITIVE_SUFFIX_TOKENS.has(token));
  return hasPrefix && hasSuffix;
}

function sanitizeJsonValue(value: unknown, depth: number, seen: Set<object>): unknown {
  if (depth > MAX_METADATA_DEPTH) {
    throw new InvalidIdentityInputError('Audit metadata exceeds maximum allowed nesting depth.');
  }

  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }

  if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') {
    throw new InvalidIdentityInputError('Audit metadata must contain only JSON-serializable values.');
  }

  if (typeof value !== 'object') {
    return undefined;
  }

  if (seen.has(value)) {
    throw new InvalidIdentityInputError('Audit metadata cannot contain circular references.');
  }
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      const normalizedArr = value.map((item) => sanitizeJsonValue(item, depth + 1, seen));
      return Object.freeze(normalizedArr);
    }

    const record = value as Record<string, unknown>;
    const normalizedObj: Record<string, unknown> = {};
    for (const [key, entryVal] of Object.entries(record)) {
      if (isSensitiveMetadataKey(key)) {
        // Intentionally omit rejected key values to ensure zero secret leakage in errors or logs.
        throw new InvalidIdentityInputError(
          'Audit metadata must not contain sensitive credential, PIN, OTP, hash, or token keys.'
        );
      }
      if (entryVal !== undefined) {
        normalizedObj[key] = sanitizeJsonValue(entryVal, depth + 1, seen);
      }
    }
    return Object.freeze(normalizedObj);
  } finally {
    seen.delete(value);
  }
}

/**
 * Recursively validates and freezes audit metadata objects (including nested objects and
 * arrays of objects), rejecting sensitive credential, PIN, OTP, hash, or token keys.
 */
export function sanitizeAuditMetadata(
  raw?: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> {
  if (raw === undefined) {
    return Object.freeze({});
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InvalidIdentityInputError('Audit metadata must be a plain object.');
  }
  return sanitizeJsonValue(raw, 0, new Set()) as Readonly<Record<string, unknown>>;
}

/**
 * Constructs an immutable account recovery / consent / erasure audit event while
 * enforcing non-secret metadata invariants.
 */
export function createAccountRecoveryEvent(
  input: CreateAccountRecoveryEventInput
): AccountRecoveryEvent {
  const id = assertNonEmptyString(input.id, 'id');
  const targetUserId = assertNonEmptyString(input.targetUserId, 'targetUserId');
  const actorUserId = assertNonEmptyString(input.actorUserId, 'actorUserId');
  const verificationContext = assertNonEmptyString(
    input.verificationContext ?? 'none',
    'verificationContext'
  );
  const createdAt = parseTimestamp(input.createdAt, 'createdAt').iso;
  const metadata = sanitizeAuditMetadata(input.metadata);

  return Object.freeze({
    id,
    targetUserId,
    actorUserId,
    eventType: input.eventType,
    verificationContext,
    metadata,
    createdAt,
  });
}
