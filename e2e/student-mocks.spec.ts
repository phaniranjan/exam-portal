import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const BASE_PAYLOAD = {
  serverTime: '2026-12-13T12:00:00.000Z',
  profile: {
    id: 'stu-1',
    displayName: 'Aarav Sharma',
    targetClass: 6 as const,
    accountStatus: 'active',
    sessionStatus: 'active' as const,
    sessionExpiresAt: '2026-12-13T16:00:00.000Z',
  },
  filters: {
    examSlug: null,
    targetClass: 6 as const,
    languageCode: null,
    attemptState: null,
    searchQuery: null,
  },
  summary: {
    totalAvailable: 3,
    inProgressCount: 1,
    completedCount: 1,
    notStartedCount: 1,
  },
  mocks: [
    {
      id: 'mock-not-started',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE',
      title: 'AISSEE Class 6 Full Mock 1',
      year: 2026,
      targetClass: 6,
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics', 'Intelligence'],
      questionCount: 125,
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
    {
      id: 'mock-in-progress',
      examId: 'exam-jnvst',
      examSlug: 'jnvst',
      examName: 'JNVST',
      title: 'JNVST Class 6 Mock Hindi',
      year: 2026,
      targetClass: 6,
      durationMinutes: 120,
      totalMarks: 100,
      sections: ['Mental Ability', 'Arithmetic'],
      questionCount: 80,
      languageCode: 'hi',
      shuffleQuestions: true,
      shuffleOptions: false,
      negativeMarkingEnabled: false,
      publishedAt: '2026-12-11T10:00:00.000Z',
      attemptState: 'in_progress',
      activeAttempt: {
        attemptId: 'att-active-1',
        startedAt: '2026-12-13T11:30:00.000Z',
        expiresAt: '2026-12-13T12:15:00.000Z',
        remainingSeconds: 900,
        answeredCount: 2,
        lastSyncVersion: 3,
      },
      completedAttemptCount: 0,
      latestResult: null,
      bestPercentage: null,
    },
    {
      id: 'mock-completed',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE',
      title: 'AISSEE Class 6 Full Mock 2',
      year: 2026,
      targetClass: 6,
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics', 'General Knowledge'],
      questionCount: 125,
      languageCode: 'bilingual_en_hi',
      shuffleQuestions: true,
      shuffleOptions: true,
      negativeMarkingEnabled: true,
      publishedAt: '2026-12-10T10:00:00.000Z',
      attemptState: 'completed',
      activeAttempt: null,
      completedAttemptCount: 2,
      latestResult: {
        attemptId: 'att-eval-latest',
        evaluationId: 'eval-2',
        totalScore: 228,
        maxScore: 300,
        percentage: 76,
        accuracy: 80,
        submittedAt: '2026-12-12T10:10:00.000Z',
        evaluatedAt: '2026-12-12T10:10:01.000Z',
      },
      bestPercentage: 92,
    },
  ],
};

test.describe('Phase 3.2.2 Student Mock Dashboard UI E2E & Accessibility', () => {
  test(
    'filters via GET /api/student/mocks, renders all three states with separate best & latest scores, passes axe AA, and stays responsive on mobile',
    { tag: '@smoke' },
    async ({ page }) => {
    const requestedUrls: string[] = [];

    await page.route('**/api/student/mocks**', async (route) => {
      const reqUrl = new URL(route.request().url());
      requestedUrls.push(reqUrl.pathname + reqUrl.search);

      const examSlug = reqUrl.searchParams.get('examSlug');
      const languageCode = reqUrl.searchParams.get('languageCode');
      const attemptState = reqUrl.searchParams.get('attemptState');
      const q = (reqUrl.searchParams.get('q') ?? '').trim().toLowerCase();

      const filtered = BASE_PAYLOAD.mocks.filter((item) => {
        if (examSlug && item.examSlug !== examSlug) return false;
        if (languageCode && item.languageCode !== languageCode) return false;
        if (attemptState && item.attemptState !== attemptState) return false;
        if (q && !item.title.toLowerCase().includes(q)) return false;
        return true;
      });

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          ...BASE_PAYLOAD,
          filters: {
            examSlug,
            targetClass: 6,
            languageCode,
            attemptState,
            searchQuery: q || null,
          },
          mocks: filtered,
        }),
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/mocks');

    // Recover cleanly through GET /api/student/mocks when Supabase env is unconfigured in local/CI E2E
    const tryAgainButton = page.getByRole('button', { name: /Try Again/i });
    await tryAgainButton.waitFor({ state: 'visible', timeout: 5000 }).catch(() => null);
    if (await tryAgainButton.isVisible()) {
      await tryAgainButton.click();
    }

    await expect(page.getByRole('heading', { name: 'Aarav Sharma' })).toBeVisible();
    await expect(page.getByText('AISSEE Class 6 Full Mock 1')).toBeVisible();
    await expect(page.getByText('JNVST Class 6 Mock Hindi')).toBeVisible();
    await expect(page.getByText('AISSEE Class 6 Full Mock 2')).toBeVisible();

    // Distinct actions & best vs latest scores on completed mock
    await expect(page.getByRole('link', { name: /Start Mock/i })).toHaveAttribute(
      'href',
      '/mocks/mock-not-started'
    );
    await expect(page.getByRole('link', { name: /Resume Mock/i })).toHaveAttribute(
      'href',
      '/mocks/mock-in-progress'
    );
    await expect(page.getByRole('link', { name: /View Result/i })).toHaveAttribute(
      'href',
      '/results/att-eval-latest'
    );
    await expect(page.getByText('92%')).toBeVisible();
    await expect(page.getByText('228/300 (76%)')).toBeVisible();

    // Filters delegate to GET /api/student/mocks
    await Promise.all([
      page.waitForResponse((res) => res.url().includes('examSlug=jnvst')),
      page.getByLabel('Exam').selectOption('jnvst'),
    ]);
    await expect(page.getByText('JNVST Class 6 Mock Hindi')).toBeVisible();
    await expect(page.getByText('AISSEE Class 6 Full Mock 1')).toBeHidden();
    expect(requestedUrls.some((u) => u.includes('examSlug=jnvst'))).toBe(true);

    await Promise.all([
      page.waitForResponse((res) => res.url().includes('languageCode=hi')),
      page.getByLabel('Language').selectOption('hi'),
    ]);
    expect(requestedUrls.some((u) => u.includes('languageCode=hi'))).toBe(true);

    await Promise.all([
      page.waitForResponse((res) => res.url().includes('attemptState=in_progress')),
      page.getByRole('button', { name: /In Progress/i }).click(),
    ]);
    expect(requestedUrls.some((u) => u.includes('attemptState=in_progress'))).toBe(true);

    await Promise.all([
      page.waitForResponse((res) => res.url().endsWith('/api/student/mocks')),
      page.getByRole('button', { name: /Reset filters/i }).click(),
    ]);
    await expect(page.getByText('AISSEE Class 6 Full Mock 1')).toBeVisible();

    // Desktop accessibility scan
    const desktopAxe = await new AxeBuilder({ page }).analyze();
    expect(desktopAxe.violations).toEqual([]);

    // Mobile responsive layout check (390x844) + zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(hasOverflow).toBe(false);

    const mobileAxe = await new AxeBuilder({ page }).analyze();
    expect(mobileAxe.violations).toEqual([]);
  });

  test('clears stale mock data and transitions cleanly to login when session expires while /mocks is open', async ({
    page,
  }) => {
    let sessionExpired = false;

    await page.route('**/api/student/mocks**', async (route) => {
      if (sessionExpired) {
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({ error: 'Student authentication session has expired.' }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(BASE_PAYLOAD),
      });
    });

    await page.goto('/mocks');
    const tryAgainButton = page.getByRole('button', { name: /Try Again/i });
    await tryAgainButton.waitFor({ state: 'visible', timeout: 5000 }).catch(() => null);
    if (await tryAgainButton.isVisible()) {
      await tryAgainButton.click();
    }

    await expect(page.getByText('AISSEE Class 6 Full Mock 1')).toBeVisible();

    // Simulate server session expiration while /mocks remains open
    sessionExpired = true;
    await page.getByRole('button', { name: /Refresh mock tests/i }).click();

    await expect(page.getByText('AISSEE Class 6 Full Mock 1')).toBeHidden();
    await page.waitForURL('**/login?reason=session_expired');
    await expect(
      page.getByText('Your study session ended. Sign in again to continue.')
    ).toBeVisible();
  });
});
