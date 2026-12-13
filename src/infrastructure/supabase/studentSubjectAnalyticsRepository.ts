import 'server-only';
import { createPrivilegedServiceRoleClient } from '@/lib/supabaseServer';
import type {
  StudentSubjectPerformanceDto,
  StudentSubjectTrendPointDto,
  SubjectAttemptPerformanceSnapshotDto,
  SubjectTrendItemDto,
  WeakSubjectIndicatorDto,
} from '@/src/application/dto/studentSubjectAnalytics';
import {
  evaluateWeakSubjectStatus,
  StudentSubjectAnalyticsService,
  type StudentSubjectAnalyticsAggregationResult,
  type StudentSubjectAnalyticsRepository,
  type StudentSubjectAnalyticsRepoQuery,
} from '@/src/application/services/studentSubjectAnalyticsService';
import { AttemptOwnershipError } from '@/src/domain/attempts';

function toNum(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function toSnapshot(
  row: Record<string, unknown>,
  prefix: 'latest' | 'best'
): SubjectAttemptPerformanceSnapshotDto | null {
  const attemptId = row[`${prefix}_attempt_id`];
  if (!attemptId || typeof attemptId !== 'string') {
    return null;
  }

  return {
    attemptId,
    paperId: String(row[`${prefix}_paper_id`]),
    paperTitle: String(row[`${prefix}_paper_title`] ?? 'Examination Paper'),
    submittedAt: row[`${prefix}_submitted_at`] ? String(row[`${prefix}_submitted_at`]) : null,
    evaluatedAt: String(row[`${prefix}_evaluated_at`] ?? ''),
    marksObtained: toNum(row[`${prefix}_marks_obtained`]),
    totalMarksAvailable: toNum(row[`${prefix}_total_marks_available`]),
    scorePercentage: toNum(row[`${prefix}_score_percentage`]),
    accuracyPercentage: toNum(row[`${prefix}_accuracy_percentage`]),
  };
}

export class SupabaseStudentSubjectAnalyticsRepository
  implements StudentSubjectAnalyticsRepository
{
  private readonly normalizedActorUserId: string;

  constructor(actorUserId: string) {
    const trimmed = actorUserId?.trim() ?? '';
    if (!trimmed) {
      throw new Error(
        'Authenticated actorUserId is required for student subject analytics repository.'
      );
    }
    this.normalizedActorUserId = trimmed;
  }

  async getSubjectAnalytics(
    query: StudentSubjectAnalyticsRepoQuery
  ): Promise<StudentSubjectAnalyticsAggregationResult> {
    if (query.studentUserId.trim() !== this.normalizedActorUserId) {
      throw new AttemptOwnershipError(
        'Authenticated repository actor cannot read subject analytics for another student.'
      );
    }

    // Security boundary: service_role holds BYPASSRLS (auth.uid() is normally NULL here).
    // Student isolation is therefore enforced by the authenticated route + actorUserId check
    // above rather than PostgreSQL RLS.
    const supabase = createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason: 'Read DB-aggregated subject analytics and chronological trends for authenticated student',
      actorId: this.normalizedActorUserId,
    });

    const [{ data: summaryData, error: summaryErr }, { data: trendData, error: trendErr }] =
      await Promise.all([
        supabase.rpc('get_student_subject_analytics_summary', {
          p_student_user_id: this.normalizedActorUserId,
          p_exam_slug: query.examSlug,
          p_target_class: query.targetClass,
          p_from: query.fromDateIso,
          p_to: query.toDateIso,
        }),
        supabase.rpc('get_student_subject_trends', {
          p_student_user_id: this.normalizedActorUserId,
          p_exam_slug: query.examSlug,
          p_target_class: query.targetClass,
          p_from: query.fromDateIso,
          p_to: query.toDateIso,
          p_limit: query.trendLimit,
        }),
      ]);

    if (summaryErr) {
      throw new Error(
        `Failed to fetch student subject analytics summary: ${summaryErr.message}`
      );
    }
    if (trendErr) {
      throw new Error(
        `Failed to fetch student subject performance trends: ${trendErr.message}`
      );
    }

    const summaryRows = (summaryData ?? []) as unknown as Array<Record<string, unknown>>;
    const trendRows = (trendData ?? []) as unknown as Array<Record<string, unknown>>;

    const totalCompletedAttempts =
      summaryRows.length > 0
        ? toNum(summaryRows[0]?.total_completed_attempts_in_scope)
        : 0;

    const subjects: StudentSubjectPerformanceDto[] = [];
    const weakSubjects: WeakSubjectIndicatorDto[] = [];

    for (const row of summaryRows) {
      const completedAttemptsCount = toNum(row.completed_attempts_count);
      const totalQuestions = toNum(row.total_questions);
      const answeredQuestions = toNum(row.answered_questions);
      const accuracyPercentage = toNum(row.accuracy_percentage);
      const averageScorePercentage = toNum(row.average_score_percentage);

      const subjectId = String(row.subject_id);
      const subjectSlug = String(row.subject_slug);
      const subjectName = String(row.subject_name);

      const weakAssessment = evaluateWeakSubjectStatus({
        subjectId,
        completedAttemptsCount,
        totalQuestions,
        answeredQuestions,
        accuracyPercentage,
        averageScorePercentage,
      });

      subjects.push({
        subjectId,
        subjectSlug,
        subjectName,
        displayOrder: toNum(row.display_order),
        completedAttemptsCount,
        totalQuestions,
        answeredQuestions,
        correctCount: toNum(row.correct_count),
        incorrectCount: toNum(row.incorrect_count),
        unansweredCount: toNum(row.unanswered_count),
        totalMarksAvailable: toNum(row.total_marks_available),
        marksObtained: toNum(row.marks_obtained),
        accuracyPercentage,
        averageScorePercentage,
        weakSubjectStatus: weakAssessment.status,
        isWeak: weakAssessment.isWeak,
        latestPerformance: toSnapshot(row, 'latest'),
        bestPerformance: toSnapshot(row, 'best'),
      });

      if (weakAssessment.isWeak && weakAssessment.reason) {
        weakSubjects.push({
          subjectId,
          subjectSlug,
          subjectName,
          accuracyPercentage,
          averageScorePercentage,
          completedAttemptsCount,
          answeredQuestions,
          reason: weakAssessment.reason,
        });
      }
    }

    const trendMap = new Map<
      string,
      {
        attemptId: string;
        paperId: string;
        paperTitle: string;
        examSlug: string | null;
        examName: string | null;
        targetClass: number;
        completedAt: string;
        subjects: SubjectTrendItemDto[];
      }
    >();

    for (const row of trendRows) {
      const attemptId = String(row.attempt_id);
      let point = trendMap.get(attemptId);
      if (!point) {
        point = {
          attemptId,
          paperId: String(row.paper_id),
          paperTitle: String(row.paper_title ?? 'Examination Paper'),
          examSlug: row.exam_slug ? String(row.exam_slug) : null,
          examName: row.exam_name ? String(row.exam_name) : null,
          targetClass: toNum(row.target_class),
          completedAt: String(row.completed_at ?? ''),
          subjects: [],
        };
        trendMap.set(attemptId, point);
      }

      point.subjects.push({
        subjectId: String(row.subject_id),
        subjectSlug: String(row.subject_slug),
        subjectName: String(row.subject_name),
        displayOrder: toNum(row.display_order),
        marksObtained: toNum(row.marks_obtained),
        totalMarksAvailable: toNum(row.total_marks_available),
        scorePercentage: toNum(row.score_percentage),
        accuracyPercentage: toNum(row.accuracy_percentage),
        questionCount: toNum(row.question_count),
        correctCount: toNum(row.correct_count),
        incorrectCount: toNum(row.incorrect_count),
        unansweredCount: toNum(row.unanswered_count),
      });
    }

    const trend: StudentSubjectTrendPointDto[] = Array.from(trendMap.values());

    return {
      totalCompletedAttempts,
      weakSubjects,
      subjects,
      trend,
    };
  }
}

export function createStudentSubjectAnalyticsServiceForUser(
  actorUserId: string
): StudentSubjectAnalyticsService {
  return new StudentSubjectAnalyticsService(
    new SupabaseStudentSubjectAnalyticsRepository(actorUserId)
  );
}
