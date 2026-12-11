import 'server-only';
import { type Algorithm, hash, parseOptions, verify } from '@node-rs/argon2';
import { validatePinPolicy } from '@/src/domain/identity';

const ARGON2ID_ALGORITHM = 2 as Algorithm;

const ARGON2ID_OPTIONS = {
  algorithm: ARGON2ID_ALGORITHM,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

/**
 * Valid pre-generated Argon2id PHC hash matching ARGON2ID_OPTIONS for an unreachable dummy secret.
 * Verified on unknown-username login attempts to prevent timing-based account enumeration.
 */
export const DUMMY_ARGON2ID_PIN_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$AaZCJ+9xUa2bfb4LFaluSw$7iObYv5NSoo69TeJS6oFnN5HKRpf9EdEe0kB+Ct4kcc';

/**
 * Validates student PIN complexity using pure domain policy rules and returns an Argon2id PHC hash.
 */
export async function hashPin(rawPin: string): Promise<string> {
  validatePinPolicy(rawPin);
  return hash(rawPin, ARGON2ID_OPTIONS);
}

/**
 * Verifies a candidate PIN against a stored Argon2id PHC hash using constant-time digest
 * comparison inside @node-rs/argon2. Rejects non-Argon2id or malformed hashes cleanly.
 */
export async function verifyPinHash(rawPin: string, storedHash: string): Promise<boolean> {
  if (
    typeof rawPin !== 'string' ||
    rawPin.length === 0 ||
    typeof storedHash !== 'string' ||
    !storedHash.startsWith('$argon2id$')
  ) {
    return false;
  }

  try {
    const parsed = parseOptions(storedHash);
    if (parsed.algorithm !== ARGON2ID_ALGORITHM) {
      return false;
    }
    return await verify(storedHash, rawPin, ARGON2ID_OPTIONS);
  } catch {
    return false;
  }
}

/**
 * Performs real Argon2id computation when an attempted username does not exist.
 */
export async function verifyPinAgainstDummyHash(rawPin: string): Promise<boolean> {
  const candidate = typeof rawPin === 'string' && rawPin.length > 0 ? rawPin : '000000';
  try {
    await verify(DUMMY_ARGON2ID_PIN_HASH, candidate, ARGON2ID_OPTIONS);
  } catch {
    // Ignore errors cleanly while always failing authentication
  }
  return false;
}
