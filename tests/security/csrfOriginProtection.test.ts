import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

import {
  assertSameOriginForCookieMutation,
  CsrfForbiddenError,
} from '@/lib/authServer';

function makePostRequest(url: string, headers: Record<string, string> = {}) {
  return new NextRequest(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ paperId: 'aissee' }),
  });
}

describe('Phase 2.3b CSRF trusted-origin hardening (TDD)', () => {
  const originalEnv = { ...process.env };
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.APP_ORIGIN;
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.CSRF_TRUSTED_ORIGINS;
    vi.stubEnv('NODE_ENV', 'production');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    process.env = { ...originalEnv };
    if (originalNodeEnv !== undefined) {
      vi.stubEnv('NODE_ENV', originalNodeEnv);
    }
  });

  it('rejects attacker-controlled Host, X-Forwarded-Host, X-Forwarded-Proto, and req.url authorities', () => {
    process.env.APP_ORIGIN = 'https://app.examportal.in';

    // Attacker Host matching attacker Origin
    expect(() =>
      assertSameOriginForCookieMutation(
        makePostRequest('https://app.examportal.in/api/attempts', {
          Host: 'attacker.example',
          Origin: 'https://attacker.example',
          cookie: 'ep-student-session=tok-1',
        })
      )
    ).toThrow(CsrfForbiddenError);

    // Attacker X-Forwarded-Host matching attacker Origin
    expect(() =>
      assertSameOriginForCookieMutation(
        makePostRequest('https://app.examportal.in/api/attempts', {
          'X-Forwarded-Host': 'attacker.example',
          'X-Forwarded-Proto': 'https',
          Origin: 'https://attacker.example',
          cookie: 'ep-student-session=tok-1',
        })
      )
    ).toThrow(CsrfForbiddenError);

    // Attacker X-Forwarded-Proto attempting HTTP downgrade against HTTPS canonical origin
    expect(() =>
      assertSameOriginForCookieMutation(
        makePostRequest('http://app.examportal.in/api/attempts', {
          Host: 'app.examportal.in',
          'X-Forwarded-Host': 'app.examportal.in',
          'X-Forwarded-Proto': 'http',
          Origin: 'http://app.examportal.in',
          cookie: 'ep-student-session=tok-1',
        })
      )
    ).toThrow(CsrfForbiddenError);

    // Untrusted req.url origin when APP_ORIGIN is a different host
    expect(() =>
      assertSameOriginForCookieMutation(
        makePostRequest('https://attacker.example/api/attempts', {
          Origin: 'https://attacker.example',
          cookie: 'ep-student-session=tok-1',
        })
      )
    ).toThrow(CsrfForbiddenError);
  });

  it('rejects conflicting Origin, Referer, and forwarded headers', () => {
    process.env.APP_ORIGIN = 'https://app.examportal.in';

    // Cross-site Origin even when Host/X-Forwarded-Host match canonical domain
    expect(() =>
      assertSameOriginForCookieMutation(
        makePostRequest('https://app.examportal.in/api/attempts', {
          Host: 'app.examportal.in',
          'X-Forwarded-Host': 'app.examportal.in',
          Origin: 'https://evil.example',
          cookie: 'ep-student-session=tok-1',
        })
      )
    ).toThrow(CsrfForbiddenError);

    // Conflicting cross-site Referer alongside valid Origin
    expect(() =>
      assertSameOriginForCookieMutation(
        makePostRequest('https://app.examportal.in/api/attempts', {
          Origin: 'https://app.examportal.in',
          Referer: 'https://evil.example/csrf-page',
          cookie: 'ep-student-session=tok-1',
        })
      )
    ).toThrow(CsrfForbiddenError);
  });

  it('accepts configured canonical and allowlisted production origins and fails closed when unconfigured or using localhost in production', () => {
    // No configured origin in production -> fail closed even for localhost req.url
    expect(() =>
      assertSameOriginForCookieMutation(
        makePostRequest('http://localhost:3000/api/attempts', {
          Origin: 'http://localhost:3000',
          cookie: 'ep-student-session=tok-1',
        })
      )
    ).toThrow(CsrfForbiddenError);

    process.env.APP_ORIGIN = 'https://app.examportal.in';
    process.env.CSRF_TRUSTED_ORIGINS = 'https://portal.examportal.in';

    // Valid configured origins succeed even if proxy headers differ
    expect(() =>
      assertSameOriginForCookieMutation(
        makePostRequest('http://internal-container:3000/api/attempts', {
          Host: 'internal-container:3000',
          Origin: 'https://app.examportal.in',
          cookie: 'ep-student-session=tok-1',
        })
      )
    ).not.toThrow();

    expect(() =>
      assertSameOriginForCookieMutation(
        makePostRequest('http://internal-container:3000/api/attempts', {
          Origin: 'https://portal.examportal.in',
          cookie: 'ep-student-session=tok-1',
        })
      )
    ).not.toThrow();

    // Localhost rejected in production when not explicitly configured
    expect(() =>
      assertSameOriginForCookieMutation(
        makePostRequest('http://localhost:3000/api/attempts', {
          Origin: 'http://localhost:3000',
          cookie: 'ep-student-session=tok-1',
        })
      )
    ).toThrow(CsrfForbiddenError);
  });

  it('permits explicit local development origins only outside production while still blocking attacker headers', () => {
    vi.stubEnv('NODE_ENV', 'development');

    expect(() =>
      assertSameOriginForCookieMutation(
        makePostRequest('http://localhost:3000/api/attempts', {
          Origin: 'http://localhost:3000',
          cookie: 'ep-student-session=tok-1',
        })
      )
    ).not.toThrow();

    expect(() =>
      assertSameOriginForCookieMutation(
        makePostRequest('http://127.0.0.1:3000/api/attempts', {
          Origin: 'http://127.0.0.1:3000',
          cookie: 'ep-student-session=tok-1',
        })
      )
    ).not.toThrow();

    // Spoofed Host / X-Forwarded-Host still rejected in development
    expect(() =>
      assertSameOriginForCookieMutation(
        makePostRequest('http://localhost:3000/api/attempts', {
          Host: 'attacker.example:3000',
          'X-Forwarded-Host': 'attacker.example:3000',
          Origin: 'http://attacker.example:3000',
          cookie: 'ep-student-session=tok-1',
        })
      )
    ).toThrow(CsrfForbiddenError);
  });

  it('preserves rejection of null, malformed, cross-origin, missing origin/referer, and sec-fetch-site cross-site metadata', () => {
    process.env.APP_ORIGIN = 'https://app.examportal.in';

    const cases: Array<Record<string, string>> = [
      { Origin: 'null', cookie: 'ep-student-session=tok-1' },
      { Origin: 'not-a-valid-url', cookie: 'ep-student-session=tok-1' },
      { Referer: '::malformed-url::', cookie: 'ep-student-session=tok-1' },
      { Origin: 'https://cross.example', cookie: 'ep-student-session=tok-1' },
      { Referer: 'https://cross.example/page', cookie: 'ep-student-session=tok-1' },
      { cookie: 'ep-student-session=tok-1' },
      {
        Origin: 'https://app.examportal.in',
        'Sec-Fetch-Site': 'cross-site',
        cookie: 'ep-student-session=tok-1',
      },
    ];

    for (const headers of cases) {
      expect(() =>
        assertSameOriginForCookieMutation(
          makePostRequest('https://app.examportal.in/api/attempts', headers)
        )
      ).toThrow(CsrfForbiddenError);
    }
  });
});
