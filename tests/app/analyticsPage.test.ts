import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  StudentAuthForbiddenError,
  StudentSessionInvalidError,
} from '@/src/application/services/studentAuthService';

const cookiesGetMock = vi.fn();
const authenticateStudentRequestMock = vi.fn();
const getUnifiedAnalyticsMock = vi.fn();
const redirectMock = vi.fn((target: string) => {
  throw new Error(`NEXT_REDIRECT:${target}`);
});

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: cookiesGetMock,
  }),
}));
vi.mock('next/navigation', () => ({
  redirect: redirectMock,
}));
vi.mock('@/lib/supabaseServer', () => ({
  isSupabaseServerConfigured: () => true,
  isServiceRoleConfigured: () => true,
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
vi.mock('@/src/infrastructure/supabase/unifiedStudentAnalyticsRepository', () => ({
  createUnifiedStudentAnalyticsServiceForUser: () => ({
    getUnifiedAnalytics: getUnifiedAnalyticsMock,
  }),
}));

describe('Phase 3.3.4.3 app/analytics/page.tsx SSR loader (TDD)', () => {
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

  beforeEach(() => {
    vi.clearAllMocks();
    cookiesGetMock.mockReturnValue({ value: 'opaque-token-123' });
    authenticateStudentRequestMock.mockResolvedValue(actor);
  });

  it('authenticates student and loads unified analytics with default pagination limit 20', async () => {
    getUnifiedAnalyticsMock.mockResolvedValue({
      serverTime: '2026-12-14T09:00:00.000Z',
      profile: { id: 'stu-1', displayName: 'Aarav Sharma', targetClass: 6 },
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
      trendConfig: { minEvaluations: 6, windowSize: 3, movementThresholdPoints: 5 },
      populationScope: {
        mockKpisIncludeMultiSubjectFullPapers: true,
        practiceKpisFilteredBySubject: false,
        excludedLegacyUnattributedFromSubjectTrends: true,
        ordering: 'evaluated_at DESC, activity_kind ASC, id ASC',
      },
      summary: {
        mockAttemptsCount: 1,
        practiceSessionsCount: 0,
        combinedCompletedCount: 1,
        averageScorePercentage: 70,
        averageAccuracy: 75,
        totalAnsweredQuestions: 20,
        mock: {
          completedCount: 1,
          averageScorePercentage: 70,
          accuracy: 75,
          answeredQuestions: 20,
          correctCount: 15,
          incorrectCount: 5,
          unansweredCount: 0,
          bestPercentage: 70,
          latestPercentage: 70,
          latestEvaluatedAt: '2026-12-14T08:00:00.000Z',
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
    });

    const { loadStudentAnalyticsSsrData } = await import('@/lib/studentAnalyticsLoader');
    const result = await loadStudentAnalyticsSsrData();

    expect(getUnifiedAnalyticsMock).toHaveBeenCalledWith(actor.student, { limit: 20 });
    expect(result.ok).toBe(true);
  });

  it('redirects invalid sessions and returns forbidden/unavailable states safely', async () => {
    const { loadStudentAnalyticsSsrData } = await import('@/lib/studentAnalyticsLoader');

    authenticateStudentRequestMock.mockRejectedValueOnce(new StudentSessionInvalidError('expired'));
    await expect(loadStudentAnalyticsSsrData()).rejects.toThrow(
      'NEXT_REDIRECT:/login?reason=session_expired'
    );

    authenticateStudentRequestMock.mockRejectedValueOnce(new StudentAuthForbiddenError('paused'));
    const forbiddenResult = await loadStudentAnalyticsSsrData();
    expect(forbiddenResult).toEqual({
      ok: false,
      kind: 'forbidden',
      message:
        'Your student account access is currently paused. Please ask your parent or guardian to review consent or reset your PIN.',
    });

    authenticateStudentRequestMock.mockResolvedValueOnce(actor);
    getUnifiedAnalyticsMock.mockRejectedValueOnce(new Error('DB failure'));
    const unavailableResult = await loadStudentAnalyticsSsrData();
    expect(unavailableResult).toEqual({
      ok: false,
      kind: 'unavailable',
      message: 'We could not load your unified analytics right now. Please try again in a moment.',
    });
  });
});
