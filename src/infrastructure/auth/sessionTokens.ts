import 'server-only';
import { createHmac, randomBytes } from 'node:crypto';

const MIN_SECRET_LENGTH = 32;
const OPAQUE_TOKEN_BYTES = 32;

export type RateLimitScope = 'ip' | 'acct' | 'pair';

function getStudentSessionSecret(): string {
  const secret = process.env.STUDENT_SESSION_SECRET?.trim() ?? '';
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `STUDENT_SESSION_SECRET must be configured with at least ${MIN_SECRET_LENGTH} characters (fail-closed; unkeyed hashing is disabled).`
    );
  }
  return secret;
}

/**
 * Generates a 256-bit cryptographically random opaque session token (base64url).
 */
export function generateOpaqueSessionToken(): string {
  return randomBytes(OPAQUE_TOKEN_BYTES).toString('base64url');
}

/**
 * Computes the server-keyed HMAC-SHA256 hex digest persisted in auth_sessions.token_hash.
 * Never falls back to unkeyed SHA-256.
 */
export function hashSessionToken(rawToken: string): string {
  if (typeof rawToken !== 'string' || rawToken.trim().length === 0) {
    throw new Error('Opaque session token must be a non-empty string.');
  }
  const secret = getStudentSessionSecret();
  return createHmac('sha256', secret)
    .update('student-session:')
    .update(rawToken.trim())
    .digest('hex');
}

/**
 * Computes an opaque HMAC-SHA256 rate-limit bucket key so raw usernames and client IPs
 * are never persisted in auth_rate_limits or passed by callers.
 */
export function deriveRateLimitBucketKey(scope: RateLimitScope, rawIdentifier: string): string {
  if (typeof rawIdentifier !== 'string' || rawIdentifier.trim().length === 0) {
    throw new Error(`Rate-limit identifier for scope "${scope}" must be non-empty.`);
  }
  const secret = getStudentSessionSecret();
  const digest = createHmac('sha256', secret)
    .update(`rl:${scope}:`)
    .update(rawIdentifier.trim())
    .digest('hex');
  return `${scope}:${digest}`;
}
