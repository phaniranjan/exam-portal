import type { EvaluatedQuestionReview } from '@/src/application/dto/exam';
import type { SectionScoreSummary } from '@/src/domain/assessment';
import type { SubmissionReason } from '@/src/domain/attempts';

export interface StudentResultsProfileDto {
  readonly id: string;
  readonly displayName: string;
  readonly targetClass: 6 | 9 | null;
}

export interface StudentResultsAnalyticsSummaryDto {
  readonly totalEvaluatedAttempts: number;
  readonly averagePercentage: number;
  readonly averageAccuracy: number;
  readonly bestPercentage: number;
}

export interface StudentResultAttemptSummaryDto {
  readonly attemptId: string;
  readonly paperId: string;
  readonly paperTitle: string;
  readonly paperYear: number;
  readonly targetClass: number;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly submissionReason: SubmissionReason | null;
  readonly startedAt: string | null;
  readonly submittedAt: string | null;
  readonly evaluatedAt: string | null;
  readonly timeTakenSeconds: number;
  readonly totalScore: number;
  readonly maxScore: number;
  readonly percentage: number;
  readonly accuracy: number;
  readonly correctCount: number | null;
  readonly incorrectCount: number | null;
  readonly unansweredCount: number | null;
  readonly evaluationRevision: number;
  readonly percentageDeltaFromPrevious: number | null;
}

export interface StudentResultsHistoryDto {
  readonly profile: StudentResultsProfileDto;
  readonly summary: StudentResultsAnalyticsSummaryDto;
  readonly attempts: readonly StudentResultAttemptSummaryDto[];
}

export interface StudentHistoricalComparisonEntryDto {
  readonly attemptId: string;
  readonly attemptNumber: number;
  readonly submittedAt: string | null;
  readonly totalScore: number;
  readonly maxScore: number;
  readonly percentage: number;
  readonly accuracy: number;
  readonly timeTakenSeconds: number;
  readonly isCurrent: boolean;
}

export interface StudentHistoricalComparisonDto {
  readonly attemptNumber: number;
  readonly totalAttemptsOnPaper: number;
  readonly bestPercentage: number;
  readonly previousScore: number | null;
  readonly previousPercentage: number | null;
  readonly percentageDelta: number | null;
  readonly attempts: readonly StudentHistoricalComparisonEntryDto[];
}

export interface StudentResultDetailDto {
  readonly attemptId: string;
  readonly paperId: string;
  readonly paperTitle: string;
  readonly paperYear: number;
  readonly targetClass: number;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly submissionReason: SubmissionReason | null;
  readonly startedAt: string | null;
  readonly submittedAt: string | null;
  readonly evaluatedAt: string | null;
  readonly timeTakenSeconds: number;
  readonly evaluationId: string;
  readonly evaluationRevision: number;
  readonly evaluationReason: string;
  readonly scoringAlgorithmVersion: string;
  readonly totalScore: number;
  readonly rawScore: number;
  readonly maxScore: number;
  readonly percentage: number;
  readonly accuracy: number;
  readonly correctCount: number | null;
  readonly incorrectCount: number | null;
  readonly unansweredCount: number | null;
  readonly sectionBreakdown: readonly SectionScoreSummary[];
  readonly historicalComparison: StudentHistoricalComparisonDto;
  readonly answerReviewAvailable: boolean;
  readonly answerReview: readonly EvaluatedQuestionReview[];
}
