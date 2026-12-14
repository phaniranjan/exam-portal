import { describe, expect, it, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const cookiesGetMock = vi.fn();
const authenticateStudentRequestMock = vi.fn();
const getDashboardMock = vi.fn();
const getSubjectAnalyticsMock = vi.fn();
const getUnifiedAnalyticsMock = vi.fn();
const getLearningPrioritiesMock = vi.fn();
const redirectMock = vi.fn((target: string) => {
  throw new Error(`NEXT_REDIRECT:${target}`);
});

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: cookiesGetMock,
  }),
}));
vi.mock('@/lib/supabaseServer', () => ({
  isSupabaseServerConfigured: () => true,
  isServiceRoleConfigured: () => true,
}));
vi.mock('next/navigation', () => ({
  redirect: redirectMock,
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
  }),
}));
vi.mock('@/lib/studentAuthServer', async () => {
  const actual = await vi.importActual<typeof import('@/lib/studentAuthServer')>(
    '@/lib/studentAuthServer'
  );
  return {
    ...actual,
    authenticateStudentRequest: authenticateStudentRequestMock,
  };
});
vi.mock('@/src/infrastructure/supabase/studentDashboardRepository', () => ({
  createStudentDashboardService: () => ({
    getDashboard: getDashboardMock,
  }),
}));
vi.mock('@/src/infrastructure/supabase/studentSubjectAnalyticsRepository', () => ({
  createStudentSubjectAnalyticsServiceForUser: () => ({
    getSubjectAnalytics: getSubjectAnalyticsMock,
  }),
}));
vi.mock('@/src/infrastructure/supabase/unifiedStudentAnalyticsRepository', () => ({
  createUnifiedStudentAnalyticsServiceForUser: () => ({
    getUnifiedAnalytics: getUnifiedAnalyticsMock,
  }),
}));
vi.mock('@/src/infrastructure/supabase/studentLearningPlanRepository', () => ({
  createStudentLearningPlanServiceForUser: () => ({
    getLearningPriorities: getLearningPrioritiesMock,
  }),
}));

