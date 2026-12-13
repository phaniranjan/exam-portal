import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';
import {
  aggregateStudentPerformanceSummary,
  InvalidStudentAnalyticsFilterError,
  StudentAnalyticsService,
  type AnalyticsEvaluationAggregateInput,
  type StudentAnalyticsRepository,
} from '@/src/application/services/studentAnalyticsService';

function makeStudent(overrides: Partial<StudentPrincipalDto> = {}): StudentPrincipalDto {
  return {
    id: 'stu-1',
    displayName: 'Aarav Sharma',
    targetClass: 6,
    accountType: 'student',
    accountStatus: 'active',
    roles: ['student'],
    ...overrides,
  };
}

function createInMemoryAnalyticsRepo(
  records: readonly AnalyticsEvaluationAggregateInput[]
): {
  repo: StudentAnalyticsRepository;
  calls: Array<{ studentUserId: string; examSlug: string | null; targetClass: 6 | 9 | null }>;
} {
  const calls: Array<{
    studentUserId: string;
    examSlug: string | null;
    targetClass: 6 | 9 | null;
  }> = [];

  const repo: StudentAnalyticsRepository = {
    async getPerformanceSummary(query) {
      calls.push(query);
      return aggregateStudentPerformanceSummary(records, query);
    },
  };

  return { repo, calls };
}

