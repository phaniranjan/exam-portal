import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const PAPER_ID = 'mock-exec-324';

test.describe('Phase 3.2.4 Mobile CBT Workflow & Accessibility', () => {
  test(
    'supports mobile viewport instructions-to-exam transition without horizontal overflow or axe violations',
    { tag: '@smoke' },
    async ({ page }) => {
    await page.route(`**/api/student/mocks/${PAPER_ID}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({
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
            title: 'AISSEE Class 6 Mobile Mock',
            year: 2026,
            targetClass: 6,
            durationMinutes: 150,
            totalMarks: 300,
            sections: ['Mathematics', 'Intelligence'],
            questionCount: 50,
            languageCode: 'en',
            shuffleQuestions: true,
            shuffleOptions: true,
            negativeMarkingEnabled: true,
            publishedAt: '2026-12-12T10:00:00.000Z',
            attemptState: 'in_progress',
            activeAttempt: {
              attemptId: 'att-mobile-1',
              startedAt: '2026-12-13T11:45:00.000Z',
              expiresAt: '2026-12-13T14:15:00.000Z',
              remainingSeconds: 9000,
              answeredCount: 10,
              lastSyncVersion: 4,
            },
            completedAttemptCount: 0,
            latestResult: null,
            bestPercentage: null,
          },
          instructions: {
            durationMinutes: 150,
            questionCount: 50,
            totalMarks: 300,
            sections: ['Mathematics', 'Intelligence'],
            languageCode: 'en',
            shuffleQuestions: true,
            shuffleOptions: true,
            negativeMarkingEnabled: true,
            rules: [
              'The server timer starts immediately when you confirm and begin the mock.',
              'Responses autosave periodically and offline answers recover when reconnected.',
            ],
          },
        }),
      });
    });

    await page.route('**/api/attempts', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          attemptId: 'att-mobile-1',
          paperId: PAPER_ID,
          status: 'IN_PROGRESS',
          startedAt: '2026-12-13T11:45:00.000Z',
          expiresAt: '2026-12-13T14:15:00.000Z',
          serverTime: '2026-12-13T12:00:00.000Z',
          durationMinutes: 150,
          activeSessionToken: 'sess-mobile-1',
          responses: {},
          paletteStatus: {},
          questionOrder: ['q-2', 'q-1'],
          questionOptionOrders: { 'q-2': ['D', 'A', 'C', 'B'] },
          lastSyncVersion: 4,
          resumed: true,
        }),
      });
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/mocks/${PAPER_ID}`);
    const tryAgainButton = page.getByRole('button', { name: /Try Again/i });
    await tryAgainButton.waitFor({ state: 'visible', timeout: 5000 }).catch(() => null);
    if (await tryAgainButton.isVisible()) {
      await tryAgainButton.click();
    }

    await expect(page.getByText('10 questions saved')).toBeVisible();
    await expect(page.getByRole('button', { name: /Resume Mock/i })).toBeEnabled();

    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(mobileOverflow).toBe(false);

    const resumeAxe = await new AxeBuilder({ page }).analyze();
    expect(resumeAxe.violations).toEqual([]);

    // Resume routes cleanly to /test/[paperId] with fail-closed SSR fallback also passing mobile accessibility
    await page.getByRole('button', { name: /Resume Mock/i }).click();
    await expect(page).toHaveURL(new RegExp(`/test/${PAPER_ID}$`));
    await expect(page.getByRole('heading', { name: /Exam Service Unavailable/i })).toBeVisible();

    const arenaMobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(arenaMobileOverflow).toBe(false);

    const arenaAxe = await new AxeBuilder({ page }).analyze();
    expect(arenaAxe.violations).toEqual([]);
  });
});
