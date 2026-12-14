import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const PAGE_1_PAYLOAD = {
  serverTime: '2026-12-14T09:30:00.000Z',
  profile: {
    id: 'stu-1',
    displayName: 'Aarav Sharma',
    targetClass: 6,
  },
  filters: {
    examSlug: null,
    targetClass: 6,
    subjectId: null,
    activityKind: 'ALL',
    fromDate: null,
    toDate: null,
    limit: 20,
    cursor: null,
  },
  trendConfig: {
    minEvaluations: 6,
    windowSize: 3,
    movementThresholdPoints: 5,
  },
  populationScope: {
    mockKpisIncludeMultiSubjectFullPapers: true,
    practiceKpisFilteredBySubject: false,
    excludedLegacyUnattributedFromSubjectTrends: true,
    ordering: 'evaluated_at DESC, activity_kind ASC, id ASC',
  },
  summary: {
    mockAttemptsCount: 3,
    practiceSessionsCount: 4,
    combinedCompletedCount: 7,
    averageScorePercentage: 71.4,
    averageAccuracy: 77.2,
    totalAnsweredQuestions: 245,
    mock: {
      completedCount: 3,
      averageScorePercentage: 68,
      accuracy: 73,
      answeredQuestions: 165,
      correctCount: 120,
      incorrectCount: 45,
      unansweredCount: 15,
      bestPercentage: 76,
      latestPercentage: 74,
      latestEvaluatedAt: '2026-12-14T08:00:00.000Z',
    },
    practice: {
      completedCount: 4,
      averageScorePercentage: 74.8,
      accuracy: 81.4,
      answeredQuestions: 80,
      correctCount: 65,
      incorrectCount: 15,
      unansweredCount: 0,
      bestPercentage: 88,
      latestPercentage: 84,
      latestEvaluatedAt: '2026-12-14T08:30:00.000Z',
    },
  },
  history: {
    items: [
      {
        id: 'prac-page1-1',
        activityKind: 'SUBJECT_PRACTICE',
        title: 'Mathematics Practice Session',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        paperId: null,
        subjectId: 'subj-math',
        subjectSlug: 'mathematics',
        subjectName: 'Mathematics',
        submissionReason: 'USER_SUBMITTED',
        startedAt: '2026-12-14T08:10:00.000Z',
        submittedAt: '2026-12-14T08:29:00.000Z',
        evaluatedAt: '2026-12-14T08:30:00.000Z',
        timeTakenSeconds: 1140,
        totalScore: 25,
        maxScore: 30,
        percentage: 84,
        accuracy: 85,
        correctCount: 8,
        incorrectCount: 2,
        unansweredCount: 0,
        evaluationRevision: 1,
        provenanceStatus: 'COMPLETE',
        detailHref: '/practice/session/prac-page1-1',
      },
      {
        id: 'att-page1-1',
        activityKind: 'GENERATED_MOCK',
        title: 'AISSEE Class 6 Full Mock 3',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        paperId: 'paper-mock-3',
        subjectId: null,
        subjectSlug: null,
        subjectName: null,
        submissionReason: 'USER_SUBMITTED',
        startedAt: '2026-12-14T05:30:00.000Z',
        submittedAt: '2026-12-14T07:59:00.000Z',
        evaluatedAt: '2026-12-14T08:00:00.000Z',
        timeTakenSeconds: 8940,
        totalScore: 222,
        maxScore: 300,
        percentage: 74,
        accuracy: 78,
        correctCount: 74,
        incorrectCount: 21,
        unansweredCount: 5,
        evaluationRevision: 1,
        provenanceStatus: 'COMPLETE',
        detailHref: '/results/att-page1-1',
      },
      {
        id: 'att-hist-legacy',
        activityKind: 'HISTORICAL_PAPER',
        title: 'AISSEE 2022 Official Paper',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        paperId: 'paper-2022',
        subjectId: null,
        subjectSlug: null,
        subjectName: null,
        submissionReason: 'TIME_EXPIRED',
        startedAt: '2026-12-12T08:00:00.000Z',
        submittedAt: '2026-12-12T10:30:00.000Z',
        evaluatedAt: '2026-12-12T10:30:02.000Z',
        timeTakenSeconds: 9000,
        totalScore: 174,
        maxScore: 300,
        percentage: 58,
        accuracy: 63,
        correctCount: 58,
        incorrectCount: 34,
        unansweredCount: 8,
        evaluationRevision: 1,
        provenanceStatus: 'LEGACY_AGGREGATE_ONLY',
        detailHref: '/results/att-hist-legacy',
      },
    ],
    nextCursor: 'cursor-page-2',
    hasMore: true,
  },
  subjectTrends: [
    {
      subjectId: 'subj-math',
      subjectSlug: 'mathematics',
      subjectName: 'Mathematics',
      displayOrder: 1,
      trend: 'IMPROVING',
      completedEvaluationsCount: 6,
      mockEvaluationsCount: 3,
      practiceEvaluationsCount: 3,
      latestWindowAverage: 79.5,
      previousWindowAverage: 66,
      deltaPercentagePoints: 13.5,
      points: [
        {
          id: 'att-old-1',
          activityKind: 'GENERATED_MOCK',
          sourceCategory: 'MOCK',
          title: 'AISSEE Mock 1',
          evaluatedAt: '2026-12-01T10:00:00.000Z',
          scorePercentage: 64,
          accuracyPercentage: 68,
          questionCount: 50,
          correctCount: 32,
          incorrectCount: 15,
          unansweredCount: 3,
        },
        {
          id: 'prac-page1-1',
          activityKind: 'SUBJECT_PRACTICE',
          sourceCategory: 'PRACTICE',
          title: 'Mathematics Practice Session',
          evaluatedAt: '2026-12-14T08:30:00.000Z',
          scorePercentage: 84,
          accuracyPercentage: 85,
          questionCount: 10,
          correctCount: 8,
          incorrectCount: 2,
          unansweredCount: 0,
        },
      ],
    },
    {
      subjectId: 'subj-gk',
      subjectSlug: 'general-knowledge',
      subjectName: 'General Knowledge',
      displayOrder: 2,
      trend: 'DECLINING',
      completedEvaluationsCount: 6,
      mockEvaluationsCount: 4,
      practiceEvaluationsCount: 2,
      latestWindowAverage: 52,
      previousWindowAverage: 60,
      deltaPercentagePoints: -8,
      points: [],
    },
    {
      subjectId: 'subj-eng',
      subjectSlug: 'english',
      subjectName: 'English',
      displayOrder: 3,
      trend: 'INSUFFICIENT_DATA',
      completedEvaluationsCount: 2,
      mockEvaluationsCount: 2,
      practiceEvaluationsCount: 0,
      latestWindowAverage: null,
      previousWindowAverage: null,
      deltaPercentagePoints: null,
      points: [],
    },
  ],
};

