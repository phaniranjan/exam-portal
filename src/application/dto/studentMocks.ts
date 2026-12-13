import type { StudentDashboardProfileDto } from '@/src/application/dto/studentDashboard';

export type StudentMockLanguageCode = 'en' | 'hi' | 'bilingual_en_hi';
export type StudentMockAttemptState = 'not_started' | 'in_progress' | 'completed';

export interface StudentMockActiveAttemptSummaryDto {
  readonly attemptId: string;
  readonly startedAt: string;
  readonly expiresAt: string;
  readonly remainingSeconds: number;
  readonly answeredCount: number;
  readonly lastSyncVersion: number;
}

export interface StudentMockLatestResultSummaryDto {
  readonly attemptId: string;
  readonly evaluationId: string;
  readonly totalScore: number;
  readonly maxScore: number;
  readonly percentage: number;
  readonly accuracy: number;
  readonly submittedAt: string;
  readonly evaluatedAt: string;
}

export interface StudentMockListItemDto {
  readonly id: string;
  readonly examId: string;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly title: string;
  readonly year: number;
  readonly targetClass: number;
  readonly durationMinutes: number;
  readonly totalMarks: number;
  readonly sections: readonly string[];
  readonly questionCount: number;
  readonly languageCode: StudentMockLanguageCode;
  readonly shuffleQuestions: boolean;
  readonly shuffleOptions: boolean;
  readonly negativeMarkingEnabled: boolean;
  readonly publishedAt: string | null;
  readonly attemptState: StudentMockAttemptState;
  readonly activeAttempt: StudentMockActiveAttemptSummaryDto | null;
  readonly completedAttemptCount: number;
  readonly latestResult: StudentMockLatestResultSummaryDto | null;
  readonly bestPercentage: number | null;
}

export interface StudentMockListFiltersDto {
  readonly examSlug: string | null;
  readonly targetClass: 6 | 9 | null;
  readonly languageCode: StudentMockLanguageCode | null;
  readonly attemptState: StudentMockAttemptState | null;
  readonly searchQuery: string | null;
}

export interface StudentMockListSummaryDto {
  readonly totalAvailable: number;
  readonly inProgressCount: number;
  readonly completedCount: number;
  readonly notStartedCount: number;
}

export interface StudentMocksListDto {
  readonly serverTime: string;
  readonly profile: StudentDashboardProfileDto;
  readonly filters: StudentMockListFiltersDto;
  readonly summary: StudentMockListSummaryDto;
  readonly mocks: readonly StudentMockListItemDto[];
}

export interface StudentMockInstructionsDto {
  readonly durationMinutes: number;
  readonly questionCount: number;
  readonly totalMarks: number;
  readonly sections: readonly string[];
  readonly languageCode: StudentMockLanguageCode;
  readonly shuffleQuestions: boolean;
  readonly shuffleOptions: boolean;
  readonly negativeMarkingEnabled: boolean;
  readonly rules: readonly string[];
}

export interface StudentMockDetailDto {
  readonly serverTime: string;
  readonly profile: StudentDashboardProfileDto;
  readonly mock: StudentMockListItemDto;
  readonly instructions: StudentMockInstructionsDto;
}
