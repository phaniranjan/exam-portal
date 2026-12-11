import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

import {
  AttemptNotEvaluatedError,
  StudentResultsService,
  type PersistedEvaluatedAttemptRecord,
  type StudentResultsRepository,
} from '@/src/application/services/studentResultsService';
import {
  AttemptNotFoundError,
} from '@/src/application/services/attemptSubmissionService';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';
import { AttemptOwnershipError } from '@/src/domain/attempts';
import type { EvaluatedAttemptReview } from '@/src/application/dto/exam';
import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';

function makeStudent(overrides: Partial<StudentPrincipalDto> = {}): StudentPrincipalDto {
  return {
    id: 'stu-1',
    accountType: 'student',
    displayName: 'Aarav',
    targetClass: 6,
    accountStatus: 'active',
    roles: ['student'],
    ...overrides,
  };
}

function makeFixtures(): {
  records: PersistedEvaluatedAttemptRecord[];
  reviews: Map<string, EvaluatedAttemptReview>;
} {
  const records: PersistedEvaluatedAttemptRecord[] = [
    {
      attemptId: 'att-newer',
      userId: 'stu-1',
      paperId: 'paper-c6',
      paperTitle: 'AISSEE 2024 Class 6 Model',
      paperYear: 2024,
      targetClass: 6,
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE Sainik School',
      status: 'EVALUATED',
      submissionReason: 'USER_SUBMITTED',
      startedAt: '2026-12-11T16:00:00.000Z',
      submittedAt: '2026-12-11T16:18:20.000Z',
      evaluatedAt: '2026-12-11T16:18:21.000Z',
      evaluationId: 'eval-2',
      evaluationRevision: 1,
      evaluationReason: 'INITIAL_SUBMISSION',
      scoringAlgorithmVersion: 'assessment-v1',
      totalScore: 9,
      rawScore: 9,
      maxScore: 12,
      percentage: 75,
      accuracy: 75,
      correctCount: 3,
      incorrectCount: 1,
      unansweredCount: 0,
      sectionBreakdown: [
        {
          section: 'Mathematics',
          totalQuestions: 2,
          correctCount: 2,
          incorrectCount: 0,
          unansweredCount: 0,
          rawScore: 6,
          maxScore: 6,
          percentage: 100,
          accuracy: 100,
        },
        {
          section: 'Intelligence',
          totalQuestions: 2,
          correctCount: 1,
          incorrectCount: 1,
          unansweredCount: 0,
          rawScore: 3,
          maxScore: 6,
          percentage: 50,
          accuracy: 50,
        },
      ],
    },
    {
      attemptId: 'att-older',
      userId: 'stu-1',
      paperId: 'paper-c6',
      paperTitle: 'AISSEE 2024 Class 6 Model',
      paperYear: 2024,
      targetClass: 6,
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE Sainik School',
      status: 'EVALUATED',
      submissionReason: 'TIME_EXPIRED',
      startedAt: '2026-12-10T10:00:00.000Z',
      submittedAt: '2026-12-10T10:25:00.000Z',
      evaluatedAt: '2026-12-10T10:25:01.000Z',
      evaluationId: 'eval-1',
      evaluationRevision: 1,
      evaluationReason: 'INITIAL_SUBMISSION',
      scoringAlgorithmVersion: 'assessment-v1',
      totalScore: 6,
      rawScore: 6,
      maxScore: 12,
      percentage: 50,
      accuracy: 66.67,
      correctCount: 2,
      incorrectCount: 1,
      unansweredCount: 1,
      sectionBreakdown: [],
    },
    {
      attemptId: 'att-other-student',
      userId: 'stu-OTHER',
      paperId: 'paper-c6',
      paperTitle: 'AISSEE 2024 Class 6 Model',
      paperYear: 2024,
      targetClass: 6,
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE Sainik School',
      status: 'EVALUATED',
      submissionReason: 'USER_SUBMITTED',
      startedAt: '2026-12-11T12:00:00.000Z',
      submittedAt: '2026-12-11T12:15:00.000Z',
      evaluatedAt: '2026-12-11T12:15:01.000Z',
      evaluationId: 'eval-other',
      evaluationRevision: 1,
      evaluationReason: 'INITIAL_SUBMISSION',
      scoringAlgorithmVersion: 'assessment-v1',
      totalScore: 12,
      rawScore: 12,
      maxScore: 12,
      percentage: 100,
      accuracy: 100,
      correctCount: 4,
      incorrectCount: 0,
      unansweredCount: 0,
      sectionBreakdown: [],
    },
    {
      attemptId: 'att-in-progress',
      userId: 'stu-1',
      paperId: 'paper-c6',
      paperTitle: 'AISSEE 2024 Class 6 Model',
      paperYear: 2024,
      targetClass: 6,
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE Sainik School',
      status: 'IN_PROGRESS',
      submissionReason: null,
      startedAt: '2026-12-11T17:00:00.000Z',
      submittedAt: null,
      evaluatedAt: null,
      evaluationId: null,
      evaluationRevision: null,
      evaluationReason: null,
      scoringAlgorithmVersion: null,
      totalScore: null,
      rawScore: null,
      maxScore: null,
      percentage: null,
      accuracy: null,
      correctCount: null,
      incorrectCount: null,
      unansweredCount: null,
      sectionBreakdown: [],
    },
  ];

  const reviews = new Map<string, EvaluatedAttemptReview>();
  reviews.set('att-newer', {
    attemptId: 'att-newer',
    paperId: 'paper-c6',
    score: 9,
    maxScore: 12,
    percentage: 75,
    correctCount: 3,
    incorrectCount: 1,
    unansweredCount: 0,
    timeTakenSeconds: 1100,
    answerKey: [
      {
        questionId: 'q-1',
        questionNumber: 1,
        section: 'Mathematics',
        questionText: 'What is 1/2 + 1/4?',
        userOption: 'A',
        correctOption: 'A',
        isCorrect: true,
        marks: 3,
        explanation: '3/4',
      },
    ],
  });

  return { records, reviews };
}

