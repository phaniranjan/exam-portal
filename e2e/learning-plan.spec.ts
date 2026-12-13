import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const AISSEE_LEARNING_PLAN = {
  serverTime: '2026-12-13T18:00:00.000Z',
  profile: {
    id: 'stu-1',
    displayName: 'Aarav Sharma',
    targetClass: 6,
  },
  exam: {
    id: 'exam-aissee',
    slug: 'aissee',
    name: 'AISSEE',
    targetClass: 6,
  },
  populationScope: {
    includesAllActiveCurriculumSubjects: true,
    excludedLegacyUnattributedSubjects: false,
    excludedLegacySubjectsCount: 0,
    freshnessBasis:
      'Questions in published subject pool not present in the student’s persisted evaluated attempt history (attempt_evaluation_items).',
  },
  thresholds: {
    minCompletedAttempts: 2,
    minAnsweredQuestions: 5,
    accuracyThreshold: 60,
    scorePercentageThreshold: 50,
  },
  summary: {
    totalSubjects: 4,
    needsAttentionCount: 1,
    insufficientDataCount: 2,
    onTrackCount: 1,
    untouchedSubjectsCount: 1,
  },
  subjects: [
    {
      priorityRank: 1,
      priorityTier: 'HIGH',
      subjectId: 'subj-math',
      subjectSlug: 'mathematics',
      subjectName: 'Mathematics',
      displayOrder: 1,
      status: 'NEEDS_ATTENTION',
      recommendationCode: 'WEAK_SUBJECT',
      recommendationLabel: 'Needs attention',
      reason: 'Accuracy (45%) and average score (42%) are below targets (60% / 50%).',
      hasBaseline: true,
      evidence: {
        completedAttempts: 3,
        answeredQuestions: 30,
        accuracyPercentage: 45,
        scorePercentage: 42,
      },
      availability: {
        eligiblePublishedQuestionsCount: 120,
        freshQuestionsCount: 90,
      },
      recommendedPaperActions: [
        {
          paperId: 'mock-math-1',
          title: 'AISSEE Class 6 Full Mock 1',
          paperOrigin: 'GENERATED_MOCK',
          actionType: 'START_MOCK',
          href: '/mocks/mock-math-1',
          subjectQuestionCount: 50,
          totalQuestionCount: 125,
          durationMinutes: 150,
        },
        {
          paperId: 'evil-phish',
          title: 'Should Never Render',
          paperOrigin: 'GENERATED_MOCK',
          actionType: 'START_MOCK',
          href: 'https://evil.example.com/steal',
          subjectQuestionCount: 10,
          totalQuestionCount: 10,
          durationMinutes: 30,
        },
      ],
    },
    {
      priorityRank: 2,
      priorityTier: 'MEDIUM',
      subjectId: 'subj-eng',
      subjectSlug: 'english',
      subjectName: 'English',
      displayOrder: 3,
      status: 'INSUFFICIENT_DATA',
      recommendationCode: 'NO_BASELINE',
      recommendationLabel: 'No baseline yet',
      reason: 'You have not attempted this subject yet.',
      hasBaseline: false,
      evidence: null,
      availability: {
        eligiblePublishedQuestionsCount: 80,
        freshQuestionsCount: 80,
      },
      recommendedPaperActions: [
        {
          paperId: 'hist-2024',
          title: 'AISSEE 2024 Official Paper',
          paperOrigin: 'HISTORICAL_OFFICIAL',
          actionType: 'PRACTICE_PAPER',
          href: '/practice/hist-2024',
          subjectQuestionCount: 25,
          totalQuestionCount: 125,
          durationMinutes: 150,
        },
      ],
    },
    {
      priorityRank: 3,
      priorityTier: 'MEDIUM',
      subjectId: 'subj-gk',
      subjectSlug: 'general-knowledge',
      subjectName: 'General Knowledge',
      displayOrder: 4,
      status: 'INSUFFICIENT_DATA',
      recommendationCode: 'INSUFFICIENT_EVIDENCE',
      recommendationLabel: 'Insufficient data',
      reason: 'Completed 1 attempt with 4 answered questions; at least 2 completed attempts needed.',
      hasBaseline: false,
      evidence: {
        completedAttempts: 1,
        answeredQuestions: 4,
        accuracyPercentage: 50,
        scorePercentage: 50,
      },
      availability: {
        eligiblePublishedQuestionsCount: 0,
        freshQuestionsCount: 0,
      },
      recommendedPaperActions: [],
    },
    {
      priorityRank: 4,
      priorityTier: 'LOW',
      subjectId: 'subj-intel',
      subjectSlug: 'intelligence',
      subjectName: 'Intelligence',
      displayOrder: 2,
      status: 'ON_TRACK',
      recommendationCode: 'ON_TRACK',
      recommendationLabel: 'On track',
      reason: 'Accuracy (82%) and average score (80%) meet target readiness thresholds.',
      hasBaseline: true,
      evidence: {
        completedAttempts: 3,
        answeredQuestions: 30,
        accuracyPercentage: 82,
        scorePercentage: 80,
      },
      availability: {
        eligiblePublishedQuestionsCount: 60,
        freshQuestionsCount: 40,
      },
      recommendedPaperActions: [],
    },
  ],
};

