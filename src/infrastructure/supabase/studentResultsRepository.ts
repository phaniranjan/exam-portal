import 'server-only';
import { createPrivilegedServiceRoleClient } from '@/lib/supabaseServer';
import {
  PUBLIC_EXAM_COLUMNS,
  PUBLIC_TEST_PAPER_COLUMNS,
  type EvaluatedAttemptReview,
} from '@/src/application/dto/exam';
import {
  StudentResultsService,
  type PersistedEvaluatedAttemptRecord,
  type StudentResultsRepository,
} from '@/src/application/services/studentResultsService';
import type { SectionScoreSummary } from '@/src/domain/assessment';
import {
  AttemptOwnershipError,
  type AttemptStatus,
  type SubmissionReason,
} from '@/src/domain/attempts';
import { createSupabaseAttemptSubmissionRepository } from '@/src/infrastructure/supabase/attemptSubmissionRepository';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RESULT_ATTEMPT_COLUMNS =
  'id, user_id, paper_id, status, submission_reason, started_at, submitted_at, evaluated_at';

const EVALUATION_SUMMARY_COLUMNS =
  'id, attempt_id, evaluation_revision, evaluation_reason, scoring_algorithm_version, total_score, raw_score, max_score, percentage, accuracy, correct_count, incorrect_count, unanswered_count, section_breakdown, evaluated_at';

function parseSectionBreakdown(raw: unknown): readonly SectionScoreSummary[] {
  if (!Array.isArray(raw)) return [];
  const parsed: SectionScoreSummary[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.section !== 'string') continue;
    parsed.push({
      section: obj.section,
      totalQuestions: Number(obj.totalQuestions ?? 0),
      correctCount: Number(obj.correctCount ?? 0),
      incorrectCount: Number(obj.incorrectCount ?? 0),
      unansweredCount: Number(obj.unansweredCount ?? 0),
      rawScore: Number(obj.rawScore ?? 0),
      maxScore: Number(obj.maxScore ?? 0),
      percentage: Number(obj.percentage ?? 0),
      accuracy: Number(obj.accuracy ?? 0),
    });
  }
  return parsed;
}

export class SupabaseStudentResultsRepository implements StudentResultsRepository {
  private readonly normalizedActorUserId: string;

  constructor(actorUserId: string) {
    const trimmed = actorUserId?.trim() ?? '';
    if (!trimmed) {
      throw new Error('Authenticated actorUserId is required for student results repository.');
    }
    this.normalizedActorUserId = trimmed;
  }

