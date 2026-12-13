export interface StudentAnalyticsProfileDto {
  readonly id: string;
  readonly displayName: string;
  readonly targetClass: 6 | 9 | null;
}

export interface StudentPerformanceSummaryFiltersDto {
  readonly examSlug: string | null;
  readonly targetClass: 6 | 9 | null;
}

export interface StudentScoreSnapshotDto {
  readonly attemptId: string;
  readonly paperId: string;
  readonly paperTitle: string;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly targetClass: number;
  readonly totalScore: number;
  readonly maxScore: number;
  readonly percentage: number;
  readonly accuracy: number;
  readonly submittedAt: string | null;
  readonly evaluatedAt: string;
}

export interface StudentPerformanceSummaryMetricsDto {
  readonly totalAttempts: number;
  readonly completedAttempts: number;
  readonly averageScore: number;
  readonly averagePercentage: number;
  readonly bestScore: number;
  readonly bestPercentage: number;
  readonly latestScore: number;
  readonly latestPercentage: number;
  readonly accuracy: number;
  readonly completionRate: number;
  readonly totalQuestionsEvaluated: number;
  readonly totalCorrect: number;
  readonly totalIncorrect: number;
  readonly totalUnanswered: number;
}

export interface StudentPerformanceSummaryDto {
  readonly serverTime: string;
  readonly profile: StudentAnalyticsProfileDto;
  readonly filters: StudentPerformanceSummaryFiltersDto;
  readonly summary: StudentPerformanceSummaryMetricsDto;
  readonly latestAttempt: StudentScoreSnapshotDto | null;
  readonly bestAttempt: StudentScoreSnapshotDto | null;
}