test.describe('Phase 3.3.3.2 Student Learning Plan Dashboard UI E2E & Accessibility', () => {
  test('@smoke renders priority cards in API order, safe links, empty states, mobile layout, and passes axe AA', async ({
    page,
  }) => {
    await page.route('**/api/student/learning-plan/priorities**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(AISSEE_LEARNING_PLAN),
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/learning-plan');

    const tryAgainButton = page.getByRole('button', { name: /Try Again/i });
    await tryAgainButton.waitFor({ state: 'visible', timeout: 5000 }).catch(() => null);
    if (await tryAgainButton.isVisible()) {
      await tryAgainButton.click();
    }

    await expect(
      page.getByRole('heading', { name: /Learning Plan for Aarav Sharma/i })
    ).toBeVisible();

    const cards = page.locator('article');
    await expect(cards).toHaveCount(4);
    await expect(cards.nth(0)).toContainText('Priority #1');
    await expect(cards.nth(0)).toContainText('Mathematics');
    await expect(cards.nth(0)).toContainText('Needs attention');
    await expect(cards.nth(1)).toContainText('English');
    await expect(cards.nth(1)).toContainText('No baseline yet');
    await expect(cards.nth(2)).toContainText('General Knowledge');
    await expect(cards.nth(2)).toContainText('Insufficient data');
    await expect(cards.nth(3)).toContainText('Intelligence');
    await expect(cards.nth(3)).toContainText('On track');

    // Valid links rendered; unsafe external URL filtered out; empty paper fallback shown
    await expect(page.getByRole('link', { name: /Start Mock/i })).toHaveAttribute(
      'href',
      '/mocks/mock-math-1'
    );
    await expect(page.getByRole('link', { name: /Practice Paper/i })).toHaveAttribute(
      'href',
      '/practice/hist-2024'
    );
    await expect(page.getByText('Should Never Render')).toHaveCount(0);
    await expect(
      page.getByText(/No eligible published practice papers are currently available for General Knowledge/i)
    ).toBeVisible();

    const desktopAxe = await new AxeBuilder({ page }).analyze();
    expect(desktopAxe.violations).toEqual([]);

    // Mobile responsive layout check
    await page.setViewportSize({ width: 390, height: 844 });
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(hasOverflow).toBe(false);

    const mobileAxe = await new AxeBuilder({ page }).analyze();
    expect(mobileAxe.violations).toEqual([]);

    // Navigating through a validated Start Mock action lands on /mocks/mock-math-1
    await page.getByRole('link', { name: /Start Mock/i }).click();
    await expect(page).toHaveURL(/\/mocks\/mock-math-1/);
  });

  test('handles exam switching, API error recovery with retry, and 401 session expiry cleanly', async ({
    page,
  }) => {
    let jnvstFailOnce = true;
    let triggerExpired = false;

    await page.route('**/api/student/learning-plan/priorities**', async (route) => {
      const reqUrl = new URL(route.request().url());
      if (triggerExpired) {
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({ error: 'Student session expired.' }),
        });
        return;
      }

      const examSlug = reqUrl.searchParams.get('examSlug') ?? 'aissee';
      if (examSlug === 'jnvst' && jnvstFailOnce) {
        jnvstFailOnce = false;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({ error: 'Temporary database timeout.' }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          ...AISSEE_LEARNING_PLAN,
          exam: {
            ...AISSEE_LEARNING_PLAN.exam,
            slug: examSlug,
            name: examSlug.toUpperCase(),
          },
        }),
      });
    });

    await page.goto('/learning-plan');
    const tryAgainInitial = page.getByRole('button', { name: /Try Again/i });
    await tryAgainInitial.waitFor({ state: 'visible', timeout: 5000 }).catch(() => null);
    if (await tryAgainInitial.isVisible()) {
      await tryAgainInitial.click();
    }
    await expect(page.getByRole('heading', { name: /Learning Plan for Aarav Sharma/i })).toBeVisible();

    // Switch to JNVST -> hits simulated 503 -> Retry succeeds
    await page.getByLabel('Exam').selectOption('jnvst');
    await expect(page.getByText('Temporary database timeout.')).toBeVisible();
    await page.getByRole('button', { name: /Try Again/i }).click();
    await expect(page.getByText(/for JNVST \(Class 6\)/i)).toBeVisible();

    // Session expires on refresh -> transitions cleanly to /login?reason=session_expired
    triggerExpired = true;
    await page.getByRole('button', { name: /Refresh Plan/i }).click();
    await expect(page).toHaveURL(/\/login\?reason=session_expired/);
  });
});
