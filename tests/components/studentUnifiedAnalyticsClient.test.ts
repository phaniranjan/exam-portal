import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { UnifiedStudentAnalyticsResponseDto } from '@/src/application/dto/unifiedStudentAnalytics';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
  }),
}));

function createPopulatedUnifiedPayload(): UnifiedStudentAnalyticsResponseDto {
  return {
    serverTime: '2026-12-14T09:00:00.000Z',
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
        averageScorePercentage: 68.0,
        accuracy: 73.0,
        answeredQuestions: 165,
        correctCount: 120,
        incorrectCount: 45,
        unansweredCount: 15,
        bestPercentage: 76.0,
        latestPercentage: 74.0,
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
        bestPercentage: 88.0,
        latestPercentage: 84.0,
        latestEvaluatedAt: '2026-12-14T08:30:00.000Z',
      },
    },
    history: {
      items: [
        {
          id: 'prac-1',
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
          totalScore: 25.2,
          maxScore: 30,
          percentage: 84,
          accuracy: 85,
          correctCount: 8,
          incorrectCount: 2,
          unansweredCount: 0,
          evaluationRevision: 1,
          provenanceStatus: 'COMPLETE',
          detailHref: '/practice/session/prac-1',
        },
        {
          id: 'att-mock-1',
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
          detailHref: '/results/att-mock-1',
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
        {
          id: 'att-evil-link',
          activityKind: 'GENERATED_MOCK',
          title: 'Mock With Unsafe Redirect',
          examSlug: 'aissee',
          examName: 'AISSEE',
          targetClass: 6,
          paperId: 'paper-evil',
          subjectId: null,
          subjectSlug: null,
          subjectName: null,
          submissionReason: 'USER_SUBMITTED',
          startedAt: '2026-12-11T08:00:00.000Z',
          submittedAt: '2026-12-11T09:00:00.000Z',
          evaluatedAt: '2026-12-11T09:01:00.000Z',
          timeTakenSeconds: 3600,
          totalScore: 150,
          maxScore: 300,
          percentage: 50,
          accuracy: 55,
          correctCount: 50,
          incorrectCount: 40,
          unansweredCount: 10,
          evaluationRevision: 1,
          provenanceStatus: 'COMPLETE',
          detailHref: 'https://evil.example.com/phish',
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
        previousWindowAverage: 66.0,
        deltaPercentagePoints: 13.5,
        points: [
          {
            id: 'att-old',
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
            id: 'prac-new',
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
        subjectId: 'subj-eng',
        subjectSlug: 'english',
        subjectName: 'English',
        displayOrder: 2,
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
}

describe('Phase 3.3.4.3 StudentUnifiedAnalyticsClient UI rendering (TDD)', () => {
  it('renders unified KPIs, source filters, trend classifications with Mock vs Practice indicators, cursor pagination CTA, and safe links without secret leaks', async () => {
    const { default: StudentUnifiedAnalyticsClient } = await import(
      '@/components/analytics/StudentUnifiedAnalyticsClient'
    );

    const html = renderToStaticMarkup(
      React.createElement(StudentUnifiedAnalyticsClient, {
        initialAnalytics: createPopulatedUnifiedPayload(),
      })
    );

    // Header, profile & navigation
    expect(html).toContain('Unified Performance Analytics');
    expect(html).toContain('Aarav Sharma');
    expect(html).toContain('/dashboard');
    expect(html).toContain('/learning-plan');

    // Unified KPI summary
    expect(html).toContain('71.4%');
    expect(html).toContain('77.2%');
    expect(html).toContain('245 answered');
    expect(html).toContain('68%');
    expect(html).toContain('74.8%');

    // Filter controls
    expect(html).toContain('All Activities');
    expect(html).toContain('Mocks &amp; Papers');
    expect(html).toContain('Subject Practice');
    expect(html).toContain('Mathematics');
    expect(html).toContain('English');

    // Trend classifications and config transparency
    expect(html).toContain('Improving');
    expect(html).toContain('+13.5 pts');
    expect(html).toContain('Insufficient Data');
    expect(html).toContain('6 completed evaluations');
    expect(html).toContain('Mock / Paper');

    // Timeline items, provenance, auto-submit badge, safe vs stripped detailHref
    expect(html).toContain('Mathematics Practice Session');
    expect(html).toContain('/practice/session/prac-1');
    expect(html).toContain('AISSEE Class 6 Full Mock 3');
    expect(html).toContain('/results/att-mock-1');
    expect(html).toContain('AISSEE 2022 Official Paper');
    expect(html).toContain('Official Paper');
    expect(html).toContain('Legacy Aggregate');
    expect(html).toContain('Auto-submitted at expiry');
    expect(html).toContain('/results/att-hist-legacy');
    expect(html).toContain('Mock With Unsafe Redirect');
    expect(html).not.toContain('https://evil.example.com/phish');

    // Cursor pagination control
    expect(html).toContain('Load Older Activities');

    // Zero secret leakage
    expect(html).not.toContain('correct_option');
    expect(html).not.toContain('correctOption');
    expect(html).not.toContain('activeSessionToken');
  });

  it('renders empty state and session_expired / forbidden / unavailable states safely', async () => {
    const { default: StudentUnifiedAnalyticsClient } = await import(
      '@/components/analytics/StudentUnifiedAnalyticsClient'
    );

    const base = createPopulatedUnifiedPayload();
    const emptyHtml = renderToStaticMarkup(
      React.createElement(StudentUnifiedAnalyticsClient, {
        initialAnalytics: {
          ...base,
          summary: {
            mockAttemptsCount: 0,
            practiceSessionsCount: 0,
            combinedCompletedCount: 0,
            averageScorePercentage: 0,
            averageAccuracy: 0,
            totalAnsweredQuestions: 0,
            mock: {
              completedCount: 0,
              averageScorePercentage: 0,
              accuracy: 0,
              answeredQuestions: 0,
              correctCount: 0,
              incorrectCount: 0,
              unansweredCount: 0,
              bestPercentage: null,
              latestPercentage: null,
              latestEvaluatedAt: null,
            },
            practice: {
              completedCount: 0,
              averageScorePercentage: 0,
              accuracy: 0,
              answeredQuestions: 0,
              correctCount: 0,
              incorrectCount: 0,
              unansweredCount: 0,
              bestPercentage: null,
              latestPercentage: null,
              latestEvaluatedAt: null,
            },
          },
          history: { items: [], nextCursor: null, hasMore: false },
          subjectTrends: [],
        },
      })
    );

    expect(emptyHtml).toContain('No completed activities match these filters');
    expect(emptyHtml).not.toContain('Load Older Activities');

    const expiredHtml = renderToStaticMarkup(
      React.createElement(StudentUnifiedAnalyticsClient, {
        initialAnalytics: null,
        initialError: {
          kind: 'session_expired',
          message: 'Your study session has ended.',
        },
      })
    );
    expect(expiredHtml).toContain('Please Sign In Again');
    expect(expiredHtml).toContain('/login');

    const unavailableHtml = renderToStaticMarkup(
      React.createElement(StudentUnifiedAnalyticsClient, {
        initialAnalytics: null,
        initialError: {
          kind: 'unavailable',
          message: 'Unified analytics temporarily unavailable.',
        },
      })
    );
    expect(unavailableHtml).toContain('Analytics Unavailable');
    expect(unavailableHtml).toContain('Try Again');
  });

  it('invalidates cursor immediately on filter changes, blocks pagination during filter loads, ignores delayed out-of-order responses, and clears stale analytics on filter failure (TDD)', async () => {
    const {
      beginUnifiedFilterTransition,
      canStartUnifiedPagination,
      resolveUnifiedSuccessTransition,
      resolveUnifiedFailureTransition,
    } = await import('@/lib/unifiedAnalyticsClientState');

    const page1All = createPopulatedUnifiedPayload();
    const practicePage1: UnifiedStudentAnalyticsResponseDto = {
      ...page1All,
      filters: { ...page1All.filters, activityKind: 'PRACTICE_ONLY' },
      summary: {
        ...page1All.summary,
        averageScorePercentage: 84,
      },
      history: {
        items: [page1All.history.items[0]!],
        nextCursor: 'cursor-practice-2',
        hasMore: true,
      },
    };
    const mockPage1: UnifiedStudentAnalyticsResponseDto = {
      ...page1All,
      filters: { ...page1All.filters, activityKind: 'MOCK_ONLY' },
      summary: {
        ...page1All.summary,
        averageScorePercentage: 68,
      },
      history: {
        items: [page1All.history.items[1]!],
        nextCursor: 'cursor-mock-2',
        hasMore: true,
      },
    };

    // 1. Filter change immediately invalidates existing cursor and blocks pagination while in flight
    const afterFilterStart = beginUnifiedFilterTransition(page1All);
    expect(afterFilterStart?.history.nextCursor).toBeNull();
    expect(afterFilterStart?.history.hasMore).toBe(false);
    expect(
      canStartUnifiedPagination({
        nextCursor: page1All.history.nextCursor,
        isLoading: true,
        isLoadingMore: false,
        hasActiveInFlightRequest: true,
      })
    ).toBe(false);
    expect(
      canStartUnifiedPagination({
        nextCursor: 'cursor-practice-2',
        isLoading: false,
        isLoadingMore: false,
        hasActiveInFlightRequest: true,
      })
    ).toBe(false);
    expect(
      canStartUnifiedPagination({
        nextCursor: 'cursor-practice-2',
        isLoading: false,
        isLoadingMore: false,
        hasActiveInFlightRequest: false,
      })
    ).toBe(true);

    // 2. Rapid filter switch (req 1 = MOCK_ONLY delayed, req 2 = PRACTICE_ONLY completes first):
    // req 2 wins, late req 1 is ignored, and cursor belongs strictly to PRACTICE_ONLY.
    const afterReq2 = resolveUnifiedSuccessTransition({
      currentAnalytics: afterFilterStart,
      incomingPayload: practicePage1,
      isPagination: false,
      requestSeq: 2,
      latestSeq: 2,
    });
    expect(afterReq2.applied).toBe(true);
    expect(afterReq2.analytics?.filters.activityKind).toBe('PRACTICE_ONLY');
    expect(afterReq2.analytics?.history.nextCursor).toBe('cursor-practice-2');

    const afterLateReq1 = resolveUnifiedSuccessTransition({
      currentAnalytics: afterReq2.analytics,
      incomingPayload: mockPage1,
      isPagination: false,
      requestSeq: 1,
      latestSeq: 2,
    });
    expect(afterLateReq1.applied).toBe(false);
    expect(afterLateReq1.analytics?.filters.activityKind).toBe('PRACTICE_ONLY');
    expect(afterLateReq1.analytics?.history.nextCursor).toBe('cursor-practice-2');

    // 3. Failed filter request clears stale analytics so old KPIs/timeline are not shown as filtered results
    const afterFilterFailure = resolveUnifiedFailureTransition({
      currentAnalytics: afterReq2.analytics,
      isPagination: false,
      requestSeq: 3,
      latestSeq: 3,
    });
    expect(afterFilterFailure.applied).toBe(true);
    expect(afterFilterFailure.analytics).toBeNull();

    // 4. Failed pagination preserves already-loaded valid page results for the active filters
    const afterPaginationFailure = resolveUnifiedFailureTransition({
      currentAnalytics: afterReq2.analytics,
      isPagination: true,
      requestSeq: 4,
      latestSeq: 4,
    });
    expect(afterPaginationFailure.applied).toBe(true);
    expect(afterPaginationFailure.analytics).toEqual(afterReq2.analytics);
  });
});
