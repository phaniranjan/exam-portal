import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const PAPER_ID = 'b5300000-0000-4000-9000-000000000531';

test.describe('Phase 5.3 HTTP security headers, CSRF, auth fail-closed & browser XSS checks', () => {
  test(
    'serves hardened security headers, non-secret health/ready probes, CSRF 403, and no-store auth gates',
    { tag: '@smoke' },
    async ({ request }) => {
      const loginRes = await request.get('/login');
      expect(loginRes.status()).toBe(200);

      const headers = loginRes.headers();
      expect(headers['x-powered-by']).toBeUndefined();
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['x-frame-options']).toBe('DENY');
      expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
      expect(headers['permissions-policy']).toContain('camera=()');
      expect(headers['cross-origin-opener-policy']).toBe('same-origin');
      expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");

      const healthRes = await request.get('/api/health');
      expect(healthRes.status()).toBe(200);
      expect(healthRes.headers()['cache-control']).toBe('no-store');
      const healthBody = await healthRes.json();
      expect(healthBody.status).toBe('ok');
      expect(healthBody.service).toBe('exam-portal');

      const readyRes = await request.get('/api/ready');
      expect([200, 503]).toContain(readyRes.status());
      expect(readyRes.headers()['cache-control']).toBe('no-store');
      const readyText = await readyRes.text();
      expect(readyText).not.toMatch(/postgres:|service_role|eyJ[A-Za-z0-9_-]{8,}/);

      const csrfRes = await request.post('/api/submit-test', {
        headers: {
          Origin: 'https://evil.example',
          Cookie: 'ep-student-session=phase53-dummy-token',
          'Content-Type': 'application/json',
        },
        data: { attemptId: 'att-1', responses: {} },
      });
      expect(csrfRes.status()).toBe(403);
      expect(csrfRes.headers()['cache-control']).toBe('no-store');

      const studentDashRes = await request.get('/api/student/dashboard');
      expect([401, 503]).toContain(studentDashRes.status());
      expect(studentDashRes.headers()['cache-control']).toBe('no-store');

      const adminDashRes = await request.get('/api/admin/dashboard');
      expect([401, 503]).toContain(adminDashRes.status());
      expect(adminDashRes.headers()['cache-control']).toBe('no-store');
    }
  );

  test(
    'renders untrusted content safely without script execution, open redirects, or WCAG violations',
    { tag: '@smoke' },
    async ({ page, baseURL }) => {
      await page.route(`**/api/student/mocks/${PAPER_ID}`, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            serverTime: '2026-12-13T12:00:00.000Z',
            profile: {
              id: 'stu-sec-1',
              displayName: 'Security Test Student',
              targetClass: 6,
              accountStatus: 'active',
              sessionStatus: 'active',
              sessionExpiresAt: '2026-12-13T16:00:00.000Z',
            },
            mock: {
              id: PAPER_ID,
              examId: 'exam-aissee',
              examSlug: 'aissee',
              examName: 'AISSEE',
              title: 'AISSEE Security Verification Paper <script>window.__xssExecuted=1</script>',
              year: 2026,
              targetClass: 6,
              durationMinutes: 150,
              totalMarks: 15,
              sections: ['Mathematics'],
              questionCount: 5,
              languageCode: 'en',
              shuffleQuestions: true,
              shuffleOptions: true,
              negativeMarkingEnabled: false,
              publishedAt: '2026-12-12T10:00:00.000Z',
              attemptState: 'not_started',
              activeAttempt: null,
              completedAttemptCount: 0,
              latestResult: null,
              bestPercentage: null,
            },
            instructions: {
              durationMinutes: 150,
              questionCount: 5,
              totalMarks: 15,
              sections: ['Mathematics'],
              languageCode: 'en',
              shuffleQuestions: true,
              shuffleOptions: true,
              negativeMarkingEnabled: false,
              rules: [
                'Stay calm and verify calculations <img src=x onerror="window.__xssExecuted=1">',
                '$\\href{javascript:window.__xssExecuted=1}{malicious}$',
              ],
            },
          }),
        });
      });

      await page.goto(`/mocks/${PAPER_ID}`);
      const tryAgainButton = page.getByRole('button', { name: /Try Again/i });
      await tryAgainButton.waitFor({ state: 'visible', timeout: 5000 }).catch(() => null);
      if (await tryAgainButton.isVisible()) {
        await tryAgainButton.click();
      }
      await expect(page.getByText(/AISSEE Security Verification Paper/)).toBeVisible();

      const xssFlag = await page.evaluate(
        () => (window as unknown as { __xssExecuted?: number }).__xssExecuted ?? null
      );
      expect(xssFlag).toBeNull();

      const axeResults = await new AxeBuilder({ page }).analyze();
      expect(axeResults.violations).toEqual([]);

      // Open redirect query on login never leaves the portal origin
      await page.goto('/login?next=//evil.example/phish');
      expect(new URL(page.url()).origin).toBe(new URL(baseURL!).origin);
    }
  );
});
