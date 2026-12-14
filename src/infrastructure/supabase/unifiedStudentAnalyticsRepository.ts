import 'server-only';
import { createPrivilegedServiceRoleClient } from '@/lib/supabaseServer';
import type {
  UnifiedActivityKind,
  UnifiedCategoryKpiDto,
  UnifiedProvenanceStatus,
  UnifiedSubjectTrendPointDto,
} from '@/src/application/dto/unifiedStudentAnalytics';
import {
  InvalidUnifiedAnalyticsFilterError,
  UnifiedStudentAnalyticsService,
  type UnifiedAnalyticsRepoQuery,
  type UnifiedAnalyticsRepositoryResult,
  type UnifiedHistoryRowRecord,
  type UnifiedStudentAnalyticsRepository,
  type UnifiedSubjectTrendRepoGroup,
} from '@/src/application/services/unifiedStudentAnalyticsService';
import { AttemptOwnershipError } from '@/src/domain/attempts';

function toNum(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function toNullableNum(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeActivityKind(raw: unknown): UnifiedActivityKind {
  if (raw === 'GENERATED_MOCK' || raw === 'SUBJECT_PRACTICE') {
    return raw;
  }
  return 'HISTORICAL_PAPER';
}

function normalizeProvenanceStatus(raw: unknown): UnifiedProvenanceStatus {
  if (raw === 'COMPLETE' || raw === 'PARTIAL' || raw === 'LEGACY_AGGREGATE_ONLY') {
    return raw;
  }
  return 'LEGACY_AGGREGATE_ONLY';
}

function mapCategoryKpi(
  row: Record<string, unknown>,
  prefix: 'mock' | 'practice'
): UnifiedCategoryKpiDto {
  return {
    completedCount: toNum(row[`${prefix}_completed_count`]),
    averageScorePercentage: toNum(row[`${prefix}_average_score_percentage`]),
    accuracy: toNum(row[`${prefix}_accuracy`]),
    answeredQuestions: toNum(row[`${prefix}_answered_questions`]),
    correctCount: toNum(row[`${prefix}_correct_count`]),
    incorrectCount: toNum(row[`${prefix}_incorrect_count`]),
    unansweredCount: toNum(row[`${prefix}_unanswered_count`]),
    bestPercentage: toNullableNum(row[`${prefix}_best_percentage`]),
    latestPercentage: toNullableNum(row[`${prefix}_latest_percentage`]),
    latestEvaluatedAt: row[`${prefix}_latest_evaluated_at`]
      ? String(row[`${prefix}_latest_evaluated_at`])
      : null,
  };
}

function throwMappedUnifiedRpcError(error: { code?: string; message?: string }): never {
  const code = error.code ?? '';
  const msg = error.message ?? 'Unified analytics RPC error';
  if (code === 'P0400') {
    throw new InvalidUnifiedAnalyticsFilterError(msg);
  }
  if (code === 'P0403') {
    throw new AttemptOwnershipError(msg);
  }
  throw new Error(msg);
}

/**
 * Actor-bound privileged repository for Phase 3.3.4.1 Unified Student Analytics.
 *
 * SECURITY BOUNDARY:
 * The underlying SQL RPCs (`021_unified_student_analytics.sql`) execute under
 * `service_role` (bypassing RLS with `auth.uid() = NULL`) and must ONLY be called
 * after application-layer student authentication (`authenticateStudentRequest`)
 * has verified `actorUserId`.
 */
export class SupabaseUnifiedStudentAnalyticsRepository
  implements UnifiedStudentAnalyticsRepository
{
  private readonly normalizedActorUserId: string;

  constructor(actorUserId: string) {
    const trimmed = actorUserId?.trim() ?? '';
    if (!trimmed) {
      throw new Error(
        'Authenticated actorUserId is required for unified student analytics repository.'
      );
    }
    this.normalizedActorUserId = trimmed;
  }

  async getUnifiedAnalytics(
    query: UnifiedAnalyticsRepoQuery
  ): Promise<UnifiedAnalyticsRepositoryResult> {
    if (query.studentUserId.trim() !== this.normalizedActorUserId) {
      throw new AttemptOwnershipError(
        'Authenticated repository actor cannot read unified analytics for another student.'
      );
    }

    const supabase = createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason:
        'Read DB-aggregated unified mock + practice analytics for authenticated student owner',
      actorId: this.normalizedActorUserId,
    });

    const [{ data: sumData, error: sumErr }, { data: histData, error: histErr }, { data: trendData, error: trendErr }] =
      await Promise.all([
        supabase.rpc('get_student_unified_analytics_summary', {
          p_student_user_id: this.normalizedActorUserId,
          p_exam_slug: query.examSlug,
          p_target_class: query.targetClass,
          p_subject_id: query.subjectId,
          p_activity_kind: query.activityKind,
          p_from: query.fromDateIso,
          p_to: query.toDateIso,
        }),
        supabase.rpc('list_student_unified_activity_history', {
          p_student_user_id: this.normalizedActorUserId,
          p_exam_slug: query.examSlug,
          p_target_class: query.targetClass,
          p_subject_id: query.subjectId,
          p_activity_kind: query.activityKind,
          p_from: query.fromDateIso,
          p_to: query.toDateIso,
          p_cursor_evaluated_at: query.cursor?.evaluatedAt ?? null,
          p_cursor_activity_kind: query.cursor?.activityKind ?? null,
          p_cursor_id: query.cursor?.id ?? null,
          p_limit: query.limit + 1,
        }),
        supabase.rpc('get_student_unified_subject_trends', {
          p_student_user_id: this.normalizedActorUserId,
          p_exam_slug: query.examSlug,
          p_target_class: query.targetClass,
          p_activity_kind: query.activityKind,
          p_from: query.fromDateIso,
          p_to: query.toDateIso,
          p_per_subject_limit: 12,
        }),
      ]);

    if (sumErr) throwMappedUnifiedRpcError(sumErr);
    if (histErr) throwMappedUnifiedRpcError(histErr);
    if (trendErr) throwMappedUnifiedRpcError(trendErr);

    const rawSummary = Array.isArray(sumData) ? sumData[0] : sumData;
    const sumRow = (rawSummary ?? {}) as unknown as Record<string, unknown>;
    const summary = {
      mockAttemptsCount: toNum(sumRow.mock_attempts_count),
      practiceSessionsCount: toNum(sumRow.practice_sessions_count),
      combinedCompletedCount: toNum(sumRow.combined_completed_count),
      averageScorePercentage: toNum(sumRow.average_score_percentage),
      averageAccuracy: toNum(sumRow.average_accuracy),
      totalAnsweredQuestions: toNum(sumRow.total_answered_questions),
      mock: mapCategoryKpi(sumRow, 'mock'),
      practice: mapCategoryKpi(sumRow, 'practice'),
    };

    const rawHistRows = (histData ?? []) as unknown as Array<Record<string, unknown>>;
    const hasMoreHistory = rawHistRows.length > query.limit;
    const boundedHistRows = rawHistRows.slice(0, query.limit);

    const historyItems: UnifiedHistoryRowRecord[] = boundedHistRows.map((r) => ({
      id: String(r.id),
      activityKind: normalizeActivityKind(r.activity_kind),
      title: String(r.title ?? 'Assessment Activity'),
      examSlug: r.exam_slug ? String(r.exam_slug) : null,
      examName: r.exam_name ? String(r.exam_name) : null,
      targetClass: toNum(r.target_class),
      paperId: r.paper_id ? String(r.paper_id) : null,
      subjectId: r.subject_id ? String(r.subject_id) : null,
      subjectSlug: r.subject_slug ? String(r.subject_slug) : null,
      subjectName: r.subject_name ? String(r.subject_name) : null,
      submissionReason: r.submission_reason ? String(r.submission_reason) : null,
      startedAt: r.started_at ? String(r.started_at) : null,
      submittedAt: r.submitted_at ? String(r.submitted_at) : null,
      evaluatedAt: String(r.evaluated_at ?? ''),
      timeTakenSeconds: toNum(r.time_taken_seconds),
      totalScore: toNum(r.total_score),
      maxScore: toNum(r.max_score),
      percentage: toNum(r.percentage),
      accuracy: toNum(r.accuracy),
      correctCount: toNum(r.correct_count),
      incorrectCount: toNum(r.incorrect_count),
      unansweredCount: toNum(r.unanswered_count),
      evaluationRevision: toNum(r.evaluation_revision || 1),
      provenanceStatus: normalizeProvenanceStatus(r.provenance_status),
    }));

    const trendGroupsMap = new Map<
      string,
      {
        subjectId: string;
        subjectSlug: string;
        subjectName: string;
        displayOrder: number;
        points: UnifiedSubjectTrendPointDto[];
      }
    >();

    for (const r of (trendData ?? []) as unknown as Array<Record<string, unknown>>) {
      const subjectId = String(r.subject_id);
      if (query.subjectId && subjectId !== query.subjectId) {
        continue;
      }
      const actKind = normalizeActivityKind(r.activity_kind);
      const sourceCat = r.source_category === 'PRACTICE' ? 'PRACTICE' : 'MOCK';
      if (query.activityKind === 'MOCK_ONLY' && sourceCat !== 'MOCK') {
        continue;
      }
      if (query.activityKind === 'PRACTICE_ONLY' && sourceCat !== 'PRACTICE') {
        continue;
      }

      let group = trendGroupsMap.get(subjectId);
      if (!group) {
        group = {
          subjectId,
          subjectSlug: String(r.subject_slug),
          subjectName: String(r.subject_name),
          displayOrder: toNum(r.display_order || 999),
          points: [],
        };
        trendGroupsMap.set(subjectId, group);
      }

      group.points.push({
        id: String(r.id),
        activityKind: actKind,
        sourceCategory: sourceCat,
        title: String(r.title ?? 'Assessment'),
        evaluatedAt: String(r.evaluated_at ?? ''),
        scorePercentage: toNum(r.score_percentage),
        accuracyPercentage: toNum(r.accuracy_percentage),
        questionCount: toNum(r.question_count),
        correctCount: toNum(r.correct_count),
        incorrectCount: toNum(r.incorrect_count),
        unansweredCount: toNum(r.unanswered_count),
      });
    }

    const subjectTrendRows: UnifiedSubjectTrendRepoGroup[] = Array.from(
      trendGroupsMap.values()
    ).sort((a, b) =>
      a.displayOrder !== b.displayOrder
        ? a.displayOrder - b.displayOrder
        : a.subjectSlug.localeCompare(b.subjectSlug)
    );

    return {
      summary,
      historyItems,
      hasMoreHistory,
      subjectTrendRows,
    };
  }
}

export function createUnifiedStudentAnalyticsServiceForUser(
  actorUserId: string
): UnifiedStudentAnalyticsService {
  return new UnifiedStudentAnalyticsService(
    new SupabaseUnifiedStudentAnalyticsRepository(actorUserId)
  );
}
