import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

import { extractClientIp } from '@/lib/studentAuthServer';
import {
  RateLimitExceededError,
  StudentAuthService,
  StudentInvalidCredentialsError,
  type StudentAuthRepository,
} from '@/src/application/services/studentAuthService';

function createRateLimitTrackingAuthService() {
  const bucketCounts = new Map<string, number>();
  const recordedBuckets: string[] = [];

  const repo: StudentAuthRepository = {
    async consumeRateLimitTx(input) {
      recordedBuckets.push(input.bucketKey);
      const nextCount = (bucketCounts.get(input.bucketKey) ?? 0) + 1;
      bucketCounts.set(input.bucketKey, nextCount);
      return {
        allowed: nextCount <= input.maxAttempts,
        remainingAttempts: Math.max(0, input.maxAttempts - nextCount),
        retryAfterSeconds: nextCount <= input.maxAttempts ? 0 : input.blockSeconds,
      };
    },
    async setStudentCredentialsTx() {
      throw new Error('unused');
    },
    async guardianUnlockStudentTx() {
      throw new Error('unused');
    },
    async findStudentAuthBundleByUsername() {
      return null;
    },
    async recordLoginFailureTx() {
      return undefined;
    },
    async issueStudentSessionTx() {
      throw new Error('unused');
    },
    async validateStudentSessionByHashTx() {
      return null;
    },
    async rotateStudentSessionTx() {
      throw new Error('unused');
    },
    async revokeStudentSessionByHashTx() {
      return { sessionRevoked: false, alreadyExpiredOrRevoked: true };
    },
  };

  const service = new StudentAuthService(repo, {
    rateLimitPolicy: {
      perIp: { maxAttempts: 2, windowSeconds: 60, blockSeconds: 300 },
      perAccount: { maxAttempts: 100, windowSeconds: 60, blockSeconds: 300 },
    },
  });

  return { service, recordedBuckets };
}

