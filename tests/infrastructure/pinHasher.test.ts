import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import {
  DUMMY_ARGON2ID_PIN_HASH,
  hashPin,
  verifyPinAgainstDummyHash,
  verifyPinHash,
} from '@/src/infrastructure/auth/pinHasher';
import {
  deriveRateLimitBucketKey,
  generateOpaqueSessionToken,
  hashSessionToken,
} from '@/src/infrastructure/auth/sessionTokens';

describe('Phase 2.3a Argon2id PIN hasher & fail-closed HMAC token helpers', () => {
  const originalEnv = { ...process.env };
  const validSecret = 's'.repeat(64);

  beforeEach(() => {
    process.env = { ...originalEnv, STUDENT_SESSION_SECRET: validSecret };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('hashes valid student PINs using OWASP Argon2id parameters with unique random salts', async () => {
    const hash1 = await hashPin('482915');
    const hash2 = await hashPin('482915');

    expect(hash1).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(hash2).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(hash1).not.toBe(hash2);

    expect(await verifyPinHash('482915', hash1)).toBe(true);
    expect(await verifyPinHash('947261', hash1)).toBe(false);
  });

  it('rejects non-Argon2id or malformed hashes cleanly and runs valid dummy Argon2id verification', async () => {
    expect(DUMMY_ARGON2ID_PIN_HASH).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPinAgainstDummyHash('482915')).toBe(false);
    expect(await verifyPinHash('482915', '$scrypt$ln=14,r=8,p=1$salt$hash')).toBe(false);
    expect(await verifyPinHash('482915', 'plaintext-pin')).toBe(false);
    expect(await verifyPinHash('482915', '')).toBe(false);

    try {
      await hashPin('123456');
      expect.unreachable('Expected weak sequential PIN rejection');
    } catch (err) {
      expect((err as Error).message).not.toContain('123456');
    }
  });

  it('fails closed when STUDENT_SESSION_SECRET is missing or too short without SHA-256 fallback', () => {
    delete process.env.STUDENT_SESSION_SECRET;
    expect(() => hashSessionToken('raw-token-value')).toThrow(/STUDENT_SESSION_SECRET/i);
    expect(() => deriveRateLimitBucketKey('ip', '203.0.113.10')).toThrow(
      /STUDENT_SESSION_SECRET/i
    );

    vi.stubEnv('NODE_ENV', 'production');
    process.env.STUDENT_SESSION_SECRET = 'too-short';
    expect(() => hashSessionToken('raw-token-value')).toThrow(/STUDENT_SESSION_SECRET/i);
    vi.unstubAllEnvs();
  });

  it('generates opaque CSPRNG session tokens and deterministic keyed HMAC digests without leaking raw values', () => {
    const raw1 = generateOpaqueSessionToken();
    const raw2 = generateOpaqueSessionToken();
    expect(raw1.length).toBeGreaterThanOrEqual(43);
    expect(raw1).not.toBe(raw2);

    const digest1 = hashSessionToken(raw1);
    const digest1Again = hashSessionToken(raw1);
    expect(digest1).toMatch(/^[0-9a-f]{64}$/);
    expect(digest1).toBe(digest1Again);
    expect(digest1).not.toContain(raw1);

    const ipKey = deriveRateLimitBucketKey('ip', '203.0.113.9');
    const acctKey = deriveRateLimitBucketKey('acct', 'aarav.aissee');
    const pairKey = deriveRateLimitBucketKey('pair', '203.0.113.9:aarav.aissee');

    expect(ipKey).toMatch(/^ip:[0-9a-f]{64}$/);
    expect(acctKey).toMatch(/^acct:[0-9a-f]{64}$/);
    expect(pairKey).toMatch(/^pair:[0-9a-f]{64}$/);
    expect(acctKey).not.toContain('aarav');
    expect(ipKey).not.toContain('203.0.113.9');
  });
});
