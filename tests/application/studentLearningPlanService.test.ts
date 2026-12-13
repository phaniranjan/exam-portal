import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';
import type { StudentSubjectAnalyticsDto } from '@/src/application/dto/studentSubjectAnalytics';
import {
  buildStudentLearningPlanPriorities,
  InvalidLearningPlanRequestError,
  LearningPlanExamClassMismatchError,
  LearningPlanUnsupportedExamError,
  StudentLearningPlanService,
  type CurriculumSubjectCandidateSummary,
  type LearningPlanExamRecord,
  type LearningPlanPaperActionRecord,
  type StudentLearningPlanRepository,
} from '@/src/application/services/studentLearningPlanService';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';
import { WEAK_SUBJECT_THRESHOLDS } from '@/src/application/services/studentSubjectAnalyticsService';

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

function makeSubjectAnalyticsDto(
  subjects: StudentSubjectAnalyticsDto['subjects']
): StudentSubjectAnalyticsDto {
  const weakSubjects = subjects
    .filter((s) => s.isWeak)
    .map((s) => ({
      subjectId: s.subjectId,
      subjectSlug: s.subjectSlug,
      subjectName: s.subjectName,
      accuracyPercentage: s.accuracyPercentage,
      averageScorePercentage: s.averageScorePercentage,
      completedAttemptsCount: s.completedAttemptsCount,
      answeredQuestions: s.answeredQuestions,
      reason: 'Below threshold',
    }));

  return {
    serverTime: '2026-12-13T17:15:00.000Z',
    profile: { id: 'stu-1', displayName: 'Aarav Sharma', targetClass: 6 },
    filters: {
      examSlug: 'aissee',
      targetClass: 6,
      fromDate: null,
      toDate: null,
      trendLimit: 20,
    },
    populationScope: {
      allFilteredAttemptsSummarized: subjects.reduce(
        (max, s) => Math.max(max, s.completedAttemptsCount),
        0
      ),
      recentAttemptsShownInTrend: 0,
      trendLimit: 20,
      isTrendTruncated: false,
    },
    thresholds: WEAK_SUBJECT_THRESHOLDS,
    totalCompletedAttempts: subjects.reduce(
      (max, s) => Math.max(max, s.completedAttemptsCount),
      0
    ),
    weakSubjects,
    subjects,
    trend: [],
  };
}

function makeEvaluatedSubject(
  overrides: Partial<StudentSubjectAnalyticsDto['subjects'][number]> & {
    subjectId: string;
    subjectSlug: string;
    subjectName: string;
  }
): StudentSubjectAnalyticsDto['subjects'][number] {
  return {
    displayOrder: 1,
    completedAttemptsCount: 2,
    totalQuestions: 10,
    answeredQuestions: 10,
    correctCount: 7,
    incorrectCount: 3,
    unansweredCount: 0,
    totalMarksAvailable: 20,
    marksObtained: 14,
    accuracyPercentage: 70,
    averageScorePercentage: 70,
    weakSubjectStatus: 'on_track',
    isWeak: false,
    latestPerformance: null,
    bestPerformance: null,
    ...overrides,
  };
}

function makeCurriculum(
  overrides: Partial<CurriculumSubjectCandidateSummary> & {
    subjectId: string;
    subjectSlug: string;
    subjectName: string;
    displayOrder: number;
  }
): CurriculumSubjectCandidateSummary {
  return {
    eligiblePublishedQuestionsCount: 50,
    freshQuestionsCount: 50,
    ...overrides,
  };
}