  private getServiceClient(reason: string) {
    return createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason,
      actorId: this.normalizedActorUserId,
    });
  }

  private assertOwnedAttemptRows(attemptRows: readonly Record<string, unknown>[]): void {
    for (const row of attemptRows) {
      const attemptOwnerId = row.user_id ? String(row.user_id) : null;
      if (!attemptOwnerId || attemptOwnerId !== this.normalizedActorUserId) {
        throw new AttemptOwnershipError(
          'You do not have permission to view this attempt result.'
        );
      }
    }
  }

  private async hydrateAttemptRecords(
    attemptRows: Array<Record<string, unknown>>
  ): Promise<PersistedEvaluatedAttemptRecord[]> {
    if (attemptRows.length === 0) return [];
    this.assertOwnedAttemptRows(attemptRows);

    const supabase = this.getServiceClient(
      'Load persisted evaluation summaries and exam metadata for authenticated student'
    );

    const attemptIds = attemptRows.map((a) => String(a.id));
    const paperIds = Array.from(new Set(attemptRows.map((a) => String(a.paper_id))));

    const [{ data: evalRows, error: evalErr }, { data: paperRows, error: paperErr }] =
      await Promise.all([
        supabase
          .from('attempt_evaluations')
          .select(EVALUATION_SUMMARY_COLUMNS)
          .in('attempt_id', attemptIds)
          .eq('is_current', true),
        supabase
          .from('test_papers')
          .select(PUBLIC_TEST_PAPER_COLUMNS)
          .in('id', paperIds),
      ]);

    if (evalErr) {
      throw new Error(`Failed to fetch attempt evaluations: ${evalErr.message}`);
    }
    if (paperErr) {
      throw new Error(`Failed to fetch test papers for results: ${paperErr.message}`);
    }

    const typedPapers = (paperRows ?? []) as unknown as Array<Record<string, unknown>>;
    const examIds = Array.from(new Set(typedPapers.map((p) => String(p.exam_id))));
    const examById = new Map<string, Record<string, unknown>>();

    if (examIds.length > 0) {
      const { data: examRows, error: examErr } = await supabase
        .from('exams')
        .select(PUBLIC_EXAM_COLUMNS)
        .in('id', examIds);
      if (examErr) {
        throw new Error(`Failed to fetch exam metadata for results: ${examErr.message}`);
      }
      for (const e of (examRows ?? []) as unknown as Array<Record<string, unknown>>) {
        examById.set(String(e.id), e);
      }
    }

    const evalByAttemptId = new Map<string, Record<string, unknown>>();
    for (const ev of (evalRows ?? []) as unknown as Array<Record<string, unknown>>) {
      evalByAttemptId.set(String(ev.attempt_id), ev);
    }

    const paperById = new Map<string, Record<string, unknown>>();
    for (const p of typedPapers) {
      paperById.set(String(p.id), p);
    }

    return attemptRows.map((att) => {
      const attemptId = String(att.id);
      const paperId = String(att.paper_id);
      const evalRow = evalByAttemptId.get(attemptId);
      const paperRow = paperById.get(paperId);
      const examId = paperRow ? String(paperRow.exam_id) : '';
      const examRow = examId ? examById.get(examId) : undefined;

      return {
        attemptId,
        userId: att.user_id ? String(att.user_id) : null,
        paperId,
        paperTitle: paperRow ? String(paperRow.title) : 'Examination Paper',
        paperYear: paperRow ? Number(paperRow.year) : 0,
        targetClass: paperRow ? Number(paperRow.target_class) : 6,
        examId,
        examSlug: examRow?.slug ? String(examRow.slug) : null,
        examName: examRow?.name ? String(examRow.name) : null,
        status: String(att.status) as AttemptStatus,
        submissionReason: att.submission_reason
          ? (String(att.submission_reason) as SubmissionReason)
          : null,
        startedAt: att.started_at ? String(att.started_at) : null,
        submittedAt: att.submitted_at ? String(att.submitted_at) : null,
        evaluatedAt: evalRow?.evaluated_at
          ? String(evalRow.evaluated_at)
          : att.evaluated_at
            ? String(att.evaluated_at)
            : null,
        evaluationId: evalRow ? String(evalRow.id) : null,
        evaluationRevision: evalRow ? Number(evalRow.evaluation_revision) : null,
        evaluationReason: evalRow ? String(evalRow.evaluation_reason) : null,
        scoringAlgorithmVersion: evalRow ? String(evalRow.scoring_algorithm_version) : null,
        totalScore: evalRow ? Number(evalRow.total_score) : null,
        rawScore: evalRow ? Number(evalRow.raw_score) : null,
        maxScore: evalRow ? Number(evalRow.max_score) : null,
        percentage: evalRow ? Number(evalRow.percentage) : null,
        accuracy: evalRow ? Number(evalRow.accuracy) : null,
        correctCount:
          evalRow && evalRow.correct_count !== null && evalRow.correct_count !== undefined
            ? Number(evalRow.correct_count)
            : null,
        incorrectCount:
          evalRow && evalRow.incorrect_count !== null && evalRow.incorrect_count !== undefined
            ? Number(evalRow.incorrect_count)
            : null,
        unansweredCount:
          evalRow && evalRow.unanswered_count !== null && evalRow.unanswered_count !== undefined
            ? Number(evalRow.unanswered_count)
            : null,
        sectionBreakdown: evalRow ? parseSectionBreakdown(evalRow.section_breakdown) : [],
      };
    });
  }

  async listEvaluatedAttemptsForStudent(
    studentUserId: string
  ): Promise<readonly PersistedEvaluatedAttemptRecord[]> {
    if (studentUserId.trim() !== this.normalizedActorUserId) {
      throw new AttemptOwnershipError(
        'Authenticated repository actor cannot list results for another student.'
      );
    }

    const supabase = this.getServiceClient(
      'List evaluated attempts owned by authenticated student'
    );
    const { data, error } = await supabase
      .from('user_attempts')
      .select(RESULT_ATTEMPT_COLUMNS)
      .eq('user_id', this.normalizedActorUserId)
      .eq('status', 'EVALUATED')
      .order('submitted_at', { ascending: false });

    if (error) {
      throw new Error(`Failed to fetch evaluated attempts: ${error.message}`);
    }

    const attemptRows = (data ?? []) as unknown as Array<Record<string, unknown>>;
    this.assertOwnedAttemptRows(attemptRows);
    return this.hydrateAttemptRecords(attemptRows);
  }

  async findAttemptResultRecord(
    attemptId: string
  ): Promise<PersistedEvaluatedAttemptRecord | null> {
    if (!UUID_REGEX.test(attemptId)) {
      return null;
    }
    const supabase = this.getServiceClient(
      'Look up attempt metadata for authenticated ownership verification'
    );
    const { data, error } = await supabase
      .from('user_attempts')
      .select(RESULT_ATTEMPT_COLUMNS)
      .eq('id', attemptId)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to look up attempt result: ${error.message}`);
    }
    if (!data) return null;

    const attemptRows = [data as unknown as Record<string, unknown>];
    this.assertOwnedAttemptRows(attemptRows);

    const hydrated = await this.hydrateAttemptRecords(attemptRows);
    return hydrated[0] ?? null;
  }

  async listEvaluatedAttemptsForStudentPaper(
    studentUserId: string,
    paperId: string
  ): Promise<readonly PersistedEvaluatedAttemptRecord[]> {
    if (studentUserId.trim() !== this.normalizedActorUserId) {
      throw new AttemptOwnershipError(
        'Authenticated repository actor cannot list paper history for another student.'
      );
    }

    const supabase = this.getServiceClient(
      'List student historical evaluated attempts for paper comparison'
    );
    const { data, error } = await supabase
      .from('user_attempts')
      .select(RESULT_ATTEMPT_COLUMNS)
      .eq('user_id', this.normalizedActorUserId)
      .eq('paper_id', paperId)
      .eq('status', 'EVALUATED')
      .order('submitted_at', { ascending: true });

    if (error) {
      throw new Error(`Failed to fetch paper attempt history: ${error.message}`);
    }

    const attemptRows = (data ?? []) as unknown as Array<Record<string, unknown>>;
    this.assertOwnedAttemptRows(attemptRows);
    return this.hydrateAttemptRecords(attemptRows);
  }

  async getCurrentEvaluationReviewForUser(
    attemptId: string,
    actorUserId: string
  ): Promise<EvaluatedAttemptReview | null> {
    if (actorUserId.trim() !== this.normalizedActorUserId) {
      throw new AttemptOwnershipError(
        'Authenticated repository actor cannot retrieve evaluation review for another student.'
      );
    }

    // Reuses existing fail-closed, ownership-enforcing historical answer-key review implementation.
    const submissionRepo = createSupabaseAttemptSubmissionRepository(this.normalizedActorUserId);
    return submissionRepo.getCurrentEvaluationReview(attemptId);
  }
}

export function createStudentResultsServiceForUser(
  actorUserId: string
): StudentResultsService {
  return new StudentResultsService(new SupabaseStudentResultsRepository(actorUserId));
}
