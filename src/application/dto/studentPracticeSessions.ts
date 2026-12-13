export type PracticeSessionStatus = 'IN_PROGRESS' | 'SUBMITTED' | 'EVALUATED';

export type PracticeSubmissionReason = 'USER_SUBMITTED' | 'TIME_EXPIRED';

export interface PublicPracticeQuestionDto {
  readonly id: string;
  readonly questionVersionId: string;
  readonly questionNumber: number;
  readonly sectionName: string;
  readonly questionText: string;
  readonly diagramUrl: string | null;
  readonly options: Readonly<Record<string, string>>;
  readonly marks: number;
}

export interface PracticeSessionStartDto {
  readonly resumed: boolean;
  readonly sessionId: string;
  readonly examSlug: string;
  readonly examName: string;
  readonly targetClass: 6 | 9;
  readonly subjectId: string;
  readonly subjectSlug: string;
  readonly subjectName: string;
  readonly status: PracticeSessionStatus;
  readonly questionCount: number;
  readonly durationMinutes: number;
  readonly startedAt: string;
  readonly expiresAt: string;
  readonly serverTime: string;
  readonly activeSessionToken: string;
  readonly questionOrder: readonly string[];
  readonly questionOptionOrders: Readonly<Record<string, readonly string[]>>;
  readonly responses: Readonly<Record<string, string>>;
  readonly lastSyncVersion: number;
  readonly maxScore: number;
}

export interface PracticeSessionSyncResultDto {
  readonly sessionId: string;
  readonly lastSyncVersion: number;
  readonly syncedAt: string;
  readonly expiresAt: string;
}

export interface PracticeSessionEvaluatedItemDto {
  readonly questionId: string;
  readonly questionVersionId: string;
  readonly questionNumber: number;
  readonly sectionName: string;
  readonly questionText: string;
  readonly diagramUrl: string | null;
  readonly options: Readonly<Record<string, string>>;
  readonly displayedOptionOrder: readonly string[];
  readonly selectedOption: string | null;
  readonly correctOption: string;
  readonly status: 'correct' | 'incorrect' | 'unanswered';
  readonly isCorrect: boolean;
  readonly marksAwarded: number;
  readonly maxMarks: number;
  readonly explanation: string | null;
}

export interface PracticeSessionEvaluatedReviewDto {
  readonly status: 'EVALUATED';
  readonly sessionId: string;
  readonly examSlug: string;
  readonly examName: string;
  readonly targetClass: 6 | 9;
  readonly subjectId: string;
  readonly subjectSlug: string;
  readonly subjectName: string;
  readonly submissionReason: PracticeSubmissionReason;
  readonly startedAt: string;
  readonly submittedAt: string;
  readonly evaluatedAt: string;
  readonly timeTakenSeconds: number;
  readonly score: number;
  readonly rawScore: number;
  readonly maxScore: number;
  readonly percentage: number;
  readonly accuracy: number;
  readonly correctCount: number;
  readonly incorrectCount: number;
  readonly unansweredCount: number;
  readonly items: readonly PracticeSessionEvaluatedItemDto[];
}

export interface PracticeSessionBundleDto {
  readonly sessionId: string;
  readonly examSlug: string;
  readonly examName: string;
  readonly targetClass: 6 | 9;
  readonly subjectId: string;
  readonly subjectSlug: string;
  readonly subjectName: string;
  readonly status: PracticeSessionStatus;
  readonly questionCount: number;
  readonly durationMinutes: number;
  readonly startedAt: string;
  readonly expiresAt: string;
  readonly serverTime: string;
  readonly activeSessionToken: string | null;
  readonly questionOrder: readonly string[];
  readonly questionOptionOrders: Readonly<Record<string, readonly string[]>>;
  readonly responses: Readonly<Record<string, string>>;
  readonly lastSyncVersion: number;
  readonly maxScore: number;
  readonly questions: readonly PublicPracticeQuestionDto[];
  readonly review: PracticeSessionEvaluatedReviewDto | null;
}

export interface SubjectPracticePrioritySummaryRecord {
  readonly subjectId: string;
  readonly completedSessions: number;
  readonly totalQuestions: number;
  readonly answeredQuestions: number;
  readonly correctAnswers: number;
  readonly incorrectAnswers: number;
  readonly averagePercentage: number;
  readonly bestPercentage: number;
  readonly latestEvaluatedAt: string | null;
}