describe('Phase 3.3.3.1 StudentLearningPlanService (TDD)', () => {
  const aisseeExam: LearningPlanExamRecord = {
    id: 'exam-aissee',
    slug: 'aissee',
    name: 'AISSEE',
    targetClasses: [6, 9],
  };

  const aisseeCurriculum: readonly CurriculumSubjectCandidateSummary[] = [
    makeCurriculum({
      subjectId: 'subj-math',
      subjectSlug: 'mathematics',
      subjectName: 'Mathematics',
      displayOrder: 1,
      eligiblePublishedQuestionsCount: 120,
      freshQuestionsCount: 90,
    }),
    makeCurriculum({
      subjectId: 'subj-intel',
      subjectSlug: 'intelligence',
      subjectName: 'Intelligence',
      displayOrder: 2,
      eligiblePublishedQuestionsCount: 80,
      freshQuestionsCount: 65,
    }),
    makeCurriculum({
      subjectId: 'subj-eng',
      subjectSlug: 'english',
      subjectName: 'English',
      displayOrder: 3,
      eligiblePublishedQuestionsCount: 70,
      freshQuestionsCount: 70,
    }),
    makeCurriculum({
      subjectId: 'subj-gk',
      subjectSlug: 'general-knowledge',
      subjectName: 'General Knowledge',
      displayOrder: 4,
      eligiblePublishedQuestionsCount: 0,
      freshQuestionsCount: 0,
    }),
  ];

  it('1-3: covers untouched subjects, zero completed attempts, and active curriculum isolation', () => {
    const emptyPlan = buildStudentLearningPlanPriorities({
      student: makeStudent(),
      exam: aisseeExam,
      targetClass: 6,
      curriculumSubjects: aisseeCurriculum,
      subjectAnalytics: makeSubjectAnalyticsDto([]),
      paperActions: [
        {
          subjectId: 'subj-math',
          paperId: 'mock-1',
          paperTitle: 'AISSEE Class 6 Mock 1',
          paperOrigin: 'GENERATED_MOCK',
          subjectQuestionCount: 25,
          totalQuestionCount: 125,
          durationMinutes: 150,
        },
      ],
      nowIso: '2026-12-13T17:15:00.000Z',
    });

    expect(emptyPlan.subjects).toHaveLength(4);
    expect(emptyPlan.summary).toEqual({
      totalSubjects: 4,
      needsAttentionCount: 0,
      insufficientDataCount: 4,
      onTrackCount: 0,
      untouchedSubjectsCount: 4,
    });
    for (const subj of emptyPlan.subjects) {
      expect(subj.status).toBe('INSUFFICIENT_DATA');
      expect(subj.recommendationCode).toBe('NO_BASELINE');
      expect(subj.recommendationLabel).toBe('No baseline yet');
      expect(subj.hasBaseline).toBe(false);
      expect(subj.evidence).toBeNull();
    }
    expect(
      emptyPlan.subjects.find((s) => s.subjectSlug === 'mathematics')?.recommendedPaperActions
    ).toHaveLength(1);
    expect(
      emptyPlan.subjects.find((s) => s.subjectSlug === 'general-knowledge')?.recommendedPaperActions
    ).toEqual([]);

    const mixedPlan = buildStudentLearningPlanPriorities({
      student: makeStudent(),
      exam: aisseeExam,
      targetClass: 6,
      curriculumSubjects: aisseeCurriculum,
      subjectAnalytics: makeSubjectAnalyticsDto([
        makeEvaluatedSubject({
          subjectId: 'subj-math',
          subjectSlug: 'mathematics',
          subjectName: 'Mathematics',
          displayOrder: 1,
          completedAttemptsCount: 2,
          answeredQuestions: 10,
          accuracyPercentage: 45,
          averageScorePercentage: 42,
          weakSubjectStatus: 'needs_improvement',
          isWeak: true,
        }),
        makeEvaluatedSubject({
          subjectId: 'subj-intel',
          subjectSlug: 'intelligence',
          subjectName: 'Intelligence',
          displayOrder: 2,
          completedAttemptsCount: 2,
          answeredQuestions: 10,
          accuracyPercentage: 85,
          averageScorePercentage: 85,
          weakSubjectStatus: 'on_track',
          isWeak: false,
        }),
      ]),
      paperActions: [],
      nowIso: '2026-12-13T17:15:00.000Z',
    });

    expect(mixedPlan.subjects.map((s) => s.subjectSlug)).toEqual([
      'mathematics',
      'english',
      'general-knowledge',
      'intelligence',
    ]);
    expect(mixedPlan.subjects[0]!.status).toBe('NEEDS_ATTENTION');
    expect(mixedPlan.subjects[0]!.hasBaseline).toBe(true);
    expect(mixedPlan.subjects[1]!.recommendationCode).toBe('NO_BASELINE');
    expect(mixedPlan.subjects[2]!.recommendationCode).toBe('NO_BASELINE');
    expect(mixedPlan.subjects[3]!.status).toBe('ON_TRACK');
  });

  it('4-11: enforces accuracy/score thresholds, boundaries, exact values, zero answered, and missing analytics', () => {
    const boundaryPlan = buildStudentLearningPlanPriorities({
      student: makeStudent(),
      exam: aisseeExam,
      targetClass: 6,
      curriculumSubjects: [
        makeCurriculum({ subjectId: 's-acc', subjectSlug: 's-acc', subjectName: 'Low Acc Only', displayOrder: 1 }),
        makeCurriculum({ subjectId: 's-score', subjectSlug: 's-score', subjectName: 'Low Score Only', displayOrder: 2 }),
        makeCurriculum({ subjectId: 's-both', subjectSlug: 's-both', subjectName: 'Low Both', displayOrder: 3 }),
        makeCurriculum({ subjectId: 's-exact', subjectSlug: 's-exact', subjectName: 'Exact Target', displayOrder: 4 }),
        makeCurriculum({ subjectId: 's-1att', subjectSlug: 's-1att', subjectName: 'One Attempt', displayOrder: 5 }),
        makeCurriculum({ subjectId: 's-4ans', subjectSlug: 's-4ans', subjectName: 'Four Answered', displayOrder: 6 }),
        makeCurriculum({ subjectId: 's-0ans', subjectSlug: 's-0ans', subjectName: 'Zero Answered', displayOrder: 7 }),
        makeCurriculum({ subjectId: 's-miss', subjectSlug: 's-miss', subjectName: 'No Analytics Row', displayOrder: 8 }),
      ],
      subjectAnalytics: makeSubjectAnalyticsDto([
        makeEvaluatedSubject({
          subjectId: 's-acc',
          subjectSlug: 's-acc',
          subjectName: 'Low Acc Only',
          completedAttemptsCount: 2,
          answeredQuestions: 5,
          accuracyPercentage: 59.99,
          averageScorePercentage: 60,
          weakSubjectStatus: 'needs_improvement',
          isWeak: true,
        }),
        makeEvaluatedSubject({
          subjectId: 's-score',
          subjectSlug: 's-score',
          subjectName: 'Low Score Only',
          completedAttemptsCount: 2,
          answeredQuestions: 5,
          accuracyPercentage: 65,
          averageScorePercentage: 49.99,
          weakSubjectStatus: 'needs_improvement',
          isWeak: true,
        }),
        makeEvaluatedSubject({
          subjectId: 's-both',
          subjectSlug: 's-both',
          subjectName: 'Low Both',
          completedAttemptsCount: 3,
          answeredQuestions: 15,
          accuracyPercentage: 40,
          averageScorePercentage: 35,
          weakSubjectStatus: 'needs_improvement',
          isWeak: true,
        }),
        makeEvaluatedSubject({
          subjectId: 's-exact',
          subjectSlug: 's-exact',
          subjectName: 'Exact Target',
          completedAttemptsCount: 2,
          answeredQuestions: 5,
          accuracyPercentage: 60,
          averageScorePercentage: 50,
          weakSubjectStatus: 'on_track',
          isWeak: false,
        }),
        makeEvaluatedSubject({
          subjectId: 's-1att',
          subjectSlug: 's-1att',
          subjectName: 'One Attempt',
          completedAttemptsCount: 1,
          answeredQuestions: 10,
          accuracyPercentage: 10,
          averageScorePercentage: 10,
          weakSubjectStatus: 'insufficient_data',
          isWeak: false,
        }),
        makeEvaluatedSubject({
          subjectId: 's-4ans',
          subjectSlug: 's-4ans',
          subjectName: 'Four Answered',
          completedAttemptsCount: 2,
          answeredQuestions: 4,
          accuracyPercentage: 25,
          averageScorePercentage: 10,
          weakSubjectStatus: 'insufficient_data',
          isWeak: false,
        }),
        makeEvaluatedSubject({
          subjectId: 's-0ans',
          subjectSlug: 's-0ans',
          subjectName: 'Zero Answered',
          completedAttemptsCount: 2,
          answeredQuestions: 0,
          accuracyPercentage: 0,
          averageScorePercentage: 0,
          weakSubjectStatus: 'insufficient_data',
          isWeak: false,
        }),
      ]),
      paperActions: [],
      nowIso: '2026-12-13T17:15:00.000Z',
    });

    const bySlug = new Map(boundaryPlan.subjects.map((s) => [s.subjectSlug, s]));

    expect(bySlug.get('s-acc')!.status).toBe('NEEDS_ATTENTION');
    expect(bySlug.get('s-acc')!.reason).toMatch(/accuracy/i);

    expect(bySlug.get('s-score')!.status).toBe('NEEDS_ATTENTION');
    expect(bySlug.get('s-score')!.reason).toMatch(/score/i);

    expect(bySlug.get('s-both')!.status).toBe('NEEDS_ATTENTION');
    expect(bySlug.get('s-both')!.reason).toMatch(/accuracy.*score/i);

    expect(bySlug.get('s-exact')!.status).toBe('ON_TRACK');
    expect(bySlug.get('s-exact')!.recommendationCode).toBe('ON_TRACK');
    expect(bySlug.get('s-exact')!.hasBaseline).toBe(true);

    expect(bySlug.get('s-1att')!.status).toBe('INSUFFICIENT_DATA');
    expect(bySlug.get('s-1att')!.recommendationCode).toBe('INSUFFICIENT_EVIDENCE');
    expect(bySlug.get('s-1att')!.evidence?.answeredQuestions).toBe(10);

    expect(bySlug.get('s-4ans')!.status).toBe('INSUFFICIENT_DATA');
    expect(bySlug.get('s-4ans')!.recommendationCode).toBe('INSUFFICIENT_EVIDENCE');

    expect(bySlug.get('s-0ans')!.status).toBe('INSUFFICIENT_DATA');
    expect(bySlug.get('s-0ans')!.evidence?.accuracyPercentage).toBe(0);

    expect(bySlug.get('s-miss')!.status).toBe('INSUFFICIENT_DATA');
    expect(bySlug.get('s-miss')!.recommendationCode).toBe('NO_BASELINE');
    expect(bySlug.get('s-miss')!.evidence).toBeNull();
  });

  it('12-18: excludes legacy:unattributed, enforces stable tie-breaking, freshness bounds, and paper actions', () => {
    const plan = buildStudentLearningPlanPriorities({
      student: makeStudent(),
      exam: aisseeExam,
      targetClass: 6,
      curriculumSubjects: [
        makeCurriculum({
          subjectId: 'subj-a',
          subjectSlug: 'beta-math',
          subjectName: 'Beta Math',
          displayOrder: 2,
          eligiblePublishedQuestionsCount: 10,
          freshQuestionsCount: 25,
        }),
        makeCurriculum({
          subjectId: 'subj-b',
          subjectSlug: 'alpha-math',
          subjectName: 'Alpha Math',
          displayOrder: 1,
          eligiblePublishedQuestionsCount: 20,
          freshQuestionsCount: -3,
        }),
        makeCurriculum({
          subjectId: 'subj-empty',
          subjectSlug: 'zero-supply',
          subjectName: 'Zero Supply',
          displayOrder: 3,
          eligiblePublishedQuestionsCount: 0,
          freshQuestionsCount: 0,
        }),
      ],
      subjectAnalytics: makeSubjectAnalyticsDto([
        makeEvaluatedSubject({
          subjectId: 'legacy:unattributed',
          subjectSlug: 'legacy-unattributed',
          subjectName: 'Legacy / Unattributed Subject',
          displayOrder: 9999,
          completedAttemptsCount: 4,
          answeredQuestions: 20,
          accuracyPercentage: 10,
          averageScorePercentage: 10,
          weakSubjectStatus: 'insufficient_data',
          isWeak: false,
        }),
        makeEvaluatedSubject({
          subjectId: 'subj-a',
          subjectSlug: 'beta-math',
          subjectName: 'Beta Math',
          displayOrder: 2,
          completedAttemptsCount: 2,
          answeredQuestions: 10,
          accuracyPercentage: 50,
          averageScorePercentage: 50,
          weakSubjectStatus: 'needs_improvement',
          isWeak: true,
        }),
        makeEvaluatedSubject({
          subjectId: 'subj-b',
          subjectSlug: 'alpha-math',
          subjectName: 'Alpha Math',
          displayOrder: 1,
          completedAttemptsCount: 2,
          answeredQuestions: 10,
          accuracyPercentage: 50,
          averageScorePercentage: 50,
          weakSubjectStatus: 'needs_improvement',
          isWeak: true,
        }),
      ]),
      paperActions: [
        {
          subjectId: 'subj-b',
          paperId: 'mock-1',
          paperTitle: 'AISSEE Mock 1',
          paperOrigin: 'GENERATED_MOCK',
          subjectQuestionCount: 15,
          totalQuestionCount: 50,
          durationMinutes: 90,
        },
        {
          subjectId: 'subj-b',
          paperId: 'hist-1',
          paperTitle: 'AISSEE 2024 Official Paper',
          paperOrigin: 'HISTORICAL_OFFICIAL',
          subjectQuestionCount: 10,
          totalQuestionCount: 50,
          durationMinutes: 150,
        },
        {
          subjectId: 'subj-empty',
          paperId: 'stale-paper',
          paperTitle: 'Zero Supply Paper',
          paperOrigin: 'HISTORICAL_OFFICIAL',
          subjectQuestionCount: 0,
          totalQuestionCount: 10,
          durationMinutes: 60,
        },
      ],
      nowIso: '2026-12-13T17:15:00.000Z',
    });

    expect(plan.populationScope.excludedLegacyUnattributedSubjects).toBe(true);
    expect(plan.populationScope.excludedLegacySubjectsCount).toBe(1);
    expect(plan.subjects.some((s) => s.subjectId === 'legacy:unattributed')).toBe(false);

    expect(plan.subjects.map((s) => s.subjectSlug)).toEqual([
      'alpha-math',
      'beta-math',
      'zero-supply',
    ]);
    expect(plan.subjects[0]!.priorityRank).toBe(1);
    expect(plan.subjects[1]!.priorityRank).toBe(2);
    expect(plan.subjects[2]!.priorityRank).toBe(3);

    expect(plan.subjects[0]!.availability).toEqual({
      eligiblePublishedQuestionsCount: 20,
      freshQuestionsCount: 0,
    });
    expect(plan.subjects[1]!.availability).toEqual({
      eligiblePublishedQuestionsCount: 10,
      freshQuestionsCount: 10,
    });

    expect(plan.subjects[0]!.recommendedPaperActions).toEqual([
      {
        paperId: 'mock-1',
        title: 'AISSEE Mock 1',
        paperOrigin: 'GENERATED_MOCK',
        actionType: 'START_MOCK',
        href: '/mocks/mock-1',
        subjectQuestionCount: 15,
        totalQuestionCount: 50,
        durationMinutes: 90,
      },
      {
        paperId: 'hist-1',
        title: 'AISSEE 2024 Official Paper',
        paperOrigin: 'HISTORICAL_OFFICIAL',
        actionType: 'PRACTICE_PAPER',
        href: '/practice/hist-1',
        subjectQuestionCount: 10,
        totalQuestionCount: 50,
        durationMinutes: 150,
      },
    ]);
    expect(plan.subjects[1]!.recommendedPaperActions).toEqual([]);
    expect(plan.subjects[2]!.recommendedPaperActions).toEqual([]);
  });

  it('rejects missing examSlug, unsupported exam, class mismatch, and non-student callers', async () => {
    const repo: StudentLearningPlanRepository = {
      getExamBySlug: vi.fn(async (slug) =>
        slug === 'jnvst-9-only'
          ? { id: 'exam-j9', slug: 'jnvst-9-only', name: 'JNVST 9', targetClasses: [9] }
          : null
      ),
      listActiveCurriculumSubjectAvailability: vi.fn(async () => []),
      listPublishedPaperActions: vi.fn(
        async (): Promise<readonly LearningPlanPaperActionRecord[]> => []
      ),
    };
    const analyticsService = {
      getSubjectAnalytics: vi.fn(async () => makeSubjectAnalyticsDto([])),
    };
    const service = new StudentLearningPlanService(repo, analyticsService);

    await expect(service.getLearningPriorities(makeStudent(), { examSlug: '' })).rejects.toThrow(
      InvalidLearningPlanRequestError
    );
    await expect(
      service.getLearningPriorities(makeStudent(), { examSlug: 'bad slug!' })
    ).rejects.toThrow(InvalidLearningPlanRequestError);
    await expect(
      service.getLearningPriorities(makeStudent(), { examSlug: 'unknown-exam' })
    ).rejects.toThrow(LearningPlanUnsupportedExamError);
    await expect(
      service.getLearningPriorities(makeStudent({ targetClass: 6 }), { examSlug: 'jnvst-9-only' })
    ).rejects.toThrow(LearningPlanExamClassMismatchError);
    await expect(
      service.getLearningPriorities(makeStudent({ targetClass: 6 }), {
        examSlug: 'jnvst-9-only',
        targetClass: 9,
      })
    ).rejects.toThrow(StudentAuthForbiddenError);
    await expect(
      service.getLearningPriorities(makeStudent({ accountStatus: 'suspended' }), {
        examSlug: 'aissee',
      })
    ).rejects.toThrow(StudentAuthForbiddenError);
  });

  it('merges completed practice session aggregates into learning plan priorities without altering mock analytics', async () => {
    const updatedPlan = buildStudentLearningPlanPriorities({
      student: makeStudent(),
      exam: aisseeExam,
      targetClass: 6,
      curriculumSubjects: [
        makeCurriculum({
          subjectId: 'subj-math',
          subjectSlug: 'mathematics',
          subjectName: 'Mathematics',
          displayOrder: 1,
          eligiblePublishedQuestionsCount: 20,
          freshQuestionsCount: 10,
        }),
        makeCurriculum({
          subjectId: 'subj-gk',
          subjectSlug: 'general-knowledge',
          subjectName: 'General Knowledge',
          displayOrder: 2,
          eligiblePublishedQuestionsCount: 15,
          freshQuestionsCount: 5,
        }),
      ],
      subjectAnalytics: makeSubjectAnalyticsDto([]),
      paperActions: [],
      practiceSummaries: [
        {
          subjectId: 'subj-math',
          completedSessionsCount: 2,
          answeredQuestions: 10,
          correctCount: 9,
          incorrectCount: 1,
          unansweredCount: 0,
          marksObtained: 27,
          totalMarksAvailable: 30,
          scorePercentageSum: 180,
        },
        {
          subjectId: 'subj-gk',
          completedSessionsCount: 2,
          answeredQuestions: 10,
          correctCount: 3,
          incorrectCount: 7,
          unansweredCount: 0,
          marksObtained: 9,
          totalMarksAvailable: 30,
          scorePercentageSum: 60,
        },
      ],
      nowIso: '2026-12-13T18:45:00.000Z',
    });

    expect(updatedPlan.summary.untouchedSubjectsCount).toBe(0);
    expect(updatedPlan.summary.needsAttentionCount).toBe(1);
    expect(updatedPlan.summary.onTrackCount).toBe(1);

    // GK (30% accuracy) is ranked #1 NEEDS_ATTENTION above Math (90% accuracy ON_TRACK)
    expect(updatedPlan.subjects[0]!.subjectSlug).toBe('general-knowledge');
    expect(updatedPlan.subjects[0]!.status).toBe('NEEDS_ATTENTION');
    expect(updatedPlan.subjects[0]!.evidence).toEqual({
      completedAttempts: 2,
      answeredQuestions: 10,
      accuracyPercentage: 30,
      scorePercentage: 30,
    });
    expect(updatedPlan.subjects[0]!.availability.freshQuestionsCount).toBe(5);

    expect(updatedPlan.subjects[1]!.subjectSlug).toBe('mathematics');
    expect(updatedPlan.subjects[1]!.status).toBe('ON_TRACK');
    expect(updatedPlan.subjects[1]!.evidence?.accuracyPercentage).toBe(90);
  });
});
