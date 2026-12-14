import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { StudentLearningPlanPrioritiesDto } from '@/src/application/dto/studentLearningPlan';
import type { UnifiedStudentAnalyticsResponseDto } from '@/src/application/dto/unifiedStudentAnalytics';

function createUnifiedFixture(
  overrides: Partial<UnifiedStudentAnalyticsResponseDto> = {}
): UnifiedStudentAnalyticsResponseDto {
  return {
    serverTime: '2026-12-14T08:00:00.000Z',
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
      limit: 5,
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
      mockAttemptsCount: 2,
      practiceSessionsCount: 3,
      combinedCompletedCount: 5,
      averageScorePercentage: 68.5,
      averageAccuracy: 74.2,
      totalAnsweredQuestions: 95,
      mock: {
        completedCount: 2,
        averageScorePercentage: 64.0,
        accuracy: 70.0,
        answeredQuestions: 55,
        correctCount: 39,
        incorrectCount: 16,
        unansweredCount: 5,
        bestPercentage: 72.0,
        latestPercentage: 72.0,
        latestEvaluatedAt: '2026-12-14T07:30:00.000Z',
      },
      practice: {
        completedCount: 3,
        averageScorePercentage: 73.0,
        accuracy: 78.5,
        answeredQuestions: 40,
        correctCount: 31,
        incorrectCount: 9,
        unansweredCount: 0,
        bestPercentage: 85.0,
        latestPercentage: 80.0,
        latestEvaluatedAt: '2026-12-14T07:00:00.000Z',
      },
    },
    history: {
      items: [
        {
          id: 'att-mock-1',
          activityKind: 'GENERATED_MOCK',
          title: 'AISSEE Class 6 Full Mock 4',
          examSlug: 'aissee',
          examName: 'AISSEE',
          targetClass: 6,
          paperId: 'paper-mock-4',
          subjectId: null,
          subjectSlug: null,
          subjectName: null,
          submissionReason: 'USER_SUBMITTED',
          startedAt: '2026-12-14T05:00:00.000Z',
          submittedAt: '2026-12-14T07:25:00.000Z',
          evaluatedAt: '2026-12-14T07:30:00.000Z',
          timeTakenSeconds: 5400,
          totalScore: 216,
          maxScore: 300,
          percentage: 72,
          accuracy: 78.5,
          correctCount: 72,
          incorrectCount: 20,
          unansweredCount: 8,
          evaluationRevision: 1,
          provenanceStatus: 'COMPLETE',
          detailHref: '/results/att-mock-1',
        },
        {
          id: 'prac-1',
          activityKind: 'SUBJECT_PRACTICE',
          title: 'Mathematics Practice',
          examSlug: 'aissee',
          examName: 'AISSEE',
          targetClass: 6,
          paperId: null,
          subjectId: 'subj-math',
          subjectSlug: 'mathematics',
          subjectName: 'Mathematics',
          submissionReason: 'USER_SUBMITTED',
          startedAt: '2026-12-14T06:40:00.000Z',
          submittedAt: '2026-12-14T06:58:00.000Z',
          evaluatedAt: '2026-12-14T07:00:00.000Z',
          timeTakenSeconds: 1080,
          totalScore: 24,
          maxScore: 30,
          percentage: 80,
          accuracy: 80,
          correctCount: 8,
          incorrectCount: 2,
          unansweredCount: 0,
          evaluationRevision: 1,
          provenanceStatus: 'COMPLETE',
          detailHref: '/practice/session/prac-1',
        },
        {
          id: 'att-legacy-paper',
          activityKind: 'HISTORICAL_PAPER',
          title: 'AISSEE 2023 Official Paper',
          examSlug: 'aissee',
          examName: 'AISSEE',
          targetClass: 6,
          paperId: 'paper-hist-2023',
          subjectId: null,
          subjectSlug: null,
          subjectName: null,
          submissionReason: 'TIME_EXPIRED',
          startedAt: '2026-12-13T10:00:00.000Z',
          submittedAt: '2026-12-13T12:30:00.000Z',
          evaluatedAt: '2026-12-13T12:30:02.000Z',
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
          detailHref: '/results/att-legacy-paper',
        },
      ],
      nextCursor: null,
      hasMore: false,
    },
    subjectTrends: [],
    ...overrides,
  };
}

function createLearningPlanFixture(
  overrides: Partial<StudentLearningPlanPrioritiesDto> = {}
): StudentLearningPlanPrioritiesDto {
  return {
    serverTime: '2026-12-14T08:00:00.000Z',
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
        reason: 'Accuracy (48%) is below target (60%).',
        hasBaseline: true,
        evidence: {
          completedAttempts: 3,
          answeredQuestions: 30,
          accuracyPercentage: 48,
          scorePercentage: 45,
        },
        availability: {
          eligiblePublishedQuestionsCount: 120,
          freshQuestionsCount: 90,
        },
        recommendedPaperActions: [],
      },
    ],
    ...overrides,
  };
}

