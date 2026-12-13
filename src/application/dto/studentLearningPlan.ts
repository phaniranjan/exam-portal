import type { StudentAnalyticsProfileDto } from '@/src/application/dto/studentAnalytics';
import type { WeakSubjectThresholdsDto } from '@/src/application/dto/studentSubjectAnalytics';

export type LearningPriorityStatus = 'NEEDS_ATTENTION' | 'ON_TRACK' | 'INSUFFICIENT_DATA';

export type LearningRecommendationCode =
  | 'WEAK_SUBJECT'
  | 'NO_BASELINE'
  | 'INSUFFICIENT_EVIDENCE'
  | 'ON_TRACK';

export type LearningPriorityTier = 'HIGH' | 'MEDIUM' | 'LOW';

export type RecommendedPaperActionType = 'START_MOCK' | 'PRACTICE_PAPER';

export interface LearningPlanExamSummaryDto {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly targetClass: 6 | 9;
}

export interface LearningPlanPopulationScopeDto {
  readonly includesAllActiveCurriculumSubjects: true;
  readonly excludedLegacyUnattributedSubjects: boolean;
  readonly excludedLegacySubjectsCount: number;
  readonly freshnessBasis: string;
}

export interface LearningPlanSubjectEvidenceDto {
  readonly completedAttempts: number;
  readonly answeredQuestions: number;
  readonly accuracyPercentage: number;
  readonly scorePercentage: number;
}

export interface LearningPlanQuestionAvailabilityDto {
  readonly eligiblePublishedQuestionsCount: number;
  readonly freshQuestionsCount: number;
}

export interface RecommendedPaperActionDto {
  readonly paperId: string;
  readonly title: string;
  readonly paperOrigin: 'GENERATED_MOCK' | 'HISTORICAL_OFFICIAL';
  readonly actionType: RecommendedPaperActionType;
  readonly href: string;
  readonly subjectQuestionCount: number;
  readonly totalQuestionCount: number;
  readonly durationMinutes: number;
}

export interface SubjectLearningPriorityDto {
  readonly priorityRank: number;
  readonly priorityTier: LearningPriorityTier;
  readonly subjectId: string;
  readonly subjectSlug: string;
  readonly subjectName: string;
  readonly displayOrder: number;
  readonly status: LearningPriorityStatus;
  readonly recommendationCode: LearningRecommendationCode;
  readonly recommendationLabel: string;
  readonly reason: string;
  readonly hasBaseline: boolean;
  readonly evidence: LearningPlanSubjectEvidenceDto | null;
  readonly availability: LearningPlanQuestionAvailabilityDto;
  readonly recommendedPaperActions: readonly RecommendedPaperActionDto[];
}

export interface StudentLearningPlanSummaryCountsDto {
  readonly totalSubjects: number;
  readonly needsAttentionCount: number;
  readonly insufficientDataCount: number;
  readonly onTrackCount: number;
  readonly untouchedSubjectsCount: number;
}

export interface StudentLearningPlanPrioritiesDto {
  readonly serverTime: string;
  readonly profile: StudentAnalyticsProfileDto;
  readonly exam: LearningPlanExamSummaryDto;
  readonly populationScope: LearningPlanPopulationScopeDto;
  readonly thresholds: WeakSubjectThresholdsDto;
  readonly summary: StudentLearningPlanSummaryCountsDto;
  readonly subjects: readonly SubjectLearningPriorityDto[];
}