describe('Phase 3.3.4.2 app/dashboard/page.tsx SSR integration (TDD)', () => {
  const actor = {
    student: {
      id: 'stu-1',
      accountType: 'student' as const,
      authProvider: 'local_pin' as const,
      displayName: 'Aarav Sharma',
      targetClass: 6 as const,
      birthYear: 2015,
      accountStatus: 'active' as const,
      roles: ['student' as const],
    },
    expiresAt: '2026-12-14T11:00:00.000Z',
  };

  const dashboardDto = {
    serverTime: '2026-12-14T08:00:00.000Z',
    profile: {
      id: 'stu-1',
      displayName: 'Aarav Sharma',
      targetClass: 6 as const,
      accountStatus: 'active' as const,
      sessionStatus: 'active' as const,
      sessionExpiresAt: '2026-12-14T11:00:00.000Z',
    },
    activeAttempt: null,
    availableExaminations: [],
    expiredUnfinalizedCount: 0,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    cookiesGetMock.mockReturnValue({ value: 'opaque-token-123' });
    authenticateStudentRequestMock.mockResolvedValue(actor);
    getDashboardMock.mockResolvedValue(dashboardDto);
    getSubjectAnalyticsMock.mockRejectedValue(new Error('skip subject'));
  });

  it('loads unified analytics (limit 5) and AISSEE learning priorities in parallel and renders them on /dashboard SSR', async () => {
    getUnifiedAnalyticsMock.mockResolvedValue({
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
        mockAttemptsCount: 1,
        practiceSessionsCount: 1,
        combinedCompletedCount: 2,
        averageScorePercentage: 75,
        averageAccuracy: 80,
        totalAnsweredQuestions: 25,
        mock: {
          completedCount: 1,
          averageScorePercentage: 70,
          accuracy: 75,
          answeredQuestions: 15,
          correctCount: 11,
          incorrectCount: 4,
          unansweredCount: 0,
          bestPercentage: 70,
          latestPercentage: 70,
          latestEvaluatedAt: '2026-12-14T07:30:00.000Z',
        },
        practice: {
          completedCount: 1,
          averageScorePercentage: 80,
          accuracy: 85,
          answeredQuestions: 10,
          correctCount: 8,
          incorrectCount: 2,
          unansweredCount: 0,
          bestPercentage: 80,
          latestPercentage: 80,
          latestEvaluatedAt: '2026-12-14T07:45:00.000Z',
        },
      },
      history: {
        items: [
          {
            id: 'prac-1',
            activityKind: 'SUBJECT_PRACTICE',
            title: 'Intelligence Practice',
            examSlug: 'aissee',
            examName: 'AISSEE',
            targetClass: 6,
            paperId: null,
            subjectId: 'subj-int',
            subjectSlug: 'intelligence',
            subjectName: 'Intelligence',
            submissionReason: 'USER_SUBMITTED',
            startedAt: '2026-12-14T07:35:00.000Z',
            submittedAt: '2026-12-14T07:44:00.000Z',
            evaluatedAt: '2026-12-14T07:45:00.000Z',
            timeTakenSeconds: 540,
            totalScore: 24,
            maxScore: 30,
            percentage: 80,
            accuracy: 85,
            correctCount: 8,
            incorrectCount: 2,
            unansweredCount: 0,
            evaluationRevision: 1,
            provenanceStatus: 'COMPLETE',
            detailHref: '/practice/session/prac-1',
          },
        ],
        nextCursor: null,
        hasMore: false,
      },
      subjectTrends: [],
    });

    getLearningPrioritiesMock.mockResolvedValue({
      serverTime: '2026-12-14T08:00:00.000Z',
      profile: { id: 'stu-1', displayName: 'Aarav Sharma', targetClass: 6 },
      exam: { id: 'exam-1', slug: 'aissee', name: 'AISSEE', targetClass: 6 },
      populationScope: {
        includesAllActiveCurriculumSubjects: true,
        excludedLegacyUnattributedSubjects: false,
        excludedLegacySubjectsCount: 0,
        freshnessBasis: 'Published pool',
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
        insufficientDataCount: 0,
        onTrackCount: 3,
        untouchedSubjectsCount: 0,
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
          reason: 'Mathematics needs more practice.',
          hasBaseline: true,
          evidence: {
            completedAttempts: 2,
            answeredQuestions: 20,
            accuracyPercentage: 45,
            scorePercentage: 42,
          },
          availability: {
            eligiblePublishedQuestionsCount: 50,
            freshQuestionsCount: 30,
          },
          recommendedPaperActions: [],
        },
      ],
    });

    const { loadStudentDashboardSsrData } = await import('@/lib/studentDashboardLoader');
    const { default: StudentDashboardClient } = await import(
      '@/components/dashboard/StudentDashboardClient'
    );
    const loaded = await loadStudentDashboardSsrData();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const html = renderToStaticMarkup(
      React.createElement(StudentDashboardClient, {
        initialDashboard: loaded.dashboard,
        initialSubjectAnalytics: loaded.subjectAnalytics,
        initialSubjectAnalyticsError: loaded.subjectAnalyticsError,
        initialUnifiedAnalytics: loaded.unifiedAnalytics,
        initialUnifiedAnalyticsError: loaded.unifiedAnalyticsError,
        initialLearningPlan: loaded.learningPlan,
        initialLearningPlanError: loaded.learningPlanError,
      })
    );

    expect(getUnifiedAnalyticsMock).toHaveBeenCalledWith(actor.student, { limit: 5 });
    expect(getLearningPrioritiesMock).toHaveBeenCalledWith(actor.student, { examSlug: 'aissee' });
    expect(html).toContain('Intelligence Practice');
    expect(html).toContain('/practice/session/prac-1');
    expect(html).toContain('Mathematics needs more practice.');
    expect(html).toContain('/learning-plan');
  });

  it('degrades gracefully when unified analytics or learning plan fails while keeping the dashboard functional', async () => {
    getUnifiedAnalyticsMock.mockRejectedValue(new Error('DB timeout'));
    getLearningPrioritiesMock.mockRejectedValue(new Error('Learning plan timeout'));

    const { loadStudentDashboardSsrData } = await import('@/lib/studentDashboardLoader');
    const { default: StudentDashboardClient } = await import(
      '@/components/dashboard/StudentDashboardClient'
    );
    const loaded = await loadStudentDashboardSsrData();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const html = renderToStaticMarkup(
      React.createElement(StudentDashboardClient, {
        initialDashboard: loaded.dashboard,
        initialSubjectAnalytics: loaded.subjectAnalytics,
        initialSubjectAnalyticsError: loaded.subjectAnalyticsError,
        initialUnifiedAnalytics: loaded.unifiedAnalytics,
        initialUnifiedAnalyticsError: loaded.unifiedAnalyticsError,
        initialLearningPlan: loaded.learningPlan,
        initialLearningPlanError: loaded.learningPlanError,
      })
    );

    expect(html).toContain('Aarav Sharma');
    expect(html).toContain('Available Examinations');
    expect(html).toContain('We could not load unified performance metrics right now.');
    expect(html).toContain('We could not load your top learning priority right now.');
  });
});
