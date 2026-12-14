import type { StudentAnalyticsProfileDto } from '@/src/application/dto/studentAnalytics';

export type UnifiedActivityKind =
  | 'GENERATED_MOCK'
  | 'HISTORICAL_PAPER'
  | 'SUBJECT_PRACTICE';

export type UnifiedActivitySourceFilter = 'ALL' | 'MOCK_ONLY' | 'PRACTICE_ONLY';

export type UnifiedTrendDirection =
  | 'IMPROVING'
  | 'DECLINING'
  | 'STEADY'
  | 'INSUFFICIENT_DATA';

export type UnifiedProvenanceStatus =
  | 'COMPLETE'
  | 'PARTIAL'
  | 'LEGACY_AGGREGATE_ONLY';

export interface UnifiedSubjectTrendConfigDto {
  readonly minEvaluations: 6;
  readonly windowSize: 3;
  readonly movementThresholdPoints: 5;
}

export interface UnifiedCategoryKpiDto {
  readonly completedCount: number;
  readonly averageScorePercentage: number;
  readonly accuracy: number;
  readonly answeredQuestions: number;
  readonly correctCount: number;
  readonly incorrectCount: number;
  readonly unansweredCount: number;
  readonly bestPercentage: number | null;
  readonly latestPercentage: number | null;
  readonly latestEvaluatedAt: string | null;
}

export interface UnifiedAnalyticsSummaryDto {
  readonly mockAttemptsCount: number;
  readonly practiceSessionsCount: number;
  readonly combinedCompletedCount: number;
  readonly averageScorePercentage: number;
  readonly averageAccuracy: number;
  readonly totalAnsweredQuestions: number;
  readonly mock: UnifiedCategoryKpiDto;
  readonly practice: UnifiedCategoryKpiDto;
}

export interface UnifiedActivityHistoryItemDto {
  readonly id: string;
  readonly activityKind: UnifiedActivityKind;
  readonly title: string;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly targetClass: number;
  readonly paperId: string | null;
  readonly subjectId: string | null;
  readonly subjectSlug: string | null;
  readonly subjectName: string | null;
  readonly submissionReason: string | null;
  readonly startedAt: string | null;
  readonly submittedAt: string | null;
  readonly evaluatedAt: string;
  readonly timeTakenSeconds: number;
  readonly totalScore: number;
  readonly maxScore: number;
  readonly percentage: number;
  readonly accuracy: number;
  readonly correctCount: number;
  readonly incorrectCount: number;
  readonly unansweredCount: number;
  readonly evaluationRevision: number;
  readonly provenanceStatus: UnifiedProvenanceStatus;
  readonly detailHref: string;
}

export interface UnifiedSubjectTrendPointDto {
  readonly id: string;
  readonly activityKind: UnifiedActivityKind;
  readonly sourceCategory: 'MOCK' | 'PRACTICE';
  readonly title: string;
  readonly evaluatedAt: string;
  readonly scorePercentage: number;
  readonly accuracyPercentage: number;
  readonly questionCount: number;
  readonly correctCount: number;
  readonly incorrectCount: number;
  readonly unansweredCount: number;
}

export interface UnifiedSubjectTrendSummaryDto {
  readonly subjectId: string;
  readonly subjectSlug: string;
  readonly subjectName: string;
  readonly displayOrder: number;
  readonly trend: UnifiedTrendDirection;
  readonly completedEvaluationsCount: number;
  readonly mockEvaluationsCount: number;
  readonly practiceEvaluationsCount: number;
  readonly latestWindowAverage: number | null;
  readonly previousWindowAverage: number | null;
  readonly deltaPercentagePoints: number | null;
  readonly points: readonly UnifiedSubjectTrendPointDto[];
}

export interface UnifiedAnalyticsFiltersDto {
  readonly examSlug: string | null;
  readonly targetClass: 6 | 9 | null;
  readonly subjectId: string | null;
  readonly activityKind: UnifiedActivitySourceFilter;
  readonly fromDate: string | null;
  readonly toDate: string | null;
  readonly limit: number;
  readonly cursor: string | null;
}

export interface UnifiedAnalyticsPopulationScopeDto {
  readonly mockKpisIncludeMultiSubjectFullPapers: true;
  readonly practiceKpisFilteredBySubject: boolean;
  readonly excludedLegacyUnattributedFromSubjectTrends: true;
  readonly ordering: 'evaluated_at DESC, activity_kind ASC, id ASC';
}

export interface UnifiedStudentAnalyticsResponseDto {
  readonly serverTime: string;
  readonly profile: StudentAnalyticsProfileDto;
  readonly filters: UnifiedAnalyticsFiltersDto;
  readonly trendConfig: UnifiedSubjectTrendConfigDto;
  readonly populationScope: UnifiedAnalyticsPopulationScopeDto;
  readonly summary: UnifiedAnalyticsSummaryDto;
  readonly history: {
    readonly items: readonly UnifiedActivityHistoryItemDto[];
    readonly nextCursor: string | null;
    readonly hasMore: boolean;
  };
  readonly subjectTrends: readonly UnifiedSubjectTrendSummaryDto[];
}