describe('Phase 3.3.4.2 unified navigation & DashboardPerformancePanel (TDD)', () => {
  it('validates only safe internal /results/[id] and /practice/session/[id] detail destinations', async () => {
    const { sanitizeUnifiedDetailHref } = await import('@/lib/unifiedAnalyticsNavigation');

    expect(sanitizeUnifiedDetailHref('/results/att-123_abc')).toBe('/results/att-123_abc');
    expect(sanitizeUnifiedDetailHref('/practice/session/sess-uuid-456')).toBe(
      '/practice/session/sess-uuid-456'
    );
    expect(sanitizeUnifiedDetailHref('https://evil.example/results/att-1')).toBeNull();
    expect(sanitizeUnifiedDetailHref('//evil.example/results/att-1')).toBeNull();
    expect(sanitizeUnifiedDetailHref('javascript:alert(1)')).toBeNull();
    expect(sanitizeUnifiedDetailHref('/results/att-1?token=secret')).toBeNull();
    expect(sanitizeUnifiedDetailHref('/results/../admin/secret')).toBeNull();
    expect(sanitizeUnifiedDetailHref('/admin/questions')).toBeNull();
    expect(sanitizeUnifiedDetailHref(null)).toBeNull();
  });

  it('renders unified KPIs, top learning priority CTA to /learning-plan, 3-5 recent activities, and strips unsafe hrefs', async () => {
    const { default: DashboardPerformancePanel } = await import(
      '@/components/dashboard/DashboardPerformancePanel'
    );

    const unifiedWithSix = createUnifiedFixture({
      history: {
        items: [
          ...createUnifiedFixture().history.items,
          {
            ...createUnifiedFixture().history.items[0]!,
            id: 'att-4',
            title: 'Activity Four',
            detailHref: '/results/att-4',
          },
          {
            ...createUnifiedFixture().history.items[1]!,
            id: 'prac-5',
            title: 'Activity Five',
            detailHref: '/practice/session/prac-5',
          },
          {
            ...createUnifiedFixture().history.items[0]!,
            id: 'att-6-overflow',
            title: 'Overflow Activity Six Should Not Render',
            detailHref: '/results/att-6-overflow',
          },
          {
            ...createUnifiedFixture().history.items[0]!,
            id: 'att-unsafe',
            title: 'Evil Destination Item',
            detailHref: 'https://evil.example/steal',
          },
        ].slice(0, 6),
        nextCursor: null,
        hasMore: true,
      },
    });

    const html = renderToStaticMarkup(
      React.createElement(DashboardPerformancePanel, {
        initialUnifiedAnalytics: unifiedWithSix,
        initialLearningPlan: createLearningPlanFixture(),
      })
    );

    // Unified KPI metrics
    expect(html).toContain('Performance &amp; Learning Overview');
    expect(html).toContain('68.5%');
    expect(html).toContain('74.2%');
    expect(html).toContain('95 answered');
    expect(html).toContain('64%');
    expect(html).toContain('73%');

    // Top learning priority spotlight linking to /learning-plan
    expect(html).toContain('Mathematics');
    expect(html).toContain('Needs attention');
    expect(html).toContain('90 fresh');
    expect(html).toContain('/learning-plan');
    expect(html).toContain('/analytics');

    // Recent completed activities capped cleanly at 5, clear activity labels, provenance tag, and safe links
    expect(html).toContain('AISSEE Class 6 Full Mock 4');
    expect(html).toContain('Mock Test');
    expect(html).toContain('/results/att-mock-1');
    expect(html).toContain('Mathematics Practice');
    expect(html).toContain('Subject Practice');
    expect(html).toContain('/practice/session/prac-1');
    expect(html).toContain('AISSEE 2023 Official Paper');
    expect(html).toContain('Official Paper');
    expect(html).toContain('Legacy Aggregate');
    expect(html).toContain('Activity Five');
    expect(html).not.toContain('Overflow Activity Six Should Not Render');

    // Zero secret/answer-key leakage
    expect(html).not.toContain('correct_option');
    expect(html).not.toContain('correctOption');
    expect(html).not.toContain('activeSessionToken');
  });

  it('omits malicious external detailHref links even if injected in a recent activity item', async () => {
    const { default: DashboardPerformancePanel } = await import(
      '@/components/dashboard/DashboardPerformancePanel'
    );

    const html = renderToStaticMarkup(
      React.createElement(DashboardPerformancePanel, {
        initialUnifiedAnalytics: createUnifiedFixture({
          history: {
            items: [
              {
                ...createUnifiedFixture().history.items[0]!,
                id: 'att-unsafe',
                title: 'Tampered Activity',
                detailHref: 'https://evil.example/steal',
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        }),
        initialLearningPlan: createLearningPlanFixture(),
      })
    );

    expect(html).toContain('Tampered Activity');
    expect(html).not.toContain('https://evil.example/steal');
  });

  it('renders clean empty state and isolates unified analytics vs learning plan failures independently', async () => {
    const { default: DashboardPerformancePanel } = await import(
      '@/components/dashboard/DashboardPerformancePanel'
    );

    const emptyHtml = renderToStaticMarkup(
      React.createElement(DashboardPerformancePanel, {
        initialUnifiedAnalytics: createUnifiedFixture({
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
        }),
        initialLearningPlan: createLearningPlanFixture({ subjects: [] }),
      })
    );

    expect(emptyHtml).toContain('No completed mocks or practice sessions yet');
    expect(emptyHtml).toContain('/learning-plan');

    const partialErrorHtml = renderToStaticMarkup(
      React.createElement(DashboardPerformancePanel, {
        initialUnifiedAnalytics: null,
        initialUnifiedAnalyticsError: 'Unified metrics temporarily unavailable.',
        initialLearningPlan: createLearningPlanFixture(),
      })
    );

    expect(partialErrorHtml).toContain('Unified metrics temporarily unavailable.');
    expect(partialErrorHtml).toContain('Mathematics');
    expect(partialErrorHtml).toContain('/learning-plan');
  });
});
