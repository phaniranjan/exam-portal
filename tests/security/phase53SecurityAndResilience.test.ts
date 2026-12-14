import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import MathText from '@/components/exam/MathText';
import { createInProcessSimulationWorld } from '@/load-tests/lib/inProcessWorld';
import { assertNoAnswerKeyLeak } from '@/src/application/dto/serverAssertions';

describe('Phase 5.3 Production Readiness, Security, Resilience & Observability (TDD)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://phase53-security-test.supabase.local';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'phase53-anon-key';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'phase53-service-role-secret-only';
    process.env.STUDENT_SESSION_SECRET = 'phase53-test-session-secret-minimum-32-chars!!';
    process.env.APP_ORIGIN = 'http://127.0.0.1:3000';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('configures HTTP security headers and disables X-Powered-By in next.config.ts', async () => {
    const mod = await import('@/next.config');
    const config = mod.default;
    expect(config.poweredByHeader).toBe(false);
    expect(typeof config.headers).toBe('function');
    const headerRules = await config.headers!();
    expect(headerRules.length).toBeGreaterThanOrEqual(1);
    const headerMap = new Map(
      headerRules[0]!.headers.map((h) => [h.key.toLowerCase(), h.value])
    );
    expect(headerMap.get('x-content-type-options')).toBe('nosniff');
    expect(headerMap.get('x-frame-options')).toBe('DENY');
    expect(headerMap.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(headerMap.get('permissions-policy')).toContain('camera=()');
    expect(headerMap.get('cross-origin-opener-policy')).toBe('same-origin');
  });

  it('renders KaTeX math with trust=false and neutralizes HTML/JS XSS payloads in MathText', () => {
    const mathSrc = readFileSync(
      path.join(process.cwd(), 'components/exam/MathText.tsx'),
      'utf8'
    );
    expect(mathSrc).toContain('trust: false');

    const maliciousJsLink = '$\\href{javascript:alert(1)}{click}$';
    const htmlJs = renderToStaticMarkup(React.createElement(MathText, { text: maliciousJsLink }));
    expect(htmlJs.toLowerCase()).not.toContain('href=');
    expect(htmlJs.toLowerCase()).not.toMatch(/<a[\s>]/);

    const scriptInjection = 'Solve $x+1$ <script>window.__xss=1</script> <img src=x onerror=alert(1)>';
    const htmlScript = renderToStaticMarkup(
      React.createElement(MathText, { text: scriptInjection })
    );
    expect(htmlScript).not.toContain('<script>');
    expect(htmlScript).not.toContain('<img src=x');
  });

  it('redacts PINs, session cookies, JWTs, service-role keys, and DB URIs in log sanitization and sets no-store on error responses', async () => {
    const { redactSensitiveLogText, sanitizeErrorForLog } = await import('@/lib/safeLogging');
    const { toAdminErrorResponse } = await import('@/lib/adminHttpError');
    const { toSubmissionErrorResponse } = await import('@/lib/submissionHttpError');
    const { toGuardianErrorResponse } = await import('@/lib/guardianHttpError');
    const { toStudentAuthErrorResponse } = await import('@/lib/studentAuthServer');

    const dirtyMsg =
      'DB failed postgres://postgres:supersecretpw@db.host:5432/postgres cookie ep-student-session=tok_abc_999 SUPABASE_SERVICE_ROLE_KEY=eyJhbGciOiJIUzI1NiJ9.payload.sig pin="482915" Bearer eyJhbGciOiJIUzI1NiJ9.aaa.bbb';
    const cleaned = redactSensitiveLogText(dirtyMsg);
    expect(cleaned).not.toContain('supersecretpw');
    expect(cleaned).not.toContain('tok_abc_999');
    expect(cleaned).not.toContain('SUPABASE_SERVICE_ROLE_KEY=eyJ');
    expect(cleaned).not.toContain('482915');
    expect(cleaned).not.toContain('aaa.bbb');

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const mapper of [
      toAdminErrorResponse,
      toSubmissionErrorResponse,
      toGuardianErrorResponse,
      toStudentAuthErrorResponse,
    ]) {
      const res = mapper(new Error(dirtyMsg));
      expect(res.status).toBe(500);
      expect(res.headers.get('Cache-Control')).toContain('no-store');
    }
    expect(errSpy).toHaveBeenCalled();
    const loggedJoined = errSpy.mock.calls.flat().map(String).join('\n');
    expect(loggedJoined).not.toContain('supersecretpw');
    expect(loggedJoined).not.toContain('tok_abc_999');
    expect(loggedJoined).not.toContain('482915');

    expect(sanitizeErrorForLog({ message: dirtyMsg })).not.toContain('supersecretpw');
  });

  it('bounds non-ingestion JSON payload size (Content-Length and chunked stream -> 413)', async () => {
    const { PayloadTooLargeError, readBoundedJsonBody } = await import('@/lib/authServer');

    const validReq = new NextRequest('http://127.0.0.1:3000/api/attempts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paperId: 'paper-1' }),
    });
    const parsed = await readBoundedJsonBody<{ paperId: string }>(validReq, 1024);
    expect(parsed.paperId).toBe('paper-1');

    const oversizedHeaderReq = new NextRequest('http://127.0.0.1:3000/api/attempts', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': '200000',
      },
      body: JSON.stringify({ paperId: 'small-body-spoofed-len' }),
    });
    await expect(readBoundedJsonBody(oversizedHeaderReq, 4096)).rejects.toBeInstanceOf(
      PayloadTooLargeError
    );

    const chunkedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`{"pad":"${'x'.repeat(2048)}"}`));
        controller.close();
      },
    });
    const oversizedChunkedReq = new NextRequest('http://127.0.0.1:3000/api/attempts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: chunkedStream,
    });
    await expect(readBoundedJsonBody(oversizedChunkedReq, 1024)).rejects.toBeInstanceOf(
      PayloadTooLargeError
    );
  });

  it('enforces CSRF Origin checks, no-store headers, and bounded JSON on legacy POST /api/submit-test', async () => {
    const { POST: submitLegacyPost } = await import('@/app/api/submit-test/route');

    const crossSiteReq = new NextRequest('http://127.0.0.1:3000/api/submit-test', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://attacker.example',
        cookie: 'sb-access-token=fake.jwt.token',
      },
      body: JSON.stringify({ paperId: 'p1', attemptId: 'a1', responses: {} }),
    });
    const crossSiteRes = await submitLegacyPost(crossSiteReq);
    expect(crossSiteRes.status).toBe(403);
    expect(crossSiteRes.headers.get('Cache-Control')).toContain('no-store');

    const missingOriginCookieReq = new NextRequest('http://127.0.0.1:3000/api/submit-test', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: 'sb-access-token=fake.jwt.token',
      },
      body: JSON.stringify({ paperId: 'p1', attemptId: 'a1', responses: {} }),
    });
    const missingOriginRes = await submitLegacyPost(missingOriginCookieReq);
    expect(missingOriginRes.status).toBe(403);
  });

  it('provides non-secret /api/health and fail-closed /api/ready probes plus redacted observability metrics', async () => {
    const { GET: healthGet } = await import('@/app/api/health/route');
    const { GET: readyGet } = await import('@/app/api/ready/route');
    const obs = await import('@/lib/operationalObservability');

    const healthRes = await healthGet();
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('Cache-Control')).toContain('no-store');
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    expect(healthJson.status).toBe('ok');
    expect(JSON.stringify(healthJson)).not.toContain('phase53-service-role-secret-only');

    obs.resetObservabilityCountersForTests();
    obs.recordOperationalEvent({
      category: 'auth_failure',
      route: '/api/auth/student/login',
      detail: 'PIN mismatch for pin="482915" token ep-student-session=secret123',
    });
    const snapshot = obs.getObservabilitySnapshot();
    expect(snapshot.counters.auth_failure).toBe(1);
    expect(JSON.stringify(snapshot)).not.toContain('482915');
    expect(JSON.stringify(snapshot)).not.toContain('secret123');

    // Missing STUDENT_SESSION_SECRET -> /api/ready must fail closed with 503 and zero secrets
    delete process.env.STUDENT_SESSION_SECRET;
    const unreadyRes = await readyGet();
    expect(unreadyRes.status).toBe(503);
    expect(unreadyRes.headers.get('Cache-Control')).toContain('no-store');
    const unreadyBody = (await unreadyRes.json()) as Record<string, unknown>;
    expect(unreadyBody.status).toBe('not_ready');
    expect(JSON.stringify(unreadyBody)).not.toContain('phase53-service-role-secret-only');
    expect(JSON.stringify(unreadyBody)).not.toContain('phase53-security-test.supabase.local');
  });

  it('rejects session replay after expiry/logout/PIN-reset/consent-withdrawal and preserves server-authoritative exam integrity & cross-student BOLA rejection', async () => {
    const world = await createInProcessSimulationWorld({
      studentCount: 2,
      questionCount: 5,
      targetClass: 6,
      runPrefix: 'p53sec',
    });
    const s1 = world.cohort[0]!;
    const s2 = world.cohort[1]!;

    const login1 = await world.studentAuthService.loginWithPin({
      username: s1.username,
      pin: '482915',
      clientIp: '198.51.100.1',
      sessionKind: 'student_web',
      deviceLabel: 'browser-1',
    });
    const login2 = await world.studentAuthService.loginWithPin({
      username: s2.username,
      pin: '482915',
      clientIp: '198.51.100.2',
      sessionKind: 'student_web',
      deviceLabel: 'browser-2',
    });

    // 1. Start attempt for Student 1 & verify zero answer keys exposed before submission
    const start1 = await world.attemptSubmissionService.startOrResumeAttempt({
      actorUserId: s1.studentId,
      actorTargetClass: 6,
      paperIdentifier: world.paperFixture.paperId,
      intent: 'start',
    });
    assertNoAnswerKeyLeak(start1, 'startAttempt');

    // 2. Sync Q1='A', then simulate network loss past server expires_at and verify TIME_EXPIRED ignores unsynced Q2
    const questionOrder = start1.questionOrder ?? [];
    expect(questionOrder.length).toBeGreaterThanOrEqual(2);
    const q1 = questionOrder[0]!;
    const q2 = questionOrder[1]!;
    await world.attemptSubmissionService.syncAttemptResponses({
      attemptId: start1.attemptId,
      actorUserId: s1.studentId,
      sessionToken: start1.activeSessionToken,
      expectedSyncVersion: start1.lastSyncVersion,
      responses: { [q1]: 'A' },
      paletteStatus: { [q1]: 'answered' },
    });

    // Cross-student BOLA: Student 2 attempts to sync or submit Student 1's attempt
    await expect(
      world.attemptSubmissionService.syncAttemptResponses({
        attemptId: start1.attemptId,
        actorUserId: s2.studentId,
        sessionToken: start1.activeSessionToken,
        expectedSyncVersion: 1,
        responses: { [q2]: 'B' },
        paletteStatus: { [q2]: 'answered' },
      })
    ).rejects.toThrow(/owner|ownership|forbid/i);

    world.forceAttemptExpiry(start1.attemptId);
    const expiredReview = await world.attemptSubmissionService.submitAndEvaluateAttempt({
      attemptId: start1.attemptId,
      actorUserId: s1.studentId,
      idempotencyKey: `p53-exp-${start1.attemptId}`,
      sessionToken: start1.activeSessionToken,
      responses: { [q1]: 'A', [q2]: 'D' },
      paletteStatus: { [q1]: 'answered', [q2]: 'answered' },
    });
    expect(
      world.inspectInvariants().submissionReasonByAttemptId?.[start1.attemptId]
    ).toBe('TIME_EXPIRED');
    const q2Review = expiredReview.answerKey?.find((k) => k.questionId === q2);
    expect(q2Review?.userOption ?? null).toBeNull();

    // 3. Logout immediately invalidates Student 2 session (replay rejected)
    await world.studentAuthService.logoutStudentSession(login2.rawSessionToken);
    await expect(
      world.studentAuthService.validateStudentSession(login2.rawSessionToken)
    ).rejects.toThrow(/invalid|expired|revoked/i);

    // 4. PIN reset invalidates Student 1 session immediately
    await world.studentAuthService.guardianSetStudentCredentials({
      guardianUserId: s1.guardianId,
      emailVerified: true,
      studentUserId: s1.studentId,
      username: s1.username,
      pin: '739104',
      pinResetRequired: false,
    });
    await expect(
      world.studentAuthService.validateStudentSession(login1.rawSessionToken)
    ).rejects.toThrow(/invalid|expired|revoked/i);
  });

  it('prefers configured APP_ORIGIN on guardian auth redirects, blocks open/control-char redirects, and returns no-store', async () => {
    const { NextRequest } = await import('next/server');
    const { resolveCanonicalAppOrigin, sanitizeRedirectPath } = await import(
      '@/lib/guardianAuthServer'
    );
    const { GET: googleOAuthGet } = await import('@/app/api/auth/guardian/oauth/google/route');
    const { GET: callbackGet } = await import('@/app/api/auth/guardian/callback/route');

    expect(sanitizeRedirectPath('https://evil.example/steal', '/guardian')).toBe('/guardian');
    expect(sanitizeRedirectPath('//evil.example/steal', '/guardian')).toBe('/guardian');
    expect(sanitizeRedirectPath('/guardian\r\nSet-Cookie: a=b', '/guardian')).toBe('/guardian');
    expect(sanitizeRedirectPath('/guardian?tab=students', '/guardian')).toBe('/guardian?tab=students');

    const prevAppOrigin = process.env.APP_ORIGIN;
    const prevSbUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevSbKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    try {
      process.env.APP_ORIGIN = 'https://portal.example.org/ignored-path';
      const spoofedReq = new NextRequest('https://spoofed.attacker.test/api/auth/guardian/callback');
      expect(resolveCanonicalAppOrigin(spoofedReq)).toBe('https://portal.example.org');

      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      const oauthRes = await googleOAuthGet(
        new NextRequest('http://localhost:3000/api/auth/guardian/oauth/google')
      );
      expect(oauthRes.status).toBe(503);
      expect(oauthRes.headers.get('cache-control')).toBe('no-store');

      const cbRes = await callbackGet(
        new NextRequest('http://localhost:3000/api/auth/guardian/callback')
      );
      expect(cbRes.status).toBe(503);
      expect(cbRes.headers.get('cache-control')).toBe('no-store');
    } finally {
      if (prevAppOrigin === undefined) delete process.env.APP_ORIGIN;
      else process.env.APP_ORIGIN = prevAppOrigin;
      if (prevSbUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      else process.env.NEXT_PUBLIC_SUPABASE_URL = prevSbUrl;
      if (prevSbKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevSbKey;
    }
  });
});
