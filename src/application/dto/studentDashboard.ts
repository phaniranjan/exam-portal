import type { AccountStatus } from '@/src/domain/identity';

export interface StudentDashboardProfileDto {
  readonly id: string;
  readonly displayName: string;
  readonly targetClass: 6 | 9 | null;
  readonly accountStatus: AccountStatus;
  readonly sessionStatus: 'active';
  readonly sessionExpiresAt: string;
}

export interface StudentAvailableExamDto {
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
  readonly hasActiveAttempt: boolean;
}

export interface StudentActiveAttemptDto {
  readonly attemptId: string;
  readonly paperId: string;
  readonly paperTitle: string;
  readonly examName: string | null;
  readonly targetClass: number;
  readonly durationMinutes: number;
  readonly status: 'IN_PROGRESS';
  readonly startedAt: string;
  readonly expiresAt: string;
  readonly remainingSeconds: number;
  readonly answeredCount: number;
  readonly lastSyncVersion: number;
}

export interface StudentDashboardDto {
  readonly serverTime: string;
  readonly profile: StudentDashboardProfileDto;
  readonly activeAttempt: StudentActiveAttemptDto | null;
  readonly availableExaminations: readonly StudentAvailableExamDto[];
  readonly expiredUnfinalizedCount: number;
}
