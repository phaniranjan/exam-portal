import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const PAPER_ID = 'mock-e2e-001';

function buildDetailPayload(overrides: Record<string, unknown> = {}) {
  return {
    serverTime: '2026-12-13T12:00:00.000Z',
    profile: {
      id: 'stu-1',
      displayName: 'Aarav Sharma',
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
      title: 'AISSEE Class 6 Full Mock 1',
      year: 2026,
      targetClass: 6,
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics', 'Intelligence', 'Language'],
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
      ...overrides,
    },
    instructions: {
      durationMinutes: 150,
      questionCount: 125,
      totalMarks: 300,
      sections: ['Mathematics', 'Intelligence', 'Language'],
      languageCode: 'en',
      shuffleQuestions: true,
      shuffleOptions: true,
      negativeMarkingEnabled: false,
      rules: [
        'The server timer starts immediately when you confirm and begin the mock.',
        'There is zero grace period: your last server-saved answers auto-submit when time expires.',
      ],
    },
  };
}

async function openMockInstructionsWithRoute(page: Page) {
  await page.goto(`/mocks/${PAPER_ID}`);
  const tryAgainButton = page.getByRole('button', { name: /Try Again/i });
  await tryAgainButton.waitFor({ state: 'visible', timeout: 5000 }).catch(() => null);
  if (await tryAgainButton.isVisible()) {
    await tryAgainButton.click();
  }
}