describe('Phase 2.5 StudentResultsService (TDD)', () => {
  it('returns persisted evaluated results history with analytics summary and isolates other students/in-progress attempts', async () => {
    const { records, reviews } = makeFixtures();
    const repo: StudentResultsRepository = {
      async listEvaluatedAttemptsForStudent(studentUserId) {
        return records.filter(
          (r) => r.userId === studentUserId && r.status === 'EVALUATED' && r.evaluationId !== null
        );
      },
      async findAttemptResultRecord(attemptId) {
        return records.find((r) => r.attemptId === attemptId) ?? null;
      },
      async listEvaluatedAttemptsForStudentPaper(studentUserId, paperId) {
        return records.filter(
          (r) => r.userId === studentUserId && r.paperId === paperId && r.status === 'EVALUATED'
        );
      },
      async getCurrentEvaluationReviewForUser(attemptId) {
        return reviews.get(attemptId) ?? null;
      },
    };

    const service = new StudentResultsService(repo);
    const history = await service.getResultsHistory(makeStudent());

    expect(history.attempts.map((a) => a.attemptId)).toEqual(['att-newer', 'att-older']);
    expect(history.attempts[0]?.timeTakenSeconds).toBe(1100);
    expect(history.attempts[0]?.accuracy).toBe(75);
    expect(history.attempts[0]?.percentageDeltaFromPrevious).toBe(25);
    expect(history.summary.totalEvaluatedAttempts).toBe(2);
    expect(history.summary.averagePercentage).toBe(62.5);
    expect(history.summary.bestPercentage).toBe(75);
    expect(JSON.stringify(history)).not.toContain('att-other-student');
    expect(JSON.stringify(history)).not.toContain('att-in-progress');
    expect(JSON.stringify(history)).not.toContain('correctOption');

    // Exam filter works
    const filteredEmpty = await service.getResultsHistory(makeStudent(), { examSlug: 'jnvst' });
    expect(filteredEmpty.attempts).toHaveLength(0);
    expect(filteredEmpty.summary.totalEvaluatedAttempts).toBe(0);
  });

  it('returns persisted attempt result detail with section breakdown, historical comparison, and existing evaluation answer review', async () => {
    const { records, reviews } = makeFixtures();
    const getReviewSpy = vi.fn(async (attemptId: string) => reviews.get(attemptId) ?? null);
    const repo: StudentResultsRepository = {
      async listEvaluatedAttemptsForStudent() {
        return [];
      },
      async findAttemptResultRecord(attemptId) {
        return records.find((r) => r.attemptId === attemptId) ?? null;
      },
      async listEvaluatedAttemptsForStudentPaper(studentUserId, paperId) {
        return records.filter(
          (r) => r.userId === studentUserId && r.paperId === paperId && r.status === 'EVALUATED'
        );
      },
      getCurrentEvaluationReviewForUser: getReviewSpy,
    };

    const service = new StudentResultsService(repo);
    const detail = await service.getAttemptResultDetail(makeStudent(), 'att-newer');

    expect(getReviewSpy).toHaveBeenCalledWith('att-newer', 'stu-1');
    expect(detail.totalScore).toBe(9);
    expect(detail.accuracy).toBe(75);
    expect(detail.sectionBreakdown).toHaveLength(2);
    expect(detail.historicalComparison.attemptNumber).toBe(2);
    expect(detail.historicalComparison.totalAttemptsOnPaper).toBe(2);
    expect(detail.historicalComparison.percentageDelta).toBe(25);
    expect(detail.historicalComparison.previousScore).toBe(6);
    expect(detail.answerReviewAvailable).toBe(true);
    expect(detail.answerReview).toHaveLength(1);
    expect(detail.answerReview[0]?.correctOption).toBe('A');
  });

  it('rejects cross-student, missing, unevaluated, and inactive student result access without touching evaluation review', async () => {
    const { records, reviews } = makeFixtures();
    const getReviewSpy = vi.fn(async (attemptId: string) => reviews.get(attemptId) ?? null);
    const repo: StudentResultsRepository = {
      async listEvaluatedAttemptsForStudent() {
        return [];
      },
      async findAttemptResultRecord(attemptId) {
        return records.find((r) => r.attemptId === attemptId) ?? null;
      },
      async listEvaluatedAttemptsForStudentPaper() {
        return [];
      },
      getCurrentEvaluationReviewForUser: getReviewSpy,
    };

    const service = new StudentResultsService(repo);

    await expect(
      service.getAttemptResultDetail(makeStudent(), 'att-other-student')
    ).rejects.toThrow(AttemptOwnershipError);
    await expect(
      service.getAttemptResultDetail(makeStudent(), 'att-missing')
    ).rejects.toThrow(AttemptNotFoundError);
    await expect(
      service.getAttemptResultDetail(makeStudent(), 'att-in-progress')
    ).rejects.toThrow(AttemptNotEvaluatedError);
    await expect(
      service.getAttemptResultDetail(makeStudent({ accountStatus: 'deactivated' }), 'att-newer')
    ).rejects.toThrow(StudentAuthForbiddenError);
    expect(getReviewSpy).not.toHaveBeenCalled();
  });
});
