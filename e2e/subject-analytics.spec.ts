import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const DASHBOARD_PAYLOAD = {
  serverTime: '2026-12-13T16:00:00.000Z',
  profile: {
    id: 'stu-1',
    displayName: 'Aarav Sharma',
    targetClass: 6,
    accountStatus: 'active',
    sessionStatus: 'active',
    sessionExpiresAt: '2026-12-13T19:00:00.000Z',
  },
  activeAttempt: null,
  availableExaminations: [
    {
      id: 'paper-1',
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
      hasActiveAttempt: false,
    },
  ],
  expiredUnfinalizedCount: 0,
};

const POPULATED_ANALYTICS = {
  serverTime: '2026-12-13T16:00:00.000Z',
  profile: {
    id: 'stu-1',
    displayName: 'Aarav Sharma',
    targetClass: 6,
  },
  filters: {
    examSlug: null,
    targetClass: 6,
    fromDate: null,
    toDate: null,
    trendLimit: 20,
  },
  populationScope: {
    allFilteredAttemptsSummarized: 2,
    recentAttemptsShownInTrend: 2,
    trendLimit: 20,
    isTrendTruncated: false,
  },
  thresholds: {
    minCompletedAttempts: 2,
    minAnsweredQuestions: 5,
    accuracyThreshold: 60,
    scorePercentageThreshold: 50,
  },
  totalCompletedAttempts: 2,
  weakSubjects: [
    {
      subjectId: 'subj-math',
      subjectSlug: 'mathematics',
      subjectName: 'Mathematics',
      accuracyPercentage: 40,
      averageScorePercentage: 33.33,
      completedAttemptsCount: 2,
      answeredQuestions: 5,
      reason: 'Accuracy (40%) is below 60%.',
    },
  ],
  subjects: [
    {
      subjectId: 'subj-math',
      subjectSlug: 'mathematics',
      subjectName: 'Mathematics',
      displayOrder: 1,
      completedAttemptsCount: 2,
      totalQuestions: 6,
      answeredQuestions: 5,
      correctCount: 2,
      incorrectCount: 3,
      unansweredCount: 1,
      totalMarksAvailable: 18,
      marksObtained: 6,
      accuracyPercentage: 40,
      averageScorePercentage: 33.33,
      weakSubjectStatus: 'needs_improvement',
      isWeak: true,
      latestPerformance: {
        attemptId: 'att-2',
        paperId: 'p-2',
        paperTitle: 'AISSEE Class 6 Mock 2',
        submittedAt: '2026-12-12T10:00:00.000Z',
        evaluatedAt: '2026-12-12T10:00:01.000Z',
        marksObtained: 3,
        totalMarksAvailable: 9,
        scorePercentage: 33.33,
        accuracyPercentage: 50,
      },
      bestPerformance: {
        attemptId: 'att-1',
        paperId: 'p-1',
        paperTitle: 'AISSEE Class 6 Mock 1',
        submittedAt: '2026-12-10T10:00:00.000Z',
        evaluatedAt: '2026-12-10T10:00:01.000Z',
        marksObtained: 3,
        totalMarksAvailable: 9,
        scorePercentage: 33.33,
        accuracyPercentage: 33.33,
      },
    },
    {
      subjectId: 'subj-intel',
      subjectSlug: 'intelligence',
      subjectName: 'Intelligence',
      displayOrder: 2,
      completedAttemptsCount: 2,
      totalQuestions: 5,
      answeredQuestions: 5,
      correctCount: 4,
      incorrectCount: 1,
      unansweredCount: 0,
      totalMarksAvailable: 10,
      marksObtained: 8,
      accuracyPercentage: 80,
      averageScorePercentage: 80,
      weakSubjectStatus: 'on_track',
      isWeak: false,
      latestPerformance: {
        attemptId: 'att-2',
        paperId: 'p-2',
        paperTitle: 'AISSEE Class 6 Mock 2',
        submittedAt: '2026-12-12T10:00:00.000Z',
        evaluatedAt: '2026-12-12T10:00:01.000Z',
        marksObtained: 4,
        totalMarksAvailable: 5,
        scorePercentage: 80,
        accuracyPercentage: 80,
      },
      bestPerformance: {
        attemptId: 'att-1',
        paperId: 'p-1',
        paperTitle: 'AISSEE Class 6 Mock 1',
        submittedAt: '2026-12-10T10:00:00.000Z',
        evaluatedAt: '2026-12-10T10:00:01.000Z',
        marksObtained: 4,
        totalMarksAvailable: 5,
        scorePercentage: 80,
        accuracyPercentage: 80,
      },
    },
  ],
  trend: [
    {
      attemptId: 'att-1',
      paperId: 'p-1',
      paperTitle: 'AISSEE Class 6 Mock 1',
      examSlug: 'aissee',
      examName: 'AISSEE',
      targetClass: 6,
      completedAt: '2026-12-10T10:00:00.000Z',
      subjects: [
        {
          subjectId: 'subj-math',
          subjectSlug: 'mathematics',
          subjectName: 'Mathematics',
          displayOrder: 1,
          marksObtained: 3,
          totalMarksAvailable: 9,
          scorePercentage: 33.33,
          accuracyPercentage: 33.33,
          questionCount: 3,
          correctCount: 1,
          incorrectCount: 2,
          unansweredCount: 0,
        },
        {
          subjectId: 'subj-intel',
          subjectSlug: 'intelligence',
          subjectName: 'Intelligence',
          displayOrder: 2,
          marksObtained: 4,
          totalMarksAvailable: 5,
          scorePercentage: 80,
          accuracyPercentage: 80,
          questionCount: 3,
          correctCount: 2,
          incorrectCount: 1,
          unansweredCount: 0,
        },
      ],
    },
    {
      attemptId: 'att-2',
      paperId: 'p-2',
      paperTitle: 'AISSEE Class 6 Mock 2',
      examSlug: 'aissee',
      examName: 'AISSEE',
      targetClass: 6,
      completedAt: '2026-12-12T10:00:00.000Z',
      subjects: [
        {
          subjectId: 'subj-math',
          subjectSlug: 'mathematics',
          subjectName: 'Mathematics',
          displayOrder: 1,
          marksObtained: 3,
          totalMarksAvailable: 9,
          scorePercentage: 33.33,
          accuracyPercentage: 50,
          questionCount: 3,
          correctCount: 1,
          incorrectCount: 1,
          unansweredCount: 1,
        },
      ],
    },
  ],
};

