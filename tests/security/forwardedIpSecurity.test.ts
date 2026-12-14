import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

import { extractClientIp } from '@/lib/studentAuthServer';

describe('SEC-FWD-IP-01 — Trusted Proxy Client IP Extraction (TDD)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.EXAM_PORTAL_TRUSTED_PROXY_MODE;
    delete process.env.EXAM_PORTAL_TRUSTED_PROXY_HOPS;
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

  it('ignores spoofed left-most X-Forwarded-For entries and selects right-most proxy hop under xff_rightmost', () => {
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

    // Fails closed if header has fewer hops than trusted hop count or contains non-IP garbage
    process.env.EXAM_PORTAL_TRUSTED_PROXY_HOPS = '4';
    expect(extractClientIp(twoHops)).toBe('direct-unverified');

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