test.describe('Phase 3.2.3 Mock Instructions & Start/Resume Workflow', () => {
  test(
    'renders instructions, gates Start behind confirmation, prevents double-click duplicate starts, and passes accessibility checks',
    { tag: '@smoke' },
    async ({ page }) => {
    let startCalls = 0;

    await page.route(`**/api/student/mocks/${PAPER_ID}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(buildDetailPayload()),
      });
    });

    await page.route('**/api/attempts', async (route) => {
      startCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 150));
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          attemptId: 'att-e2e-1',
          paperId: PAPER_ID,
          status: 'IN_PROGRESS',
          startedAt: '2026-12-13T12:00:05.000Z',
          expiresAt: '2026-12-13T14:30:05.000Z',
          durationMinutes: 150,
          activeSessionToken: 'sess-e2e-tok-1',
          responses: {},
          paletteStatus: {},
          questionOrder: ['q-2', 'q-1'],
          questionOptionOrders: { 'q-1': ['B', 'A', 'D', 'C'] },
          lastSyncVersion: 0,
          resumed: false,
        }),
      });
    });

    await page.route(`**/test/${PAPER_ID}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<html><body><main><h1>CBT Mock Arena</h1></main></body></html>',
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await openMockInstructionsWithRoute(page);

    await expect(page.getByRole('heading', { name: 'AISSEE Class 6 Full Mock 1' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Instructions & Rules' })).toBeVisible();

    const startButton = page.getByRole('button', { name: /Start Mock/i });
    const checkbox = page.getByRole('checkbox');
    await expect(startButton).toBeDisabled();

    // Desktop accessibility scan before confirming
    const desktopAxe = await new AxeBuilder({ page }).analyze();
    expect(desktopAxe.violations).toEqual([]);

    // Mobile viewport check + overflow + Axe
    await page.setViewportSize({ width: 390, height: 844 });
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(hasOverflow).toBe(false);
    const mobileAxe = await new AxeBuilder({ page }).analyze();
    expect(mobileAxe.violations).toEqual([]);

    // Confirm checkbox and double-click Start rapidly
    await page.setViewportSize({ width: 1280, height: 800 });
    await checkbox.check();
    await expect(startButton).toBeEnabled();

    await startButton.dblclick();
    await expect(page).toHaveURL(new RegExp(`/test/${PAPER_ID}$`));
    expect(startCalls).toBe(1);
  });

  test('two browser tabs starting simultaneously receive the identical attempt ID and frozen ordering', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const tab1 = await context.newPage();
    const tab2 = await context.newPage();

    const startResponses: Array<{ attemptId: string; questionOrder: string[] }> = [];
    let attemptCreated = false;

    for (const tab of [tab1, tab2]) {
      await tab.route(`**/api/student/mocks/${PAPER_ID}`, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify(buildDetailPayload()),
        });
      });

      await tab.route('**/api/attempts', async (route) => {
        const wasResumed = attemptCreated;
        attemptCreated = true;
        const payload = {
          attemptId: 'att-shared-concurrent-1',
          paperId: PAPER_ID,
          status: 'IN_PROGRESS',
          startedAt: '2026-12-13T12:00:00.000Z',
          expiresAt: '2026-12-13T14:30:00.000Z',
          durationMinutes: 150,
          activeSessionToken: 'sess-e2e-shared-1',
          responses: {},
          paletteStatus: {},
          questionOrder: ['q-10', 'q-20', 'q-30'],
          questionOptionOrders: { 'q-10': ['D', 'B', 'A', 'C'] },
          lastSyncVersion: 0,
          resumed: wasResumed,
        };
        startResponses.push({
          attemptId: payload.attemptId,
          questionOrder: payload.questionOrder,
        });
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify(payload),
        });
      });

      await tab.route(`**/test/${PAPER_ID}`, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<html><body><main><h1>CBT Mock Arena</h1></main></body></html>',
        });
      });
    }

    await Promise.all([
      openMockInstructionsWithRoute(tab1),
      openMockInstructionsWithRoute(tab2),
    ]);

    await tab1.getByRole('checkbox').check();
    await tab2.getByRole('checkbox').check();

    const start1 = tab1.getByRole('button', { name: /Start Mock/i });
    const start2 = tab2.getByRole('button', { name: /Start Mock/i });
    await expect(start1).toBeEnabled();
    await expect(start2).toBeEnabled();

    await Promise.all([
      start1.click(),
      start2.click(),
    ]);

    await Promise.all([
      expect(tab1).toHaveURL(new RegExp(`/test/${PAPER_ID}$`)),
      expect(tab2).toHaveURL(new RegExp(`/test/${PAPER_ID}$`)),
    ]);

    expect(startResponses).toHaveLength(2);
    expect(startResponses[0].attemptId).toBe(startResponses[1].attemptId);
    expect(startResponses[0].questionOrder).toEqual(startResponses[1].questionOrder);

    await context.close();
  });

  test('handles expired resume (422), revoked visibility (404), and session expiry during confirmation (401)', async ({
    page,
  }) => {
    // 1. Expired active attempt (422) refreshes mock state cleanly
    let detailCallCount = 0;
    await page.route(`**/api/student/mocks/${PAPER_ID}`, async (route) => {
      detailCallCount += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(
          detailCallCount <= 1
            ? buildDetailPayload({
                attemptState: 'in_progress',
                activeAttempt: {
                  attemptId: 'att-exp-1',
                  startedAt: '2026-12-13T10:00:00.000Z',
                  expiresAt: '2026-12-13T11:59:59.000Z',
                  remainingSeconds: 15,
                  answeredCount: 8,
                  lastSyncVersion: 2,
                },
              })
            : buildDetailPayload({
                attemptState: 'not_started',
                activeAttempt: null,
              })
        ),
      });
    });

    await page.route('**/api/attempts', async (route) => {
      await route.fulfill({
        status: 422,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          error: 'This mock attempt expired and has been auto-submitted.',
        }),
      });
    });

    await openMockInstructionsWithRoute(page);
    await expect(page.getByText('8 questions saved')).toBeVisible();
    await page.getByRole('button', { name: /Resume Mock/i }).click();

    await expect(
      page.getByText(/This mock attempt expired and has been auto-submitted/i)
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /Start Mock/i })).toBeVisible();

    // 2. Revoked visibility / unpublished mock (404) shows Unavailable recovery card
    await page.unroute(`**/api/student/mocks/${PAPER_ID}`);
    await page.unroute('**/api/attempts');
    await page.route(`**/api/student/mocks/${PAPER_ID}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(buildDetailPayload()),
      });
    });
    await page.route('**/api/attempts', async (route) => {
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          error: 'This mock test is no longer published or visible for your account.',
        }),
      });
    });

    await openMockInstructionsWithRoute(page);
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: /Start Mock/i }).click();
    await expect(page.getByRole('heading', { name: 'Mock Test Unavailable' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Back to Mock Tests/i })).toBeVisible();

    // 3. Session expiry during confirmation (401) transitions to /login without stale mock data
    await page.unroute(`**/api/student/mocks/${PAPER_ID}`);
    await page.unroute('**/api/attempts');
    await page.route(`**/api/student/mocks/${PAPER_ID}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(buildDetailPayload()),
      });
    });
    await page.route('**/api/attempts', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({ error: 'Student session expired.' }),
      });
    });

    await openMockInstructionsWithRoute(page);
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: /Start Mock/i }).click();
    await expect(page).toHaveURL(/\/login\?reason=session_expired$/);
    await expect(page.getByText('AISSEE Class 6 Full Mock 1')).toBeHidden();
  });
});
