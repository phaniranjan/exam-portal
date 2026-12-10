/**
 * Canonical option identifier (for example `'A' | 'B' | 'C' | 'D'` or a stable option UUID).
 * Correctness is always evaluated against canonical IDs, never display position.
 */
export type CanonicalOptionId = string;

export interface AssessmentOption {
  readonly id: CanonicalOptionId;
  readonly content: string;
}

/**
 * Student-safe assessment question representation containing no answer keys or explanations.
 */
export interface AssessmentQuestion {
  readonly id: string;
  readonly questionNumber: number;
  readonly section: string;
  readonly options: readonly AssessmentOption[];
  readonly positiveMarks?: number;
  readonly negativeMarks?: number;
}

/**
 * Protected server-side answer key entry separated from student-facing question payloads.
 */
export interface QuestionAnswerKey {
  readonly questionId: string;
  readonly correctOptionId: CanonicalOptionId;
  readonly positiveMarks?: number;
  readonly negativeMarks?: number;
}

export interface StudentResponse {
  readonly questionId: string;
  readonly selectedOptionId: CanonicalOptionId | null;
}

export interface ScoringConfig {
  /** Fallback positive marks when neither question nor answer key specifies positiveMarks. */
  readonly defaultPositiveMarks?: number;
  /** Fallback negative marks magnitude (>= 0) when negative marking is enabled. Defaults to 0. */
  readonly defaultNegativeMarks?: number;
  /**
   * Explicit toggle for negative marking. When false, negative deductions are always 0
   * regardless of per-question negativeMarks metadata.
   */
  readonly negativeMarkingEnabled?: boolean;
  /** Lower bound applied to total and section display scores; pass null to disable flooring. Defaults to 0. */
  readonly scoreFloor?: number | null;
}

export type QuestionEvaluationStatus = 'correct' | 'incorrect' | 'unanswered';

export interface QuestionEvaluation {
  readonly questionId: string;
  readonly questionNumber: number;
  readonly section: string;
  readonly selectedOptionId: CanonicalOptionId | null;
  readonly status: QuestionEvaluationStatus;
  readonly isCorrect: boolean;
  readonly maxMarks: number;
  readonly marksAwarded: number;
}

export interface SectionScoreSummary {
  readonly section: string;
  readonly totalQuestions: number;
  readonly correctCount: number;
  readonly incorrectCount: number;
  readonly unansweredCount: number;
  readonly rawScore: number;
  readonly score: number;
  readonly maxScore: number;
  readonly percentage: number;
  readonly accuracy: number;
}

export interface AssessmentResult {
  readonly totalQuestions: number;
  readonly totalScore: number;
  readonly rawScore: number;
  readonly maxScore: number;
  readonly percentage: number;
  readonly accuracy: number;
  readonly correctCount: number;
  readonly incorrectCount: number;
  readonly unansweredCount: number;
  readonly questionEvaluations: readonly QuestionEvaluation[];
  readonly sectionSummaries: readonly SectionScoreSummary[];
}

export interface EvaluateQuestionInput {
  readonly question: AssessmentQuestion;
  readonly answerKey: QuestionAnswerKey;
  readonly response?: StudentResponse;
  readonly config?: ScoringConfig;
}

export interface ScoreAssessmentInput {
  readonly questions: readonly AssessmentQuestion[];
  readonly answerKeys: readonly QuestionAnswerKey[];
  readonly responses: readonly StudentResponse[];
  readonly config?: ScoringConfig;
}
