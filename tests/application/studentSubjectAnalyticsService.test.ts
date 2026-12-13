import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';
import {
  aggregateStudentSubjectAnalytics,
  evaluateWeakSubjectStatus,
  InvalidStudentSubjectAnalyticsFilterError,
  StudentSubjectAnalyticsService,
  type StudentSubjectAnalyticsRepository,
  type SubjectAnalyticsAttemptInput,
} from '@/src/application/services/studentSubjectAnalyticsService';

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

function createInMemorySubjectRepo(
  records: readonly SubjectAnalyticsAttemptInput[]
): StudentSubjectAnalyticsRepository {
  return {
    async getSubjectAnalytics(query) {
      return aggregateStudentSubjectAnalytics(records, query);
    },
  };
}

describe('Phase 3.3.2 StudentSubjectAnalyticsService (TDD)', () => {
  it('handles zero completed attempts and missing evaluations safely without fabricating scores', async () => {
    const records: SubjectAnalyticsAttemptInput[] = [
      {
        attemptId: 'att-in-prog',
        userId: 'stu-1',
        paperId: 'p-1',
        paperTitle: 'AISSEE Mock 1',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'IN_PROGRESS',
        submittedAt: null,
        evaluation: null,
      },
      {
        attemptId: 'att-missing-eval',
        userId: 'stu-1',
        paperId: 'p-1',
        paperTitle: 'AISSEE Mock 1',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'EVALUATED',
        submittedAt: '2026-12-12T10:00:00.000Z',
        evaluation: null,
      },
    ];

    const service = new StudentSubjectAnalyticsService(
      createInMemorySubjectRepo(records),
      () => '2026-12-13T16:00:00.000Z'
    );

    const res = await service.getSubjectAnalytics(makeStudent());
    expect(res.totalCompletedAttempts).toBe(0);
    expect(res.subjects).toEqual([]);
    expect(res.weakSubjects).toEqual([]);
    expect(res.trend).toEqual([]);
  });

  it('aggregates subject summaries, trends, partial-paper subjects, superseded revision exclusion, and deterministic weak thresholds', async () => {
    const records: SubjectAnalyticsAttemptInput[] = [
      // Other student's attempt — strictly isolated
      {
        attemptId: 'att-stu2',
        userId: 'stu-2',
        paperId: 'p-1',
        paperTitle: 'AISSEE Mock 1',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'EVALUATED',
        submittedAt: '2026-12-12T10:00:00.000Z',
        evaluation: {
          evaluationRevision: 1,
          isCurrent: true,
          evaluatedAt: '2026-12-12T10:00:01.000Z',
          items: [
            {
              subjectId: 'subj-math',
              subjectSlug: 'mathematics',
              subjectName: 'Mathematics',
              displayOrder: 1,
              status: 'correct',
              marksAwarded: 100,
              maxMarks: 100,
            },
          ],
        },
      },
      // Superseded revision 1 of att-1 (must be ignored)
      {
        attemptId: 'att-1',
        userId: 'stu-1',
        paperId: 'p-1',
        paperTitle: 'AISSEE Mock 1',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'EVALUATED',
        submittedAt: '2026-12-10T10:00:00.000Z',
        evaluation: {
          evaluationRevision: 1,
          isCurrent: false,
          evaluatedAt: '2026-12-10T10:00:01.000Z',
          items: [
            {
              subjectId: 'subj-math',
              subjectSlug: 'mathematics',
              subjectName: 'Mathematics',
              displayOrder: 1,
              status: 'correct',
              marksAwarded: 99,
              maxMarks: 99,
            },
          ],
        },
      },
      // Authoritative current revision 2 of att-1:
      // Math: 1 correct (+3), 2 incorrect (-2 total raw or 0 neg => let's use 0 neg -> +3 / 9 = 33.33%) -> weak!
      // Intelligence: 3 correct (+9 / 9 = 100%)
      {
        attemptId: 'att-1',
        userId: 'stu-1',
        paperId: 'p-1',
        paperTitle: 'AISSEE Mock 1',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'EVALUATED',
        submittedAt: '2026-12-10T10:00:00.000Z',
        evaluation: {
          evaluationRevision: 2,
          isCurrent: true,
          evaluatedAt: '2026-12-10T11:00:00.000Z',
          items: [
            {
              subjectId: 'subj-math',
              subjectSlug: 'mathematics',
              subjectName: 'Mathematics',
              displayOrder: 1,
              status: 'correct',
              marksAwarded: 3,
              maxMarks: 3,
            },
            {
              subjectId: 'subj-math',
              subjectSlug: 'mathematics',
              subjectName: 'Mathematics',
              displayOrder: 1,
              status: 'incorrect',
              marksAwarded: 0,
              maxMarks: 3,
            },
            {
              subjectId: 'subj-math',
              subjectSlug: 'mathematics',
              subjectName: 'Mathematics',
              displayOrder: 1,
              status: 'incorrect',
              marksAwarded: 0,
              maxMarks: 3,
            },
            {
              subjectId: 'subj-intel',
              subjectSlug: 'intelligence',
              subjectName: 'Intelligence',
              displayOrder: 2,
              status: 'correct',
              marksAwarded: 3,
              maxMarks: 3,
            },
            {
              subjectId: 'subj-intel',
              subjectSlug: 'intelligence',
              subjectName: 'Intelligence',
              displayOrder: 2,
              status: 'correct',
              marksAwarded: 3,
              maxMarks: 3,
            },
            {
              subjectId: 'subj-intel',
              subjectSlug: 'intelligence',
              subjectName: 'Intelligence',
              displayOrder: 2,
              status: 'correct',
              marksAwarded: 3,
              maxMarks: 3,
            },
          ],
        },
      },
      // Second finalized attempt att-2 (only has Math & Language; GK not present):
      // Math: 1 correct, 1 incorrect, 1 unanswered -> 3/9 marks (33.33%) -> combined Math: 2 attempts, 5 answered, 2/5=40% accuracy => needs_improvement!
      // Intelligence: appeared in only 1 attempt & 3 answered => insufficient_data (NOT marked weak even if low!)
      // Language: appeared in 1 attempt (2 correct => 100%, insufficient_data because < 2 attempts & < 5 answered)
      {
        attemptId: 'att-2',
        userId: 'stu-1',
        paperId: 'p-2',
        paperTitle: 'AISSEE Mock 2',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'EVALUATED',
        submittedAt: '2026-12-12T10:00:00.000Z',
        evaluation: {
          evaluationRevision: 1,
          isCurrent: true,
          evaluatedAt: '2026-12-12T10:00:01.000Z',
          items: [
            {
              subjectId: 'subj-math',
              subjectSlug: 'mathematics',
              subjectName: 'Mathematics',
              displayOrder: 1,
              status: 'correct',
              marksAwarded: 3,
              maxMarks: 3,
            },
            {
              subjectId: 'subj-math',
              subjectSlug: 'mathematics',
              subjectName: 'Mathematics',
              displayOrder: 1,
              status: 'incorrect',
              marksAwarded: 0,
              maxMarks: 3,
            },
            {
              subjectId: 'subj-math',
              subjectSlug: 'mathematics',
              subjectName: 'Mathematics',
              displayOrder: 1,
              status: 'unanswered',
              marksAwarded: 0,
              maxMarks: 3,
            },
            {
              subjectId: 'subj-lang',
              subjectSlug: 'language',
              subjectName: 'Language',
              displayOrder: 3,
              status: 'correct',
              marksAwarded: 2,
              maxMarks: 2,
            },
            {
              subjectId: 'subj-lang',
              subjectSlug: 'language',
              subjectName: 'Language',
              displayOrder: 3,
              status: 'correct',
              marksAwarded: 2,
              maxMarks: 2,
            },
          ],
        },
      },
    ];

    const service = new StudentSubjectAnalyticsService(
      createInMemorySubjectRepo(records),
      () => '2026-12-13T16:00:00.000Z'
    );

    const res = await service.getSubjectAnalytics(makeStudent(), { examSlug: 'aissee' });

    expect(res.totalCompletedAttempts).toBe(2);
    expect(res.subjects.map((s) => s.subjectName)).toEqual([
      'Mathematics',
      'Intelligence',
      'Language',
    ]);

    const math = res.subjects[0]!;
    expect(math.completedAttemptsCount).toBe(2);
    expect(math.totalQuestions).toBe(6);
    expect(math.answeredQuestions).toBe(5);
    expect(math.correctCount).toBe(2);
    expect(math.incorrectCount).toBe(3);
    expect(math.unansweredCount).toBe(1);
    expect(math.marksObtained).toBe(6);
    expect(math.totalMarksAvailable).toBe(18);
    expect(math.accuracyPercentage).toBe(40);
    expect(math.averageScorePercentage).toBe(33.33);
    expect(math.weakSubjectStatus).toBe('needs_improvement');
    expect(math.isWeak).toBe(true);
    expect(math.latestPerformance?.attemptId).toBe('att-2');
    // Same 33.33% score, higher accuracy (50% vs 33.33%) and newer => att-2 is best
    expect(math.bestPerformance?.attemptId).toBe('att-2');

    const intel = res.subjects[1]!;
    expect(intel.completedAttemptsCount).toBe(1);
    expect(intel.weakSubjectStatus).toBe('insufficient_data');
    expect(intel.isWeak).toBe(false);

    const lang = res.subjects[2]!;
    expect(lang.completedAttemptsCount).toBe(1);
    expect(lang.accuracyPercentage).toBe(100);
    expect(lang.weakSubjectStatus).toBe('insufficient_data');

    expect(res.weakSubjects.map((w) => w.subjectId)).toEqual(['subj-math']);

    // Chronological trend ordered oldest -> newest
    expect(res.trend.map((t) => t.attemptId)).toEqual(['att-1', 'att-2']);
    expect(res.trend[0]!.subjects.map((s) => s.subjectId)).toEqual(['subj-math', 'subj-intel']);
    expect(res.trend[1]!.subjects.map((s) => s.subjectId)).toEqual(['subj-math', 'subj-lang']);
  });

  it('bounds chronological trend slice to latest trendLimit attempts and enforces date/class/exam filters', async () => {
    const records: SubjectAnalyticsAttemptInput[] = [
      {
        attemptId: 'att-c6-old',
        userId: 'stu-multi',
        paperId: 'p-1',
        paperTitle: 'Mock Old',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'EVALUATED',
        submittedAt: '2026-12-01T10:00:00.000Z',
        evaluation: {
          evaluationRevision: 1,
          isCurrent: true,
          evaluatedAt: '2026-12-01T10:00:01.000Z',
          items: [
            {
              subjectId: 'subj-math',
              subjectSlug: 'mathematics',
              subjectName: 'Mathematics',
              displayOrder: 1,
              status: 'incorrect',
              marksAwarded: 0,
              maxMarks: 3,
            },
          ],
        },
      },
      {
        attemptId: 'att-c6-mid',
        userId: 'stu-multi',
        paperId: 'p-1',
        paperTitle: 'Mock Mid',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'EVALUATED',
        submittedAt: '2026-12-05T10:00:00.000Z',
        evaluation: {
          evaluationRevision: 1,
          isCurrent: true,
          evaluatedAt: '2026-12-05T10:00:01.000Z',
          items: [
            {
              subjectId: 'subj-math',
              subjectSlug: 'mathematics',
              subjectName: 'Mathematics',
              displayOrder: 1,
              status: 'correct',
              marksAwarded: 3,
              maxMarks: 3,
            },
          ],
        },
      },
      {
        attemptId: 'att-c6-new',
        userId: 'stu-multi',
        paperId: 'p-1',
        paperTitle: 'Mock New',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        status: 'EVALUATED',
        submittedAt: '2026-12-10T10:00:00.000Z',
        evaluation: {
          evaluationRevision: 1,
          isCurrent: true,
          evaluatedAt: '2026-12-10T10:00:01.000Z',
          items: [
            {
              subjectId: 'subj-math',
              subjectSlug: 'mathematics',
              subjectName: 'Mathematics',
              displayOrder: 1,
              status: 'correct',
              marksAwarded: 3,
              maxMarks: 3,
            },
          ],
        },
      },
    ];

    const service = new StudentSubjectAnalyticsService(createInMemorySubjectRepo(records));

    const bounded = await service.getSubjectAnalytics(
      makeStudent({ id: 'stu-multi', targetClass: 6 }),
      {
        fromDate: '2026-12-02',
        toDate: '2026-12-11',
        trendLimit: 1,
      }
    );
    expect(bounded.totalCompletedAttempts).toBe(2);
    expect(bounded.populationScope).toEqual({
      allFilteredAttemptsSummarized: 2,
      recentAttemptsShownInTrend: 1,
      trendLimit: 1,
      isTrendTruncated: true,
    });
    expect(bounded.trend.map((t) => t.attemptId)).toEqual(['att-c6-new']);

    // Unattributed legacy bucket must never raise a false weak-subject curriculum alert
    expect(
      evaluateWeakSubjectStatus({
        subjectId: 'legacy:unattributed',
        completedAttemptsCount: 5,
        totalQuestions: 20,
        answeredQuestions: 20,
        accuracyPercentage: 20,
        averageScorePercentage: 20,
      })
    ).toEqual({
      status: 'insufficient_data',
      isWeak: false,
      reason: null,
    });

    // Validation & isolation rejections
    await expect(
      service.getSubjectAnalytics(makeStudent({ targetClass: 6 }), { targetClass: 9 })
    ).rejects.toThrow(StudentAuthForbiddenError);

    await expect(
      service.getSubjectAnalytics(makeStudent(), {
        fromDate: '2026-12-15',
        toDate: '2026-12-01',
      })
    ).rejects.toThrow(InvalidStudentSubjectAnalyticsFilterError);

    await expect(
      service.getSubjectAnalytics(makeStudent(), { trendLimit: 500 })
    ).rejects.toThrow(InvalidStudentSubjectAnalyticsFilterError);
  });
});
