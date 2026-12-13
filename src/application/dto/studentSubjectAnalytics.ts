import type { StudentAnalyticsProfileDto } from '@/src/application/dto/studentAnalytics';

export type WeakSubjectStatus = 'needs_improvement' | 'on_track' | 'insufficient_data';

export interface WeakSubjectThresholdsDto {
  readonly minCompletedAttempts: number;
  readonly minAnsweredQuestions: number;
  readonly accuracyThreshold: number;
  readonly scorePercentageThreshold: number;
}

export interface WeakSubjectIndicatorDto {
  readonly subjectId: string;
  readonly subjectSlug: string;
  readonly subjectName: string;
  readonly accuracyPercentage: number;
  readonly averageScorePercentage: number;
  readonly completedAttemptsCount: number;
  readonly answeredQuestions: number;
  readonly reason: string;
}

export interface SubjectAttemptPerformanceSnapshotDto {
  readonly attemptId: string;
  readonly paperId: string;
  readonly paperTitle: string;
  readonly submittedAt: string | null;
  readonly evaluatedAt: string;
  readonly marksObtained: number;
  readonly totalMarksAvailable: number;
  readonly scorePercentage: number;
  readonly accuracyPercentage: number;
}

export interface StudentSubjectPerformanceDto {
  readonly subjectId: string;
  readonly subjectSlug: string;
  readonly subjectName: string;
  readonly displayOrder: number;
  readonly completedAttemptsCount: number;
  readonly totalQuestions: number;
  readonly answeredQuestions: number;
  readonly correctCount: number;
  readonly incorrectCount: number;
  readonly unansweredCount: number;
  readonly totalMarksAvailable: number;
  readonly marksObtained: number;
  readonly accuracyPercentage: number;
  readonly averageScorePercentage: number;
  readonly weakSubjectStatus: WeakSubjectStatus;
  readonly isWeak: boolean;
  readonly latestPerformance: SubjectAttemptPerformanceSnapshotDto | null;
  readonly bestPerformance: SubjectAttemptPerformanceSnapshotDto | null;
}

export interface SubjectTrendItemDto {
  readonly subjectId: string;
  readonly subjectSlug: string;
  readonly subjectName: string;
  readonly displayOrder: number;
  readonly marksObtained: number;
  readonly totalMarksAvailable: number;
  readonly scorePercentage: number;
  readonly accuracyPercentage: number;
  readonly questionCount: number;
  readonly correctCount: number;
  readonly incorrectCount: number;
  readonly unansweredCount: number;
}

export interface StudentSubjectTrendPointDto {
  readonly attemptId: string;
  readonly paperId: string;
  readonly paperTitle: string;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly targetClass: number;
  readonly completedAt: string;
  readonly subjects: readonly SubjectTrendItemDto[];
}

export interface StudentSubjectAnalyticsFiltersDto {
  readonly examSlug: string | null;
  readonly targetClass: 6 | 9 | null;
  readonly fromDate: string | null;
  readonly toDate: string | null;
  readonly trendLimit: number;
}

export interface SubjectAnalyticsPopulationScopeDto {
  readonly allFilteredAttemptsSummarized: number;
  readonly recentAttemptsShownInTrend: number;
  readonly trendLimit: number;
  readonly isTrendTruncated: boolean;
}

export interface StudentSubjectAnalyticsDto {
  readonly serverTime: string;
  readonly profile: StudentAnalyticsProfileDto;
  readonly filters: StudentSubjectAnalyticsFiltersDto;
  readonly populationScope: SubjectAnalyticsPopulationScopeDto;
  readonly thresholds: WeakSubjectThresholdsDto;
  readonly totalCompletedAttempts: number;
  readonly weakSubjects: readonly WeakSubjectIndicatorDto[];
  readonly subjects: readonly StudentSubjectPerformanceDto[];
  readonly trend: readonly StudentSubjectTrendPointDto[];
}