const PAGE_2_PAYLOAD = {
  ...PAGE_1_PAYLOAD,
  history: {
    items: [
      {
        id: 'att-page2-older',
        activityKind: 'GENERATED_MOCK',
        title: 'AISSEE Older Baseline Mock 1',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        paperId: 'paper-mock-1',
        subjectId: null,
        subjectSlug: null,
        subjectName: null,
        submissionReason: 'USER_SUBMITTED',
        startedAt: '2026-12-01T08:00:00.000Z',
        submittedAt: '2026-12-01T10:30:00.000Z',
        evaluatedAt: '2026-12-01T10:30:05.000Z',
        timeTakenSeconds: 9000,
        totalScore: 192,
        maxScore: 300,
        percentage: 64,
        accuracy: 68,
        correctCount: 64,
        incorrectCount: 30,
        unansweredCount: 6,
        evaluationRevision: 1,
        provenanceStatus: 'COMPLETE',
        detailHref: '/results/att-page2-older',
      },
    ],
    nextCursor: null,
    hasMore: false,
  },
};

test.describe('Phase 3.3.4.3 Unified Analytics UI E2E & Accessibility', () => {
  test('renders unified KPIs, source filters, trend classifications, cursor pagination, safe detail links, and passes desktop + mobile axe AA @smoke', async ({
    page,
  }) => {
    const requestedUrls: string[] = [];

    await page.route('**/api/student/analytics/unified**', async (route) => {
      const reqUrl = new URL(route.request().url());
      requestedUrls.push(reqUrl.pathname + reqUrl.search);

      const activityKind = reqUrl.searchParams.get('activityKind') ?? 'ALL';
      const cursor = reqUrl.searchParams.get('cursor');

      if (cursor === 'cursor-page-2') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify(PAGE_2_PAYLOAD),
        });
        return;
      }

      if (activityKind === 'PRACTICE_ONLY') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            ...PAGE_1_PAYLOAD,
            filters: { ...PAGE_1_PAYLOAD.filters, activityKind: 'PRACTICE_ONLY' },
            history: {
              items: PAGE_1_PAYLOAD.history.items.filter(
                (i) => i.activityKind === 'SUBJECT_PRACTICE'
              ),
              nextCursor: null,
              hasMore: false,
            },
          }),
        });
        return;
      }

      if (activityKind === 'MOCK_ONLY') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            ...PAGE_1_PAYLOAD,
            filters: { ...PAGE_1_PAYLOAD.filters, activityKind: 'MOCK_ONLY' },
            history: {
              items: PAGE_1_PAYLOAD.history.items.filter(
                (i) => i.activityKind !== 'SUBJECT_PRACTICE'
              ),
              nextCursor: null,
              hasMore: false,
            },
          }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(PAGE_1_PAYLOAD),
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/analytics');

    const tryAgainButton = page.getByRole('button', { name: /Try Again/i });
    await tryAgainButton.waitFor({ state: 'visible', timeout: 5000 }).catch(() => null);
    if (await tryAgainButton.isVisible()) {
      await tryAgainButton.click();
    }

    // Unified header & KPI metrics
    await expect(
      page.getByRole('heading', { name: 'Unified Performance Analytics' })
    ).toBeVisible();
    await expect(page.getByText('71.4%', { exact: true })).toBeVisible();
    await expect(page.getByText('77.2%', { exact: true })).toBeVisible();
    await expect(page.getByText('68%', { exact: true })).toBeVisible();
    await expect(page.getByText('74.8%', { exact: true })).toBeVisible();

    // Subject trends & Mock vs Practice indicators
    await expect(page.getByText('Improving', { exact: true })).toBeVisible();
    await expect(page.getByText('+13.5 pts', { exact: true })).toBeVisible();
    await expect(page.getByText('Declining', { exact: true })).toBeVisible();
    await expect(page.getByText('-8 pts', { exact: true })).toBeVisible();
    await expect(page.getByText('Insufficient Data', { exact: true })).toBeVisible();
    await expect(page.getByText('Mock / Paper', { exact: true })).toBeVisible();
    await expect(page.getByText('Practice', { exact: true })).toBeVisible();

    // Unified timeline & safe detail links
    await expect(page.getByRole('heading', { name: 'AISSEE Class 6 Full Mock 3' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'AISSEE 2022 Official Paper' })).toBeVisible();
    await expect(page.getByText('Legacy Aggregate', { exact: true })).toBeVisible();
    await expect(page.getByText('Auto-submitted at expiry', { exact: true })).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Review Practice' })
    ).toHaveAttribute('href', '/practice/session/prac-page1-1');
    await expect(
      page.getByRole('link', { name: 'Review Result' }).first()
    ).toHaveAttribute('href', '/results/att-page1-1');

    // Cursor pagination appends older activity without losing page 1 rows
    await Promise.all([
      page.waitForResponse((res) => res.url().includes('cursor=cursor-page-2')),
      page.getByRole('button', { name: 'Load Older Activities' }).click(),
    ]);
    await expect(page.getByRole('heading', { name: 'AISSEE Older Baseline Mock 1' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'AISSEE Class 6 Full Mock 3' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Load Older Activities' })).toHaveCount(0);

    // Desktop Axe WCAG 2 AA check
    const desktopAxe = await new AxeBuilder({ page }).analyze();
    expect(desktopAxe.violations).toEqual([]);

    // Mobile responsive layout & Axe check
    await page.setViewportSize({ width: 390, height: 844 });
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(hasOverflow).toBe(false);
    const mobileAxe = await new AxeBuilder({ page }).analyze();
    expect(mobileAxe.violations).toEqual([]);

    // Source filtering switches timeline items cleanly
    await Promise.all([
      page.waitForResponse((res) => res.url().includes('activityKind=PRACTICE_ONLY')),
      page.getByRole('button', { name: 'Subject Practice', exact: true }).click(),
    ]);
    await expect(
      page.getByRole('heading', { name: 'Mathematics Practice Session' })
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'AISSEE Class 6 Full Mock 3' })).toHaveCount(0);

    await Promise.all([
      page.waitForResponse((res) => res.url().includes('activityKind=MOCK_ONLY')),
      page.getByRole('button', { name: 'Mocks & Papers', exact: true }).click(),
    ]);
    await expect(page.getByRole('heading', { name: 'AISSEE Class 6 Full Mock 3' })).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Mathematics Practice Session' })
    ).toHaveCount(0);

    expect(requestedUrls.some((u) => u.includes('cursor=cursor-page-2'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('activityKind=PRACTICE_ONLY'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('activityKind=MOCK_ONLY'))).toBe(true);
  });

  test('transitions cleanly on session expiry during filtering and passes error-state axe audit', async ({
    page,
  }) => {
    let return401 = false;

    await page.route('**/api/student/analytics/unified**', async (route) => {
      if (return401) {
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Session expired' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(PAGE_1_PAYLOAD),
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/analytics');

    const tryAgainButton = page.getByRole('button', { name: /Try Again/i });
    await tryAgainButton.waitFor({ state: 'visible', timeout: 5000 }).catch(() => null);
    if (await tryAgainButton.isVisible()) {
      await tryAgainButton.click();
    }

    await expect(
      page.getByRole('heading', { name: 'Unified Performance Analytics' })
    ).toBeVisible();

    return401 = true;
    await page.getByLabel('Exam').selectOption('aissee');

    await expect(page.getByRole('heading', { name: 'Please Sign In Again' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign In Again' })).toHaveAttribute('href', '/login');
    await expect(page.getByRole('heading', { name: 'AISSEE Class 6 Full Mock 3' })).toHaveCount(0);

    const expiredAxe = await new AxeBuilder({ page }).analyze();
    expect(expiredAxe.violations).toEqual([]);
  });

  test('ignores delayed out-of-order filter responses, invalidates stale cursors, and paginates with the latest filter cursor', async ({
    page,
  }) => {
    const requestedUrls: string[] = [];
    const delayedMockGate: { resolve: (() => void) | null } = { resolve: null };
    const delayedMockPromise = new Promise<void>((resolve) => {
      delayedMockGate.resolve = resolve;
    });

    await page.route('**/api/student/analytics/unified**', async (route) => {
      const reqUrl = new URL(route.request().url());
      requestedUrls.push(reqUrl.pathname + reqUrl.search);

      const activityKind = reqUrl.searchParams.get('activityKind') ?? 'ALL';
      const cursor = reqUrl.searchParams.get('cursor');

      if (activityKind === 'MOCK_ONLY' && !cursor) {
        await delayedMockPromise;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            ...PAGE_1_PAYLOAD,
            filters: { ...PAGE_1_PAYLOAD.filters, activityKind: 'MOCK_ONLY' },
            summary: { ...PAGE_1_PAYLOAD.summary, averageScorePercentage: 68 },
            history: {
              items: PAGE_1_PAYLOAD.history.items.filter(
                (i) => i.activityKind !== 'SUBJECT_PRACTICE'
              ),
              nextCursor: 'cursor-mock-2',
              hasMore: true,
            },
          }),
        });
        return;
      }

      if (activityKind === 'PRACTICE_ONLY' && cursor === 'cursor-practice-2') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            ...PAGE_1_PAYLOAD,
            filters: { ...PAGE_1_PAYLOAD.filters, activityKind: 'PRACTICE_ONLY' },
            history: {
              items: [
                {
                  ...PAGE_1_PAYLOAD.history.items[0]!,
                  id: 'prac-page2-older',
                  title: 'Older Practice Page 2 Item',
                  detailHref: '/practice/session/prac-page2-older',
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          }),
        });
        return;
      }

      if (activityKind === 'PRACTICE_ONLY') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            ...PAGE_1_PAYLOAD,
            filters: { ...PAGE_1_PAYLOAD.filters, activityKind: 'PRACTICE_ONLY' },
            summary: { ...PAGE_1_PAYLOAD.summary, averageScorePercentage: 84 },
            history: {
              items: [PAGE_1_PAYLOAD.history.items[0]!],
              nextCursor: 'cursor-practice-2',
              hasMore: true,
            },
          }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(PAGE_1_PAYLOAD),
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/analytics');

    const tryAgainButton = page.getByRole('button', { name: /Try Again/i });
    await tryAgainButton.waitFor({ state: 'visible', timeout: 5000 }).catch(() => null);
    if (await tryAgainButton.isVisible()) {
      await tryAgainButton.click();
    }

    await expect(page.getByRole('button', { name: 'Load Older Activities' })).toBeVisible();

    // Start slow Mocks & Papers request, then immediately switch to Subject Practice
    await page.getByRole('button', { name: 'Mocks & Papers', exact: true }).click();
    // Existing ALL cursor must be invalidated immediately while filter request is in flight
    await expect(page.getByRole('button', { name: 'Load Older Activities' })).toHaveCount(0);

    await Promise.all([
      page.waitForResponse((res) => res.url().includes('activityKind=PRACTICE_ONLY')),
      page.getByRole('button', { name: 'Subject Practice', exact: true }).click(),
    ]);

    // Release delayed Mocks & Papers response AFTER Subject Practice already completed
    delayedMockGate.resolve?.();

    await expect(
      page.getByRole('heading', { name: 'Mathematics Practice Session' })
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'AISSEE Class 6 Full Mock 3' })).toHaveCount(0);
    await expect(page.getByText('84%', { exact: true }).first()).toBeVisible();

    // Pagination must use PRACTICE_ONLY cursor, never MOCK_ONLY or stale ALL cursor
    await Promise.all([
      page.waitForResponse((res) => res.url().includes('cursor=cursor-practice-2')),
      page.getByRole('button', { name: 'Load Older Activities' }).click(),
    ]);
    await expect(page.getByRole('heading', { name: 'Older Practice Page 2 Item' })).toBeVisible();
    expect(requestedUrls.some((u) => u.includes('activityKind=PRACTICE_ONLY&limit=20&cursor=cursor-practice-2'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('cursor=cursor-mock-2'))).toBe(false);
  });

  test('clears stale analytics on failed filter change while preserving Page 1 on failed pagination', async ({
    page,
  }) => {
    let failNextRequest = false;

    await page.route('**/api/student/analytics/unified**', async (route) => {
      if (failNextRequest) {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Upstream analytics query failed.' }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(PAGE_1_PAYLOAD),
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/analytics');

    const tryAgainButton = page.getByRole('button', { name: /Try Again/i });
    await tryAgainButton.waitFor({ state: 'visible', timeout: 5000 }).catch(() => null);
    if (await tryAgainButton.isVisible()) {
      await tryAgainButton.click();
    }

    await expect(page.getByText('71.4%', { exact: true })).toBeVisible();

    // 1. Pagination failure retains valid current-page data with inline retry banner
    failNextRequest = true;
    await page.getByRole('button', { name: 'Load Older Activities' }).click();
    await expect(page.getByText('Upstream analytics query failed.')).toBeVisible();
    await expect(page.getByText('71.4%', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'AISSEE Class 6 Full Mock 3' })).toBeVisible();

    // 2. Filter failure clears stale ALL KPIs/timeline completely instead of presenting stale numbers under new filters
    await page.getByRole('button', { name: 'Subject Practice', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Analytics Unavailable' })).toBeVisible();
    await expect(page.getByText('Upstream analytics query failed.')).toBeVisible();
    await expect(page.getByText('71.4%', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'AISSEE Class 6 Full Mock 3' })).toHaveCount(0);

    const errorAxe = await new AxeBuilder({ page }).analyze();
    expect(errorAxe.violations).toEqual([]);

    // 3. Reset Filters recovers cleanly back to populated All Activities view
    failNextRequest = false;
    await page.getByRole('button', { name: 'Reset Filters' }).click();
    await expect(page.getByText('71.4%', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'AISSEE Class 6 Full Mock 3' })).toBeVisible();
  });
});