describe('Phase 3.3.1 StudentAnalyticsService & DB aggregation parity (TDD)', () => {
  it('handles zero-attempt student cleanly without division by zero', async () => {
    const { repo, calls } = createInMemoryAnalyticsRepo([]);
    const service = new StudentAnalyticsService(repo, () => '2026-12-13T14:00:00.000Z');

    const result = await service.getPerformanceSummary(makeStudent());
    expect(calls).toEqual([
      {
        studentUserId: 'stu-1',
        examSlug: null,
        targetClass: 6,
      },
    ]);

    expect(result).toEqual({
      serverTime: '2026-12-13T14:00:00.000Z',
      profile: {
        id: 'stu-1',
        displayName: 'Aarav Sharma',
        targetClass: 6,
      },
      filters: {
        examSlug: null,
        targetClass: 6,
      },
      summary: {
        totalAttempts: 0,
        completedAttempts: 0,
        averageScore: 0,
        averagePercentage: 0,
        bestScore: 0,
        bestPercentage: 0,
        latestScore: 0,
        latestPercentage: 0,
        accuracy: 0,
        completionRate: 0,
        totalQuestionsEvaluated: 0,
        totalCorrect: 0,
        totalIncorrect: 0,
        totalUnanswered: 0,
      },
      latestAttempt: null,
      bestAttempt: null,
    });
  });

  it('excludes attempts without finalized evaluations and handles zero-completed-attempt edge cases', async () => {
    const records: AnalyticsEvaluationAggregateInput[] = [
      {
        attemptId: 'att-in-progress',
        userId: 'stu-1',
        paperId: 'p-1',
        paperTitle: 'AISSEE Class 6 Mock 1',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'IN_PROGRESS',
        submittedAt: null,
        evaluation: null,
      },
      {
        attemptId: 'att-submitted-pending',
        userId: 'stu-1',
        paperId: 'p-1',
        paperTitle: 'AISSEE Class 6 Mock 1',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'SUBMITTED',
        submittedAt: '2026-12-13T12:15:00.000Z',
        evaluation: null,
      },
      {
        // Defensive case: EVALUATED status but missing current evaluation row
        attemptId: 'att-missing-eval',
        userId: 'stu-1',
        paperId: 'p-1',
        paperTitle: 'AISSEE Class 6 Mock 1',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'EVALUATED',
        submittedAt: '2026-12-13T12:25:00.000Z',
        evaluation: null,
      },
    ];

    const { repo } = createInMemoryAnalyticsRepo(records);
    const service = new StudentAnalyticsService(repo, () => '2026-12-13T14:00:00.000Z');
    const result = await service.getPerformanceSummary(makeStudent());

    expect(result.summary).toEqual({
      totalAttempts: 3,
      completedAttempts: 0,
      averageScore: 0,
      averagePercentage: 0,
      bestScore: 0,
      bestPercentage: 0,
      latestScore: 0,
      latestPercentage: 0,
      accuracy: 0,
      completionRate: 0,
      totalQuestionsEvaluated: 0,
      totalCorrect: 0,
      totalIncorrect: 0,
      totalUnanswered: 0,
    });
    expect(result.latestAttempt).toBeNull();
    expect(result.bestAttempt).toBeNull();
  });

  it('aggregates metrics from current evaluations and evaluation items, ignores superseded revisions, and handles zero-question papers', async () => {
    const records: AnalyticsEvaluationAggregateInput[] = [
      // Other student's attempt — must never bleed into stu-1
      {
        attemptId: 'att-other-stu',
        userId: 'stu-2',
        paperId: 'p-aissee-6-1',
        paperTitle: 'AISSEE Class 6 Paper 1',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'EVALUATED',
        submittedAt: '2026-12-13T13:50:00.000Z',
        evaluation: {
          evaluationRevision: 1,
          isCurrent: true,
          totalScore: 300,
          maxScore: 300,
          percentage: 100,
          accuracy: 100,
          correctCount: 50,
          incorrectCount: 0,
          unansweredCount: 0,
          evaluatedAt: '2026-12-13T13:50:01.000Z',
          items: [{ status: 'correct' }],
        },
      },
      // Superseded revision 1 (must NOT double-count)
      {
        attemptId: 'att-1',
        userId: 'stu-1',
        paperId: 'p-aissee-6-1',
        paperTitle: 'AISSEE Class 6 Paper 1',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'EVALUATED',
        submittedAt: '2026-12-10T10:20:00.000Z',
        evaluation: {
          evaluationRevision: 1,
          isCurrent: false,
          totalScore: 99,
          maxScore: 100,
          percentage: 99,
          accuracy: 99,
          correctCount: 99,
          incorrectCount: 0,
          unansweredCount: 0,
          evaluatedAt: '2026-12-10T10:20:01.000Z',
          items: [{ status: 'correct' }, { status: 'correct' }],
        },
      },
      // Authoritative current revision 2 for att-1
      {
        attemptId: 'att-1',
        userId: 'stu-1',
        paperId: 'p-aissee-6-1',
        paperTitle: 'AISSEE Class 6 Paper 1',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'EVALUATED',
        submittedAt: '2026-12-10T10:20:00.000Z',
        evaluation: {
          evaluationRevision: 2,
          isCurrent: true,
          totalScore: 6,
          maxScore: 12,
          percentage: 50,
          accuracy: 66.67,
          correctCount: 0, // Intentionally proves item-level counts supersede summary counts
          incorrectCount: 0,
          unansweredCount: 0,
          evaluatedAt: '2026-12-10T11:00:00.000Z',
          items: [
            { status: 'correct' },
            { status: 'correct' },
            { status: 'incorrect' },
            { status: 'unanswered' },
          ],
        },
      },
      // Second finalized attempt (latest & best)
      {
        attemptId: 'att-2',
        userId: 'stu-1',
        paperId: 'p-aissee-6-2',
        paperTitle: 'AISSEE Class 6 Paper 2',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'EVALUATED',
        submittedAt: '2026-12-12T10:30:00.000Z',
        evaluation: {
          evaluationRevision: 1,
          isCurrent: true,
          totalScore: 10,
          maxScore: 12,
          percentage: 83.33,
          accuracy: 100,
          correctCount: 3,
          incorrectCount: 0,
          unansweredCount: 1,
          evaluatedAt: '2026-12-12T10:30:02.000Z',
          items: [
            { status: 'correct' },
            { status: 'correct' },
            { status: 'correct' },
            { status: 'unanswered' },
          ],
        },
      },
      // Zero-question / zero-max-score edge-case attempt
      {
        attemptId: 'att-zero-q',
        userId: 'stu-1',
        paperId: 'p-empty',
        paperTitle: 'Zero Question Edge Check',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'EVALUATED',
        submittedAt: '2026-12-11T09:00:00.000Z',
        evaluation: {
          evaluationRevision: 1,
          isCurrent: true,
          totalScore: 0,
          maxScore: 0,
          percentage: 0,
          accuracy: 0,
          correctCount: 0,
          incorrectCount: 0,
          unansweredCount: 0,
          evaluatedAt: '2026-12-11T09:00:01.000Z',
          items: [],
        },
      },
      // Unfinalized IN_PROGRESS attempt reduces completionRate
      {
        attemptId: 'att-open',
        userId: 'stu-1',
        paperId: 'p-aissee-6-3',
        paperTitle: 'AISSEE Class 6 Paper 3',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'IN_PROGRESS',
        submittedAt: null,
        evaluation: null,
      },
    ];

    const { repo } = createInMemoryAnalyticsRepo(records);
    const service = new StudentAnalyticsService(repo, () => '2026-12-13T14:00:00.000Z');
    const result = await service.getPerformanceSummary(makeStudent(), { examSlug: 'AISSEE' });

    expect(result.filters).toEqual({
      examSlug: 'aissee',
      targetClass: 6,
    });
    expect(result.summary).toEqual({
      totalAttempts: 4, // att-1, att-2, att-zero-q, att-open (superseded rev-1 deduplicated)
      completedAttempts: 3,
      averageScore: 5.33, // (6 + 10 + 0) / 3
      averagePercentage: 44.44, // (50 + 83.33 + 0) / 3
      bestScore: 10,
      bestPercentage: 83.33,
      latestScore: 10,
      latestPercentage: 83.33,
      accuracy: 83.33, // 5 correct / (5 correct + 1 incorrect) = 83.33%
      completionRate: 75, // 3 / 4
      totalQuestionsEvaluated: 8,
      totalCorrect: 5,
      totalIncorrect: 1,
      totalUnanswered: 2,
    });
    expect(result.latestAttempt?.attemptId).toBe('att-2');
    expect(result.bestAttempt?.attemptId).toBe('att-2');
  });

  it('enforces exam and class isolation, rejects cross-class filters, invalid params, and inactive students', async () => {
    const records: AnalyticsEvaluationAggregateInput[] = [
      {
        attemptId: 'att-c6-aissee',
        userId: 'stu-multi',
        paperId: 'p-1',
        paperTitle: 'AISSEE Class 6',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'EVALUATED',
        submittedAt: '2026-12-12T10:00:00.000Z',
        evaluation: {
          evaluationRevision: 1,
          isCurrent: true,
          totalScore: 8,
          maxScore: 10,
          percentage: 80,
          accuracy: 80,
          correctCount: 4,
          incorrectCount: 1,
          unansweredCount: 0,
          evaluatedAt: '2026-12-12T10:00:01.000Z',
          items: [
            { status: 'correct' },
            { status: 'correct' },
            { status: 'correct' },
            { status: 'correct' },
            { status: 'incorrect' },
          ],
        },
      },
      {
        attemptId: 'att-c9-jnvst',
        userId: 'stu-multi',
        paperId: 'p-2',
        paperTitle: 'JNVST Class 9',
        examSlug: 'jnvst',
        examName: 'JNVST',
        targetClass: 9,
        status: 'EVALUATED',
        submittedAt: '2026-12-13T10:00:00.000Z',
        evaluation: {
          evaluationRevision: 1,
          isCurrent: true,
          totalScore: 10,
          maxScore: 10,
          percentage: 100,
          accuracy: 100,
          correctCount: 5,
          incorrectCount: 0,
          unansweredCount: 0,
          evaluatedAt: '2026-12-13T10:00:01.000Z',
          items: [
            { status: 'correct' },
            { status: 'correct' },
            { status: 'correct' },
            { status: 'correct' },
            { status: 'correct' },
          ],
        },
      },
    ];

    const { repo } = createInMemoryAnalyticsRepo(records);
    const service = new StudentAnalyticsService(repo);

    // Unassigned student can filter explicitly by exam or class
    const jnvstOnly = await service.getPerformanceSummary(
      makeStudent({ id: 'stu-multi', targetClass: null }),
      { examSlug: 'jnvst', targetClass: 9 }
    );
    expect(jnvstOnly.summary.completedAttempts).toBe(1);
    expect(jnvstOnly.summary.bestScore).toBe(10);
    expect(jnvstOnly.filters).toEqual({ examSlug: 'jnvst', targetClass: 9 });

    // Class 6 assigned student is isolated to Class 6 and blocked from Class 9
    await expect(
      service.getPerformanceSummary(makeStudent({ id: 'stu-multi', targetClass: 6 }), {
        targetClass: 9,
      })
    ).rejects.toThrow(StudentAuthForbiddenError);

    // Invalid targetClass & malformed examSlug rejected cleanly
    await expect(
      service.getPerformanceSummary(makeStudent({ targetClass: null }), {
        targetClass: 7 as unknown as 6,
      })
    ).rejects.toThrow(InvalidStudentAnalyticsFilterError);

    await expect(
      service.getPerformanceSummary(makeStudent(), { examSlug: 'bad slug!' })
    ).rejects.toThrow(InvalidStudentAnalyticsFilterError);

    // Inactive student account rejected
    await expect(
      service.getPerformanceSummary(makeStudent({ accountStatus: 'deactivated' }))
    ).rejects.toThrow(StudentAuthForbiddenError);
  });
});
