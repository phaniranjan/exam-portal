import 'server-only';
import { createPrivilegedServiceRoleClient } from '@/lib/supabaseServer';
import type { StudentScoreSnapshotDto } from '@/src/application/dto/studentAnalytics';
import {
  StudentAnalyticsService,
  type StudentAnalyticsRepository,
  type StudentPerformanceSummaryAggregationResult,
  type StudentPerformanceSummaryRepoQuery,
} from '@/src/application/services/studentAnalyticsService';
import { AttemptOwnershipError } from '@/src/domain/attempts';

function toNumberOrZero(value: unknown): number {
  const num = Number(value ?? 0);
  return Number.isFinite(num) ? num : 0;
}

function toSnapshotFromRow(
  row: Record<string, unknown>,
  prefix: 'latest' | 'best'
): StudentScoreSnapshotDto | null {
  const attemptId = row[`${prefix}_attempt_id`];
  if (!attemptId || typeof attemptId !== 'string') {
    return null;
  }

  return {
    attemptId,
    paperId: String(row[`${prefix}_paper_id`]),
    paperTitle: String(row[`${prefix}_paper_title`] ?? 'Examination Paper'),
    examSlug: row[`${prefix}_exam_slug`] ? String(row[`${prefix}_exam_slug`]) : null,
    examName: row[`${prefix}_exam_name`] ? String(row[`${prefix}_exam_name`]) : null,
    targetClass: toNumberOrZero(row[`${prefix}_target_class`]),
    totalScore: toNumberOrZero(row[`${prefix}_total_score`]),
    maxScore: toNumberOrZero(row[`${prefix}_max_score`]),
    percentage: toNumberOrZero(row[`${prefix}_percentage`]),
    accuracy: toNumberOrZero(row[`${prefix}_accuracy`]),
    submittedAt: row[`${prefix}_submitted_at`] ? String(row[`${prefix}_submitted_at`]) : null,
    evaluatedAt: String(row[`${prefix}_evaluated_at`] ?? ''),
  };
}

export class SupabaseStudentAnalyticsRepository implements StudentAnalyticsRepository {
  private readonly normalizedActorUserId: string;

  constructor(actorUserId: string) {
    const trimmed = actorUserId?.trim() ?? '';
    if (!trimmed) {
      throw new Error(
        'Authenticated actorUserId is required for student analytics repository.'
      );
    }
    this.normalizedActorUserId = trimmed;
  }

  async getPerformanceSummary(
    query: StudentPerformanceSummaryRepoQuery
  ): Promise<StudentPerformanceSummaryAggregationResult> {
    if (query.studentUserId.trim() !== this.normalizedActorUserId) {
      throw new AttemptOwnershipError(
        'Authenticated repository actor cannot read performance analytics for another student.'
      );
    }

    const supabase = createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason: 'Aggregate persisted performance summary for authenticated student',
      actorId: this.normalizedActorUserId,
    });

    const { data, error } = await supabase
      .rpc('get_student_performance_summary', {
        p_student_user_id: this.normalizedActorUserId,
        p_exam_slug: query.examSlug,
        p_target_class: query.targetClass,
      })
      .single();

    if (error) {
      throw new Error(`Failed to compute student performance summary: ${error.message}`);
    }

    const row = (data ?? {}) as unknown as Record<string, unknown>;

    return {
      summary: {
        totalAttempts: toNumberOrZero(row.total_attempts),
        completedAttempts: toNumberOrZero(row.completed_attempts),
        averageScore: toNumberOrZero(row.average_score),
        averagePercentage: toNumberOrZero(row.average_percentage),
        bestScore: toNumberOrZero(row.best_score),
        bestPercentage: toNumberOrZero(row.best_percentage),
        latestScore: toNumberOrZero(row.latest_score),
        latestPercentage: toNumberOrZero(row.latest_percentage),
        accuracy: toNumberOrZero(row.accuracy),
        completionRate: toNumberOrZero(row.completion_rate),
        totalQuestionsEvaluated: toNumberOrZero(row.total_questions_evaluated),
        totalCorrect: toNumberOrZero(row.total_correct),
        totalIncorrect: toNumberOrZero(row.total_incorrect),
        totalUnanswered: toNumberOrZero(row.total_unanswered),
      },
      latestAttempt: toSnapshotFromRow(row, 'latest'),
      bestAttempt: toSnapshotFromRow(row, 'best'),
    };
  }
}

export function createStudentAnalyticsServiceForUser(
  actorUserId: string
): StudentAnalyticsService {
  return new StudentAnalyticsService(new SupabaseStudentAnalyticsRepository(actorUserId));
}
