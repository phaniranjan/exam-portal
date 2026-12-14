import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';
import {
  classifySubjectTrend,
  decodeUnifiedHistoryCursor,
  encodeUnifiedHistoryCursor,
  InvalidUnifiedAnalyticsFilterError,
  SUBJECT_TREND_CONFIG,
  UnifiedStudentAnalyticsService,
  type UnifiedAnalyticsCursor,
  type UnifiedAnalyticsRepoQuery,
  type UnifiedAnalyticsRepositoryResult,
  type UnifiedStudentAnalyticsRepository,
} from '@/src/application/services/unifiedStudentAnalyticsService';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';
import { AttemptOwnershipError } from '@/src/domain/attempts';

function makeStudent(overrides: Partial<StudentPrincipalDto> = {}): StudentPrincipalDto {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    displayName: 'Aarav Sharma',
    targetClass: 6,
    accountType: 'student',
    accountStatus: 'active',
    roles: ['student'],
    ...overrides,
  };
}

describe('Phase 3.3.4.1 UnifiedStudentAnalyticsService (TDD)', () => {
  it('classifies subject trends deterministically using 6-eval minimum, 3v3 windows, and +/-5pp threshold', () => {
    expect(SUBJECT_TREND_CONFIG).toEqual({
      minEvaluations: 6,
      windowSize: 3,
      movementThresholdPoints: 5,
    });

    // Fewer than 6 evaluations -> INSUFFICIENT_DATA
    expect(classifySubjectTrend([50, 60, 70, 80, 90])).toEqual({
      trend: 'INSUFFICIENT_DATA',
      latestWindowAverage: null,
      previousWindowAverage: null,
      deltaPercentagePoints: null,
    });

    // Exact +5.00pp boundary -> IMPROVING (prev: [50, 50, 50] = 50, latest: [55, 55, 55] = 55)
    expect(classifySubjectTrend([50, 50, 50, 55, 55, 55])).toEqual({
      trend: 'IMPROVING',
      latestWindowAverage: 55,
      previousWindowAverage: 50,
      deltaPercentagePoints: 5,
    });

    // Borderline +4.99pp -> STEADY (prev avg = 50, latest avg = 54.99)
    expect(classifySubjectTrend([50, 50, 50, 55, 55, 54.97])).toEqual({
      trend: 'STEADY',
      latestWindowAverage: 54.99,
      previousWindowAverage: 50,
      deltaPercentagePoints: 4.99,
    });

    // Exact -5.00pp boundary -> DECLINING
    expect(classifySubjectTrend([70, 70, 70, 65, 65, 65])).toEqual({
      trend: 'DECLINING',
      latestWindowAverage: 65,
      previousWindowAverage: 70,
      deltaPercentagePoints: -5,
    });

    // Mixed older points ignored beyond preceding 3 window: uses strictly tail 6
    expect(classifySubjectTrend([10, 20, 60, 60, 60, 70, 70, 70])).toEqual({
      trend: 'IMPROVING',
      latestWindowAverage: 70,
      previousWindowAverage: 60,
      deltaPercentagePoints: 10,
    });
  });

  it('encodes/decodes cursors strictly and validates filters, cross-class boundaries, and weighted KPIs', async () => {
    const validCursorObj: UnifiedAnalyticsCursor = {
      evaluatedAt: '2026-12-13T18:00:00.123456+00:00',
      activityKind: 'GENERATED_MOCK',
      id: '22222222-2222-4222-8222-222222222222',
    };
    const encoded = encodeUnifiedHistoryCursor(validCursorObj);
    expect(decodeUnifiedHistoryCursor(encoded)).toEqual(validCursorObj);
    expect(decodeUnifiedHistoryCursor(encoded).evaluatedAt).toBe(
      '2026-12-13T18:00:00.123456+00:00'
    );

    const zuluMicroCursor: UnifiedAnalyticsCursor = {
      evaluatedAt: '2026-12-13T19:00:00.123789Z',
      activityKind: 'SUBJECT_PRACTICE',
      id: '22222222-2222-4222-8222-222222222222',
    };
    expect(
      decodeUnifiedHistoryCursor(encodeUnifiedHistoryCursor(zuluMicroCursor)).evaluatedAt
    ).toBe('2026-12-13T19:00:00.123789Z');

    expect(() =>
      decodeUnifiedHistoryCursor(
        Buffer.from(
          JSON.stringify({
            evaluatedAt: '2026-02-30T10:00:00.123456Z',
            activityKind: 'GENERATED_MOCK',
            id: '22222222-2222-4222-8222-222222222222',
          })
        ).toString('base64url')
      )
    ).toThrow(InvalidUnifiedAnalyticsFilterError);

    expect(() =>
      decodeUnifiedHistoryCursor(
        Buffer.from(
          JSON.stringify({
            evaluatedAt: '2026-12-13T10:00:00',
            activityKind: 'GENERATED_MOCK',
            id: '22222222-2222-4222-8222-222222222222',
          })
        ).toString('base64url')
      )
    ).toThrow(InvalidUnifiedAnalyticsFilterError);

    expect(() => decodeUnifiedHistoryCursor('not-valid-json!')).toThrow(
      InvalidUnifiedAnalyticsFilterError
    );
    expect(() =>
      decodeUnifiedHistoryCursor(
        Buffer.from(
          JSON.stringify({
            evaluatedAt: '2026-12-13T18:00:00.000Z',
            activityKind: 'INVALID',
            id: '22222222-2222-4222-8222-222222222222',
          })
        ).toString('base64url')
      )
    ).toThrow(InvalidUnifiedAnalyticsFilterError);

    let capturedQuery: UnifiedAnalyticsRepoQuery | null = null;
    const mockResult: UnifiedAnalyticsRepositoryResult = {
      summary: {
        mockAttemptsCount: 1,
        practiceSessionsCount: 3,
        combinedCompletedCount: 4,
        // Equal weighted: (80 + 40 + 40 + 40) / 4 = 50% (NOT avg(80, 40) = 60%)
        averageScorePercentage: 50,
        averageAccuracy: 52.5,
        totalAnsweredQuestions: 40,
        mock: {
          completedCount: 1,
          averageScorePercentage: 80,
          accuracy: 80,
          answeredQuestions: 25,
          correctCount: 20,
          incorrectCount: 5,
          unansweredCount: 0,
          bestPercentage: 80,
          latestPercentage: 80,
          latestEvaluatedAt: '2026-12-13T17:00:00.000Z',
        },
        practice: {
          completedCount: 3,
          averageScorePercentage: 40,
          accuracy: 40,
          answeredQuestions: 15,
          correctCount: 6,
          incorrectCount: 9,
          unansweredCount: 0,
          bestPercentage: 40,
          latestPercentage: 40,
          latestEvaluatedAt: '2026-12-13T18:00:00.000Z',
        },
      },
      historyItems: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          activityKind: 'SUBJECT_PRACTICE',
          title: 'Mathematics Practice',
          examSlug: 'aissee',
          examName: 'AISSEE',
          targetClass: 6,
          paperId: null,
          subjectId: '44444444-4444-4444-8444-444444444444',
          subjectSlug: 'mathematics',
          subjectName: 'Mathematics',
          submissionReason: 'USER_SUBMITTED',
          startedAt: '2026-12-13T17:55:00.000Z',
          submittedAt: '2026-12-13T18:00:00.000Z',
          evaluatedAt: '2026-12-13T18:00:00.000Z',
          timeTakenSeconds: 300,
          totalScore: 6,
          maxScore: 15,
          percentage: 40,
          accuracy: 40,
          correctCount: 2,
          incorrectCount: 3,
          unansweredCount: 0,
          evaluationRevision: 1,
          provenanceStatus: 'COMPLETE',
        },
        {
          id: '55555555-5555-4555-8555-555555555555',
          activityKind: 'HISTORICAL_PAPER',
          title: 'AISSEE 2021 Legacy',
          examSlug: 'aissee',
          examName: 'AISSEE',
          targetClass: 6,
          paperId: '66666666-6666-4666-8666-666666666666',
          subjectId: null,
          subjectSlug: null,
          subjectName: null,
          submissionReason: 'USER_SUBMITTED',
          startedAt: '2026-12-13T15:00:00.000Z',
          submittedAt: '2026-12-13T16:30:00.000Z',
          evaluatedAt: '2026-12-13T16:30:01.000Z',
          timeTakenSeconds: 5400,
          totalScore: 120,
          maxScore: 150,
          percentage: 80,
          accuracy: 80,
          correctCount: 40,
          incorrectCount: 10,
          unansweredCount: 0,
          evaluationRevision: 1,
          provenanceStatus: 'LEGACY_AGGREGATE_ONLY',
        },
      ],
      hasMoreHistory: true,
      subjectTrendRows: [
        {
          subjectId: '44444444-4444-4444-8444-444444444444',
          subjectSlug: 'mathematics',
          subjectName: 'Mathematics',
          displayOrder: 1,
          points: [
            {
              id: 'p1',
              activityKind: 'GENERATED_MOCK',
              sourceCategory: 'MOCK',
              title: 'Mock 1',
              evaluatedAt: '2026-12-10T10:00:00.000Z',
              scorePercentage: 40,
              accuracyPercentage: 40,
              questionCount: 10,
              correctCount: 4,
              incorrectCount: 6,
              unansweredCount: 0,
            },
            {
              id: 'p2',
              activityKind: 'SUBJECT_PRACTICE',
              sourceCategory: 'PRACTICE',
              title: 'Math Drill 1',
              evaluatedAt: '2026-12-11T10:00:00.000Z',
              scorePercentage: 45,
              accuracyPercentage: 45,
              questionCount: 5,
              correctCount: 2,
              incorrectCount: 2,
              unansweredCount: 1,
            },
            {
              id: 'p3',
              activityKind: 'GENERATED_MOCK',
              sourceCategory: 'MOCK',
              title: 'Mock 2',
              evaluatedAt: '2026-12-12T10:00:00.000Z',
              scorePercentage: 50,
              accuracyPercentage: 50,
              questionCount: 10,
              correctCount: 5,
              incorrectCount: 5,
              unansweredCount: 0,
            },
            {
              id: 'p4',
              activityKind: 'SUBJECT_PRACTICE',
              sourceCategory: 'PRACTICE',
              title: 'Math Drill 2',
              evaluatedAt: '2026-12-13T10:00:00.000Z',
              scorePercentage: 65,
              accuracyPercentage: 65,
              questionCount: 10,
              correctCount: 6,
              incorrectCount: 3,
              unansweredCount: 1,
            },
            {
              id: 'p5',
              activityKind: 'GENERATED_MOCK',
              sourceCategory: 'MOCK',
              title: 'Mock 3',
              evaluatedAt: '2026-12-13T12:00:00.000Z',
              scorePercentage: 70,
              accuracyPercentage: 70,
              questionCount: 10,
              correctCount: 7,
              incorrectCount: 3,
              unansweredCount: 0,
            },
            {
              id: 'p6',
              activityKind: 'SUBJECT_PRACTICE',
              sourceCategory: 'PRACTICE',
              title: 'Math Drill 3',
              evaluatedAt: '2026-12-13T14:00:00.000Z',
              scorePercentage: 75,
              accuracyPercentage: 75,
              questionCount: 10,
              correctCount: 7,
              incorrectCount: 2,
              unansweredCount: 1,
            },
          ],
        },
      ],
    };

    const repo: UnifiedStudentAnalyticsRepository = {
      getUnifiedAnalytics: async (q) => {
        capturedQuery = q;
        return mockResult;
      },
    };

    const service = new UnifiedStudentAnalyticsService(
      repo,
      () => '2026-12-14T00:15:00.000Z'
    );

    const res = await service.getUnifiedAnalytics(makeStudent(), {
      examSlug: ' AISSEE ',
      subjectId: '44444444-4444-4444-8444-444444444444',
      activityKind: 'ALL',
      limit: 10,
    });

    expect(capturedQuery).toMatchObject({
      studentUserId: '11111111-1111-4111-8111-111111111111',
      examSlug: 'aissee',
      targetClass: 6,
      subjectId: '44444444-4444-4444-8444-444444444444',
      activityKind: 'ALL',
      limit: 10,
      cursor: null,
    });

    expect(res.summary.averageScorePercentage).toBe(50);
    expect(res.summary.mock.averageScorePercentage).toBe(80);
    expect(res.summary.practice.averageScorePercentage).toBe(40);
    expect(res.populationScope.mockKpisIncludeMultiSubjectFullPapers).toBe(true);
    expect(res.populationScope.practiceKpisFilteredBySubject).toBe(true);

    expect(res.history.items[0]!.detailHref).toBe(
      '/practice/session/33333333-3333-4333-8333-333333333333'
    );
    expect(res.history.items[1]!.detailHref).toBe(
      '/results/55555555-5555-4555-8555-555555555555'
    );
    expect(res.history.items[1]!.provenanceStatus).toBe('LEGACY_AGGREGATE_ONLY');
    expect(res.history.hasMore).toBe(true);
    expect(res.history.nextCursor).not.toBeNull();
    expect(decodeUnifiedHistoryCursor(res.history.nextCursor!)).toEqual({
      evaluatedAt: '2026-12-13T16:30:01.000Z',
      activityKind: 'HISTORICAL_PAPER',
      id: '55555555-5555-4555-8555-555555555555',
    });

    expect(res.subjectTrends[0]!.trend).toBe('IMPROVING');
    expect(res.subjectTrends[0]!.previousWindowAverage).toBe(45);
    expect(res.subjectTrends[0]!.latestWindowAverage).toBe(70);
    expect(res.subjectTrends[0]!.deltaPercentagePoints).toBe(25);
    expect(res.subjectTrends[0]!.mockEvaluationsCount).toBe(3);
    expect(res.subjectTrends[0]!.practiceEvaluationsCount).toBe(3);

    // Rejects cross-class filter & non-student / invalid filters
    await expect(
      service.getUnifiedAnalytics(makeStudent({ targetClass: 6 }), { targetClass: 9 })
    ).rejects.toThrow(StudentAuthForbiddenError);
    await expect(
      service.getUnifiedAnalytics(
        makeStudent({
          accountType: 'guardian' as unknown as StudentPrincipalDto['accountType'],
          roles: ['guardian'],
        }),
        {}
      )
    ).rejects.toThrow(StudentAuthForbiddenError);
    await expect(
      service.getUnifiedAnalytics(makeStudent(), { limit: 100 })
    ).rejects.toThrow(InvalidUnifiedAnalyticsFilterError);
    await expect(
      service.getUnifiedAnalytics(makeStudent(), { subjectId: 'not-a-uuid' })
    ).rejects.toThrow(InvalidUnifiedAnalyticsFilterError);
    await expect(
      service.getUnifiedAnalytics(makeStudent(), {
        fromDate: '2026-12-10',
        toDate: '2026-12-01',
      })
    ).rejects.toThrow(InvalidUnifiedAnalyticsFilterError);
  });

  it('propagates AttemptOwnershipError cleanly if actor check fails', async () => {
    const repo: UnifiedStudentAnalyticsRepository = {
      getUnifiedAnalytics: async () => {
        throw new AttemptOwnershipError('Forbidden');
      },
    };
    const service = new UnifiedStudentAnalyticsService(repo);
    await expect(service.getUnifiedAnalytics(makeStudent(), {})).rejects.toThrow(
      AttemptOwnershipError
    );
  });
});