describe('SEC-FWD-IP-01 — Trusted Proxy Client IP Extraction (TDD)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.EXAM_PORTAL_TRUSTED_PROXY_MODE;
    delete process.env.EXAM_PORTAL_TRUSTED_PROXY_HOPS;
    process.env.STUDENT_SESSION_SECRET = 'f'.repeat(64);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('ignores unverified client forwarding headers by default (EXAM_PORTAL_TRUSTED_PROXY_MODE unset / none)', () => {
    const req = new Request('https://portal.example/api/auth/student/login', {
      method: 'POST',
      headers: {
        'x-forwarded-for': '203.0.113.99, 198.51.100.42',
        'x-real-ip': '203.0.113.77',
        'cf-connecting-ip': '203.0.113.88',
        'x-vercel-forwarded-for': '203.0.113.66',
        'fly-client-ip': '203.0.113.55',
      },
    });

    expect(extractClientIp(req)).toBe('direct-unverified');

    process.env.EXAM_PORTAL_TRUSTED_PROXY_MODE = 'none';
    expect(extractClientIp(req)).toBe('direct-unverified');
  });

  it('prevents an untrusted direct request from bypassing or influencing IP rate-limit buckets via crafted forwarding chains', async () => {
    const { service, recordedBuckets } = createRateLimitTrackingAuthService();

    const craftedHeaders: Array<Record<string, string>> = [
      {
        'x-forwarded-for': '198.51.100.1, 203.0.113.10',
        'x-real-ip': '198.51.100.1',
        'cf-connecting-ip': '198.51.100.1',
      },
      {
        'x-forwarded-for': '192.0.2.2, 203.0.113.20, 10.0.0.2',
        'x-vercel-forwarded-for': '192.0.2.2',
        'fly-client-ip': '192.0.2.2',
      },
      {
        'x-forwarded-for': '203.0.113.33, 198.51.100.44, 192.0.2.55',
        'x-real-ip': '203.0.113.33',
      },
    ];

    for (let i = 0; i < 2; i += 1) {
      const req = new Request('https://portal.example/api/auth/student/login', {
        method: 'POST',
        headers: craftedHeaders[i],
      });
      await expect(
        service.loginWithPin({
          username: `unknown_user_${i}`,
          pin: '482915',
          clientIp: extractClientIp(req),
        })
      ).rejects.toBeInstanceOf(StudentInvalidCredentialsError);
    }

    // 3rd attempt with a brand-new crafted forwarding chain must hit the exact same direct-unverified IP bucket -> 429
    const thirdReq = new Request('https://portal.example/api/auth/student/login', {
      method: 'POST',
      headers: craftedHeaders[2],
    });
    await expect(
      service.loginWithPin({
        username: 'unknown_user_2',
        pin: '482915',
        clientIp: extractClientIp(thirdReq),
      })
    ).rejects.toBeInstanceOf(RateLimitExceededError);

    // Every request consumed the identical IP rate-limit bucket key (index 0, 2, 4 -> perIp happens first)
    const ipBucketKeys = [recordedBuckets[0], recordedBuckets[2], recordedBuckets[4]];
    expect(new Set(ipBucketKeys).size).toBe(1);
  });

  it('ignores spoofed left-most X-Forwarded-For entries and fails closed on invalid hop counts under xff_rightmost', async () => {
    process.env.EXAM_PORTAL_TRUSTED_PROXY_MODE = 'xff_rightmost';
    process.env.EXAM_PORTAL_TRUSTED_PROXY_HOPS = '1';

    // Attacker sends "203.0.113.99", appending reverse proxy appends actual TCP peer "198.51.100.42"
    const spoofedPrefixed = new Request('https://portal.example/api/auth/student/login', {
      method: 'POST',
      headers: {
        'x-forwarded-for': '203.0.113.99, 198.51.100.42',
      },
    });
    expect(extractClientIp(spoofedPrefixed)).toBe('198.51.100.42');

    // Multi-hop trusted chain (2 hops): client -> ingress LB -> Next proxy
    process.env.EXAM_PORTAL_TRUSTED_PROXY_HOPS = '2';
    const twoHops = new Request('https://portal.example/api/auth/student/login', {
      method: 'POST',
      headers: {
        'x-forwarded-for': '203.0.113.99, 198.51.100.42, 10.0.0.5',
      },
    });
    expect(extractClientIp(twoHops)).toBe('198.51.100.42');

    // Varying left-most crafted prefix under verified 2-hop ingress still resolves identical rate-limit bucket
    const { service, recordedBuckets } = createRateLimitTrackingAuthService();
    const xffVariations = [
      '203.0.113.1, 198.51.100.42, 10.0.0.5',
      '203.0.113.2, 192.0.2.88, 198.51.100.42, 10.0.0.5',
      '192.0.2.99, 198.51.100.42, 10.0.0.5',
    ];
    for (let i = 0; i < 2; i += 1) {
      const req = new Request('https://portal.example/api/auth/student/login', {
        method: 'POST',
        headers: { 'x-forwarded-for': xffVariations[i]! },
      });
      await expect(
        service.loginWithPin({
          username: `xff_user_${i}`,
          pin: '482915',
          clientIp: extractClientIp(req),
        })
      ).rejects.toBeInstanceOf(StudentInvalidCredentialsError);
    }
    const thirdXffReq = new Request('https://portal.example/api/auth/student/login', {
      method: 'POST',
      headers: { 'x-forwarded-for': xffVariations[2]! },
    });
    await expect(
      service.loginWithPin({
        username: 'xff_user_2',
        pin: '482915',
        clientIp: extractClientIp(thirdXffReq),
      })
    ).rejects.toBeInstanceOf(RateLimitExceededError);
    expect(new Set([recordedBuckets[0], recordedBuckets[2], recordedBuckets[4]]).size).toBe(1);

    // Fails closed if header has fewer hops than trusted hop count, invalid hop config, or non-IP garbage
    process.env.EXAM_PORTAL_TRUSTED_PROXY_HOPS = '4';
    expect(extractClientIp(twoHops)).toBe('direct-unverified');

    for (const badHopConfig of ['0', '-1', 'abc', '2px', '11']) {
      process.env.EXAM_PORTAL_TRUSTED_PROXY_HOPS = badHopConfig;
      expect(extractClientIp(twoHops)).toBe('direct-unverified');
    }

    process.env.EXAM_PORTAL_TRUSTED_PROXY_HOPS = '1';
    const malformedXff = new Request('https://portal.example/api/auth/student/login', {
      method: 'POST',
      headers: {
        'x-forwarded-for': '203.0.113.99, not-an-ip;drop',
      },
    });
    expect(extractClientIp(malformedXff)).toBe('direct-unverified');
  });

  it('reads only the matching platform-overwritten header in cloudflare/vercel/fly modes and rejects invalid modes', () => {
    const req = new Request('https://portal.example/api/auth/student/login', {
      method: 'POST',
      headers: {
        'x-forwarded-for': '203.0.113.1',
        'cf-connecting-ip': '198.51.100.10',
        'x-vercel-forwarded-for': '198.51.100.20',
        'fly-client-ip': '2001:db8::1',
      },
    });

    process.env.EXAM_PORTAL_TRUSTED_PROXY_MODE = 'cloudflare';
    expect(extractClientIp(req)).toBe('198.51.100.10');

    process.env.EXAM_PORTAL_TRUSTED_PROXY_MODE = 'vercel';
    expect(extractClientIp(req)).toBe('198.51.100.20');

    process.env.EXAM_PORTAL_TRUSTED_PROXY_MODE = 'fly';
    expect(extractClientIp(req)).toBe('2001:db8::1');

    process.env.EXAM_PORTAL_TRUSTED_PROXY_MODE = 'unknown_untrusted_mode';
    expect(extractClientIp(req)).toBe('direct-unverified');
  });
});
