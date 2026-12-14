import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const DASHBOARD_PAYLOAD = {
  serverTime: '2026-12-14T08:00:00.000Z',
  profile: {
    id: 'stu-1',
    displayName: 'Aarav Sharma',
    targetClass: 6,
    accountStatus: 'active',
    sessionStatus: 'active',
    sessionExpiresAt: '2026-12-14T11:00:00.000Z',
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

const POPULATED_UNIFIED = {
  serverTime: '2026-12-14T08:00:00.000Z',
  profile: { id: 'stu-1', displayName: 'Aarav Sharma', targetClass: 6 },
  filters: {
    examSlug: null,
    targetClass: 6,
    subjectId: null,
    activityKind: 'ALL',
    fromDate: null,
    toDate: null,
    limit: 5,
    cursor: null,
  },
  trendConfig: { minEvaluations: 6, windowSize: 3, movementThresholdPoints: 5 },
  populationScope: {
    mockKpisIncludeMultiSubjectFullPapers: true,
    practiceKpisFilteredBySubject: false,
    excludedLegacyUnattributedFromSubjectTrends: true,
    ordering: 'evaluated_at DESC, activity_kind ASC, id ASC',
  },
  summary: {
    mockAttemptsCount: 2,
    practiceSessionsCount: 2,
    combinedCompletedCount: 4,
    averageScorePercentage: 71.5,
    averageAccuracy: 76.4,
    totalAnsweredQuestions: 84,
    mock: {
      completedCount: 2,
      averageScorePercentage: 65,
      accuracy: 70,
      answeredQuestions: 60,
      correctCount: 42,
      incorrectCount: 18,
      unansweredCount: 5,
      bestPercentage: 74,
      latestPercentage: 74,
      latestEvaluatedAt: '2026-12-14T07:30:00.000Z',
    },
    practice: {
      completedCount: 2,
      averageScorePercentage: 78,
      accuracy: 82.8,
      answeredQuestions: 24,
      correctCount: 20,
      incorrectCount: 4,
      unansweredCount: 0,
      bestPercentage: 85,
      latestPercentage: 85,
      latestEvaluatedAt: '2026-12-14T07:45:00.000Z',
    },
  },
  history: {
    items: [
      {
        id: 'prac-e2e-1',
        activityKind: 'SUBJECT_PRACTICE',
        title: 'Mathematics Focused Practice',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        paperId: null,
        subjectId: 'subj-math',
        subjectSlug: 'mathematics',
        subjectName: 'Mathematics',
        submissionReason: 'USER_SUBMITTED',
        startedAt: '2026-12-14T07:30:00.000Z',
        submittedAt: '2026-12-14T07:44:00.000Z',
        evaluatedAt: '2026-12-14T07:45:00.000Z',
        timeTakenSeconds: 840,
        totalScore: 24,
        maxScore: 30,
        percentage: 80,
        accuracy: 85,
        correctCount: 8,
        incorrectCount: 2,
        unansweredCount: 0,
        evaluationRevision: 1,
        provenanceStatus: 'COMPLETE',
        detailHref: '/practice/session/prac-e2e-1',
      },
      {
        id: 'att-e2e-1',
        activityKind: 'GENERATED_MOCK',
        title: 'AISSEE Class 6 Mock Test 4',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        paperId: 'paper-mock-4',
        subjectId: null,
        subjectSlug: null,
        subjectName: null,
        submissionReason: 'USER_SUBMITTED',
        startedAt: '2026-12-13T10:00:00.000Z',
        submittedAt: '2026-12-13T12:25:00.000Z',
        evaluatedAt: '2026-12-13T12:26:00.000Z',
        timeTakenSeconds: 8700,
        totalScore: 222,
        maxScore: 300,
        percentage: 74,
        accuracy: 78,
        correctCount: 74,
        incorrectCount: 21,
        unansweredCount: 5,
        evaluationRevision: 1,
        provenanceStatus: 'COMPLETE',
        detailHref: '/results/att-e2e-1',
      },
      {
        id: 'att-e2e-legacy',
        activityKind: 'HISTORICAL_PAPER',
        title: 'AISSEE 2023 Official Question Paper',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        paperId: 'paper-hist-2023',
        subjectId: null,
        subjectSlug: null,
        subjectName: null,
        submissionReason: 'TIME_EXPIRED',
        startedAt: '2026-12-12T08:00:00.000Z',
        submittedAt: '2026-12-12T10:30:00.000Z',
        evaluatedAt: '2026-12-12T10:30:01.000Z',
        timeTakenSeconds: 9000,
        totalScore: 168,
        maxScore: 300,
        percentage: 56,
        accuracy: 61,
        correctCount: 56,
        incorrectCount: 36,
        unansweredCount: 8,
        evaluationRevision: 1,
        provenanceStatus: 'LEGACY_AGGREGATE_ONLY',
        detailHref: '/results/att-e2e-legacy',
      },
    ],
    nextCursor: null,
    hasMore: false,
  },
  subjectTrends: [],
};

const POPULATED_LEARNING_PLAN = {
  serverTime: '2026-12-14T08:00:00.000Z',
  profile: { id: 'stu-1', displayName: 'Aarav Sharma', targetClass: 6 },
  exam: { id: 'exam-aissee', slug: 'aissee', name: 'AISSEE', targetClass: 6 },
  populationScope: {
    includesAllActiveCurriculumSubjects: true,
    excludedLegacyUnattributedSubjects: false,
    excludedLegacySubjectsCount: 0,
    freshnessBasis: 'Published pool minus evaluated history.',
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
    insufficientDataCount: 1,
    onTrackCount: 2,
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
      reason: 'Accuracy (48%) is below target (60%). Focus here next.',
      hasBaseline: true,
      evidence: {
        completedAttempts: 3,
        answeredQuestions: 30,
        accuracyPercentage: 48,
        scorePercentage: 45,
      },
      availability: {
        eligiblePublishedQuestionsCount: 120,
        freshQuestionsCount: 85,
      },
      recommendedPaperActions: [],
    },
  ],
};

test.describe('Phase 3.3.4.2 Dashboard Performance & Learning Panel E2E', () => {
  test('renders unified KPIs, top learning priority linking to /learning-plan, 3 recent activities, and passes desktop + mobile axe AA @smoke', async ({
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

    await page.route('**/api/student/analytics/unified**', async (route) => {
      const reqUrl = new URL(route.request().url());
      requestedUrls.push(reqUrl.pathname + reqUrl.search);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(POPULATED_UNIFIED),
      });
    });

    await page.route('**/api/student/learning-plan/priorities**', async (route) => {
      const reqUrl = new URL(route.request().url());
      requestedUrls.push(reqUrl.pathname + reqUrl.search);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(POPULATED_LEARNING_PLAN),
      });
    });

    await page.route('**/api/student/analytics/subjects**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          serverTime: '2026-12-14T08:00:00.000Z',
          profile: { id: 'stu-1', displayName: 'Aarav Sharma', targetClass: 6 },
          filters: { examSlug: null, targetClass: 6, fromDate: null, toDate: null, trendLimit: 20 },
          populationScope: {
            allFilteredAttemptsSummarized: 0,
            recentAttemptsShownInTrend: 0,
            trendLimit: 20,
            isTrendTruncated: false,
          },
          thresholds: {
            minCompletedAttempts: 2,
            minAnsweredQuestions: 5,
            accuracyThreshold: 60,
            scorePercentageThreshold: 50,
          },
          totalCompletedAttempts: 0,
          weakSubjects: [],
          subjects: [],
          trend: [],
        }),
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/dashboard');

    const tryAgainButton = page.getByRole('button', { name: /Try Again/i });
    await tryAgainButton.waitFor({ state: 'visible', timeout: 5000 }).catch(() => null);
    if (await tryAgainButton.isVisible()) {
      await tryAgainButton.click();
    }

    await expect(
      page.getByRole('heading', { name: 'Performance & Learning Overview' })
    ).toBeVisible();
    await expect(page.getByText('71.5%')).toBeVisible();
    await expect(page.getByText('76.4%')).toBeVisible();
    await expect(page.getByText('84 answered questions')).toBeVisible();

    // Top priority card
    await expect(page.getByRole('heading', { name: 'Top Learning Priority' })).toBeVisible();
    await expect(page.getByText('Needs attention')).toBeVisible();
    await expect(page.getByText('• 85 fresh questions')).toBeVisible();
    const goToPlanLink = page.getByRole('link', { name: 'Go to Learning Plan' });
    await expect(goToPlanLink).toHaveAttribute('href', '/learning-plan');

    // Recent completed activities
    await expect(page.getByText('Mathematics Focused Practice')).toBeVisible();
    await expect(page.getByText('Subject Practice', { exact: true })).toBeVisible();
    await expect(page.getByText('AISSEE Class 6 Mock Test 4')).toBeVisible();
    await expect(page.getByText('Mock Test', { exact: true })).toBeVisible();
    await expect(page.getByText('AISSEE 2023 Official Question Paper')).toBeVisible();
    await expect(page.getByText('Official Paper', { exact: true })).toBeVisible();
    await expect(page.getByText('Legacy Aggregate')).toBeVisible();

    const reviewLinks = page.getByRole('link', { name: 'Review' });
    await expect(reviewLinks).toHaveCount(3);
    await expect(reviewLinks.nth(0)).toHaveAttribute('href', '/practice/session/prac-e2e-1');
    await expect(reviewLinks.nth(1)).toHaveAttribute('href', '/results/att-e2e-1');

    expect(requestedUrls).toContain('/api/student/analytics/unified?limit=5');
    expect(requestedUrls).toContain('/api/student/learning-plan/priorities?examSlug=aissee');

    // Desktop accessibility audit
    const desktopAxe = await new AxeBuilder({ page }).analyze();
    expect(desktopAxe.violations).toEqual([]);

    // Mobile responsive overflow + Axe audit
    await page.setViewportSize({ width: 390, height: 844 });
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(hasOverflow).toBe(false);
    const mobileAxe = await new AxeBuilder({ page }).analyze();
    expect(mobileAxe.violations).toEqual([]);
  });

  test('isolates unified analytics outage without breaking learning priority CTA or available exams', async ({
    page,
  }) => {
    let failUnified = true;

    await page.route('**/api/student/dashboard', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(DASHBOARD_PAYLOAD),
      });
    });

    await page.route('**/api/student/analytics/unified**', async (route) => {
      if (failUnified) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Unified service temporarily paused.' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(POPULATED_UNIFIED),
      });
    });

    await page.route('**/api/student/learning-plan/priorities**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(POPULATED_LEARNING_PLAN),
      });
    });

    await page.route('**/api/student/analytics/subjects**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          serverTime: '2026-12-14T08:00:00.000Z',
          profile: { id: 'stu-1', displayName: 'Aarav Sharma', targetClass: 6 },
          filters: { examSlug: null, targetClass: 6, fromDate: null, toDate: null, trendLimit: 20 },
          populationScope: {
            allFilteredAttemptsSummarized: 0,
            recentAttemptsShownInTrend: 0,
            trendLimit: 20,
            isTrendTruncated: false,
          },
          thresholds: {
            minCompletedAttempts: 2,
            minAnsweredQuestions: 5,
            accuracyThreshold: 60,
            scorePercentageThreshold: 50,
          },
          totalCompletedAttempts: 0,
          weakSubjects: [],
          subjects: [],
          trend: [],
        }),
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/dashboard');

    const tryAgainButton = page.getByRole('button', { name: /Try Again/i });
    await tryAgainButton.waitFor({ state: 'visible', timeout: 5000 }).catch(() => null);
    if (await tryAgainButton.isVisible()) {
      await tryAgainButton.click();
    }

    // Unified failure shows inline alert with retry, while Top Priority & Available Examinations remain visible
    await expect(page.getByText('Unified service temporarily paused.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Go to Learning Plan' })).toBeVisible();
    await expect(page.getByText('AISSEE Class 6 Full Mock 1')).toBeVisible();

    // Retry recovers unified KPIs and recent activities cleanly
    failUnified = false;
    await page.getByRole('button', { name: /Retry Overview/i }).click();
    await expect(page.getByText('71.5%')).toBeVisible();
    await expect(page.getByText('Mathematics Focused Practice')).toBeVisible();

    const recoveryAxe = await new AxeBuilder({ page }).analyze();
    expect(recoveryAxe.violations).toEqual([]);
  });
});