test.describe('Phase 3.3.2 Subject-wise Performance Analytics E2E & Accessibility', () => {
  test('renders subject cards, weak areas, trend visualization, filters, empty state, and passes mobile axe AA', async ({
    page,
  }) => {
    const requestedUrls: string[] = [];

    await page.route('**/api/student/dashboard', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(DASHBOARD_PAYLOAD),
      });
    });

    await page.route('**/api/student/analytics/subjects**', async (route) => {
      const reqUrl = new URL(route.request().url());
      requestedUrls.push(reqUrl.pathname + reqUrl.search);

      const examSlug = reqUrl.searchParams.get('examSlug');
      if (examSlug === 'jnvst') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            ...POPULATED_ANALYTICS,
            filters: { ...POPULATED_ANALYTICS.filters, examSlug: 'jnvst' },
            populationScope: {
              allFilteredAttemptsSummarized: 0,
              recentAttemptsShownInTrend: 0,
              trendLimit: 20,
              isTrendTruncated: false,
            },
            totalCompletedAttempts: 0,
            weakSubjects: [],
            subjects: [],
            trend: [],
          }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(POPULATED_ANALYTICS),
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/dashboard');

    const tryAgainButton = page.getByRole('button', { name: /Try Again/i });
    await tryAgainButton.waitFor({ state: 'visible', timeout: 5000 }).catch(() => null);
    if (await tryAgainButton.isVisible()) {
      await tryAgainButton.click();
    }

    await expect(page.getByRole('heading', { name: 'Subject-wise Performance' })).toBeVisible();
    await expect(page.getByText(/All filtered attempts summarized:/i)).toBeVisible();
    await expect(page.getByText(/Recent attempts shown:/i)).toBeVisible();
    await expect(page.getByText('Accuracy (excludes skipped)').first()).toBeVisible();
    await expect(page.getByText('Focus Areas Detected (1)')).toBeVisible();
    await expect(page.getByText('Needs Improvement')).toBeVisible();
    await expect(page.getByText('On Track')).toBeVisible();
    await expect(page.getByText('AISSEE Class 6 Mock 1').first()).toBeVisible();
    await expect(page.getByText('AISSEE Class 6 Mock 2').first()).toBeVisible();

    // Accessibility check with populated analytics
    const desktopAxe = await new AxeBuilder({ page }).analyze();
    expect(desktopAxe.violations).toEqual([]);

    // Mobile responsive overflow + Axe check
    await page.setViewportSize({ width: 390, height: 844 });
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(hasOverflow).toBe(false);
    const mobileAxe = await new AxeBuilder({ page }).analyze();
    expect(mobileAxe.violations).toEqual([]);

    // Filtering triggers GET /api/student/analytics/subjects?examSlug=jnvst -> renders empty state cleanly
    await Promise.all([
      page.waitForResponse((res) => res.url().includes('examSlug=jnvst')),
      page.getByLabel('Exam Filter').selectOption('jnvst'),
    ]);
    await expect(page.getByText('No completed assessments yet')).toBeVisible();
    expect(requestedUrls.some((u) => u.includes('examSlug=jnvst'))).toBe(true);

    // Resetting restores populated analytics
    await Promise.all([
      page.waitForResponse((res) => res.url().endsWith('/api/student/analytics/subjects')),
      page.getByRole('button', { name: /Reset Analytics Filters/i }).click(),
    ]);
    await expect(page.getByText('Focus Areas Detected (1)')).toBeVisible();
  });
});
