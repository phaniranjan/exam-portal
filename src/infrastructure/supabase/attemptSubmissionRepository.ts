import 'server-only';
import { createPrivilegedServiceRoleClient } from '@/lib/supabaseServer';
import {
  PUBLIC_QUESTION_COLUMNS,
  normalizeOptionMap,
  type EvaluatedAttemptReview,
  type EvaluatedQuestionReview,
} from '@/src/application/dto/exam';
import {
  AttemptSubmissionService,
  type AttemptSubmissionRepository,
  type ClaimAttemptSubmittedInput,
  type ClaimAttemptSubmittedResult,
  type PersistEvaluationInput,
  type StoredAttemptRecord,
  type StoredPaperRecord,
  type StoredQuestionWithAnswerKey,
} from '@/src/application/services/attemptSubmissionService';
import type { AttemptStatus, SubmissionReason } from '@/src/domain/attempts';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PAPER_COLUMNS =
  'id, exam_id, title, duration_minutes, total_marks, is_published';

const ATTEMPT_COLUMNS = [
  'id',
  'user_id',
  'paper_id',
  'status',
  'submission_reason',
  'created_at',
  'started_at',
  'expires_at',
  'submitted_at',
  'evaluated_at',
  'active_session_token',
  'submit_idempotency_key',
  'submit_request_hash',
  'responses',
  'palette_status',
  'last_sync_version',
  'score',
  'max_score',
  'is_submitted',
  'completed_at',
].join(', ');

const ANSWER_KEY_COLUMNS =
  'id, question_id, revision_number, correct_option, marks, negative_marks, explanation';

const EVALUATION_COLUMNS =
  'id, attempt_id, total_score, max_score, percentage, correct_count, incorrect_count, unanswered_count, evaluated_at';

const EVALUATION_ITEM_COLUMNS =
  'question_id, answer_key_id, selected_option, is_correct, marks_awarded';

function mapAttemptRow(
  row: Record<string, unknown>,
  durationMinutes: number
): StoredAttemptRecord {
  return {
    id: String(row.id),
    userId: row.user_id ? String(row.user_id) : null,
    paperId: String(row.paper_id),
    durationMinutes,
    status: String(row.status) as AttemptStatus,
    createdAt: String(row.created_at),
    startedAt: row.started_at ? String(row.started_at) : null,
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    submittedAt: row.submitted_at ? String(row.submitted_at) : null,
    evaluatedAt: row.evaluated_at ? String(row.evaluated_at) : null,
    submissionReason: row.submission_reason
      ? (String(row.submission_reason) as SubmissionReason)
      : null,
    activeSessionToken: row.active_session_token
      ? String(row.active_session_token)
      : null,
    submitIdempotencyKey: row.submit_idempotency_key
      ? String(row.submit_idempotency_key)
      : null,
    submitRequestHash: row.submit_request_hash
      ? String(row.submit_request_hash)
      : null,
    responses:
      row.responses && typeof row.responses === 'object' && !Array.isArray(row.responses)
        ? (row.responses as Record<string, string>)
        : {},
    paletteStatus:
      row.palette_status &&
      typeof row.palette_status === 'object' &&
      !Array.isArray(row.palette_status)
        ? (row.palette_status as Record<string, string>)
        : {},
    lastSyncVersion: Number(row.last_sync_version ?? 0),
    score: Number(row.score ?? 0),
    maxScore: Number(row.max_score ?? 0),
    isSubmitted: Boolean(row.is_submitted),
    completedAt: row.completed_at ? String(row.completed_at) : null,
  };
}

/**
 * Privileged repository adapter for verified server-side attempt lifecycle,
 * protected answer-key scoring, and evaluation revision persistence.
 *
 * SECURITY PRECONDITION:
 * Only instantiate after application-layer caller authentication (`authenticateRequest`)
 * has verified `actorUserId`.
 */
export function createSupabaseAttemptSubmissionRepository(
  actorUserId: string
): AttemptSubmissionRepository {
  const client = createPrivilegedServiceRoleClient({
    authorizedBy: 'authenticated_owner',
    reason: 'Authenticated student attempt lifecycle, protected answer-key scoring, and evaluation persistence',
    actorId: actorUserId,
  });

  async function resolvePaperDuration(paperId: string): Promise<number> {
    const { data } = await client
      .from('test_papers')
      .select('duration_minutes')
      .eq('id', paperId)
      .maybeSingle();
    return Number((data as { duration_minutes?: number } | null)?.duration_minutes ?? 150);
  }

  return {
    async findPublishedPaperByIdentifier(identifier: string): Promise<StoredPaperRecord | null> {
      const normalized = identifier.trim();

      if (UUID_REGEX.test(normalized)) {
        const { data: paperById, error } = await client
          .from('test_papers')
          .select(PAPER_COLUMNS)
          .eq('id', normalized)
          .eq('is_published', true)
          .maybeSingle();

        if (error) {
          throw new Error(`Failed to resolve paper "${normalized}": ${error.message}`);
        }
        if (paperById) {
          const row = paperById as unknown as Record<string, unknown>;
          return {
            id: String(row.id),
            examId: String(row.exam_id),
            examSlug: null,
            title: String(row.title),
            durationMinutes: Number(row.duration_minutes),
            totalMarks: Number(row.total_marks),
            isPublished: Boolean(row.is_published),
          };
        }
      }

      const { data: examData, error: examError } = await client
        .from('exams')
        .select('id, slug')
        .eq('slug', normalized)
        .maybeSingle();

      if (examError) {
        throw new Error(`Failed to query exam slug "${normalized}": ${examError.message}`);
      }
      if (!examData) {
        return null;
      }

      const examRow = examData as { id: string; slug: string };
      const { data: paperByExam, error: paperError } = await client
        .from('test_papers')
        .select(PAPER_COLUMNS)
        .eq('exam_id', examRow.id)
        .eq('is_published', true)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (paperError) {
        throw new Error(`Failed to query published paper for "${normalized}": ${paperError.message}`);
      }
      if (!paperByExam) {
        return null;
      }

      const row = paperByExam as unknown as Record<string, unknown>;
      return {
        id: String(row.id),
        examId: String(row.exam_id),
        examSlug: examRow.slug,
        title: String(row.title),
        durationMinutes: Number(row.duration_minutes),
        totalMarks: Number(row.total_marks),
        isPublished: Boolean(row.is_published),
      };
    },

    async findAttemptById(attemptId: string): Promise<StoredAttemptRecord | null> {
      if (!UUID_REGEX.test(attemptId)) {
        return null;
      }
      const { data, error } = await client
        .from('user_attempts')
        .select(ATTEMPT_COLUMNS)
        .eq('id', attemptId)
        .maybeSingle();

      if (error) {
        throw new Error(`Failed to look up attempt "${attemptId}": ${error.message}`);
      }
      if (!data) return null;

      const row = data as unknown as Record<string, unknown>;
      const duration = await resolvePaperDuration(String(row.paper_id));
      return mapAttemptRow(row, duration);
    },

    async findActiveAttemptForUserPaper(
      userId: string,
      paperId: string
    ): Promise<StoredAttemptRecord | null> {
      const { data, error } = await client
        .from('user_attempts')
        .select(ATTEMPT_COLUMNS)
        .eq('user_id', userId)
        .eq('paper_id', paperId)
        .in('status', ['CREATED', 'IN_PROGRESS'])
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) {
        throw new Error(`Failed to look up active attempt: ${error.message}`);
      }
      if (!data) return null;

      const row = data as unknown as Record<string, unknown>;
      const duration = await resolvePaperDuration(paperId);
      return mapAttemptRow(row, duration);
    },

    async findAttemptByUserIdempotencyKey(
      userId: string,
      idempotencyKey: string
    ): Promise<StoredAttemptRecord | null> {
      const { data, error } = await client
        .from('user_attempts')
        .select(ATTEMPT_COLUMNS)
        .eq('user_id', userId)
        .eq('submit_idempotency_key', idempotencyKey)
        .maybeSingle();

      if (error) {
        throw new Error(`Failed to check idempotency key: ${error.message}`);
      }
      if (!data) return null;

      const row = data as unknown as Record<string, unknown>;
      const duration = await resolvePaperDuration(String(row.paper_id));
      return mapAttemptRow(row, duration);
    },

    async insertStartedAttempt(record: StoredAttemptRecord): Promise<StoredAttemptRecord> {
      const { data, error } = await client
        .from('user_attempts')
        .insert({
          id: record.id,
          user_id: record.userId,
          paper_id: record.paperId,
          status: 'IN_PROGRESS',
          created_at: record.createdAt,
          started_at: record.startedAt,
          expires_at: record.expiresAt,
          active_session_token: record.activeSessionToken,
          responses: record.responses,
          palette_status: record.paletteStatus,
          last_sync_version: record.lastSyncVersion,
          score: 0,
          max_score: record.maxScore,
          is_submitted: false,
        })
        .select(ATTEMPT_COLUMNS)
        .single();

      if (error || !data) {
        throw new Error(`Failed to persist started attempt: ${error?.message ?? 'no row'}`);
      }

      return mapAttemptRow(data as unknown as Record<string, unknown>, record.durationMinutes);
    },

    async listPaperQuestionsWithCurrentAnswerKeys(
      paperId: string
    ): Promise<StoredQuestionWithAnswerKey[]> {
      const { data: questionsData, error: qError } = await client
        .from('questions')
        .select(PUBLIC_QUESTION_COLUMNS)
        .eq('paper_id', paperId)
        .order('question_number', { ascending: true });

      if (qError) {
        throw new Error(`Failed to load paper questions: ${qError.message}`);
      }

      const questionRows = (questionsData ?? []) as unknown as Array<Record<string, unknown>>;
      if (questionRows.length === 0) {
        return [];
      }

      const questionIds = questionRows.map((q) => String(q.id));
      const { data: keyRowsData, error: kError } = await client
        .from('question_answer_keys')
        .select(ANSWER_KEY_COLUMNS)
        .in('question_id', questionIds)
        .eq('is_current', true);

      if (kError) {
        throw new Error(`Failed to load protected answer keys: ${kError.message}`);
      }

      const keysByQuestionId = new Map<string, Record<string, unknown>>();
      for (const kRow of (keyRowsData ?? []) as unknown as Array<Record<string, unknown>>) {
        keysByQuestionId.set(String(kRow.question_id), kRow);
      }

      return questionRows.map((q) => {
        const keyRow = keysByQuestionId.get(String(q.id));
        if (!keyRow) {
          throw new Error(
            `Missing current question_answer_keys revision for question ${String(q.id)}`
          );
        }
        return {
          id: String(q.id),
          paperId: String(q.paper_id),
          questionNumber: Number(q.question_number),
          section: String(q.section),
          questionText: String(q.question_text),
          options: normalizeOptionMap(q.options),
          answerKeyId: String(keyRow.id),
          answerKeyRevision: Number(keyRow.revision_number),
          correctOption: String(keyRow.correct_option),
          marks: Number(keyRow.marks ?? q.marks ?? 1),
          negativeMarks: Number(keyRow.negative_marks ?? q.negative_marks ?? 0),
          explanation: keyRow.explanation ? String(keyRow.explanation) : null,
        };
      });
    },

    async claimAttemptSubmitted(
      input: ClaimAttemptSubmittedInput
    ): Promise<ClaimAttemptSubmittedResult> {
      const { data, error } = await client
        .from('user_attempts')
        .update({
          status: 'SUBMITTED',
          submitted_at: input.submittedAt,
          submission_reason: input.submissionReason,
          submit_idempotency_key: input.idempotencyKey,
          submit_request_hash: input.requestHash,
          responses: input.responses,
          palette_status: input.paletteStatus,
          is_submitted: true,
          completed_at: input.submittedAt,
        })
        .eq('id', input.attemptId)
        .eq('status', 'IN_PROGRESS')
        .select(ATTEMPT_COLUMNS)
        .maybeSingle();

      if (error) {
        throw new Error(`Failed to claim attempt submission: ${error.message}`);
      }

      if (!data) {
        const latest = await this.findAttemptById(input.attemptId);
        return { claimed: false, latestAttempt: latest };
      }

      const row = data as unknown as Record<string, unknown>;
      const duration = await resolvePaperDuration(String(row.paper_id));
      return { claimed: true, attempt: mapAttemptRow(row, duration) };
    },

    async persistEvaluationAndFinalizeAttempt(
      input: PersistEvaluationInput
    ): Promise<StoredAttemptRecord> {
      const { data: existingEval } = await client
        .from('attempt_evaluations')
        .select('id')
        .eq('attempt_id', input.attemptId)
        .eq('evaluation_revision', 1)
        .maybeSingle();

      let evaluationId = (existingEval as { id: string } | null)?.id ?? null;

      if (!evaluationId) {
        const { data: insertedEval, error: evalError } = await client
          .from('attempt_evaluations')
          .insert({
            attempt_id: input.attemptId,
            evaluation_revision: 1,
            is_current: true,
            evaluation_reason: 'INITIAL_SUBMISSION',
            scoring_algorithm_version: 'assessment-v1',
            total_score: input.result.totalScore,
            raw_score: input.result.rawScore,
            max_score: input.result.maxScore,
            percentage: input.result.percentage,
            accuracy: input.result.accuracy,
            correct_count: input.result.correctCount,
            incorrect_count: input.result.incorrectCount,
            unanswered_count: input.result.unansweredCount,
            section_breakdown: input.result.sectionSummaries,
            triggered_by: input.actorUserId,
            evaluated_at: input.evaluatedAt,
          })
          .select('id')
          .single();

        if (evalError || !insertedEval) {
          throw new Error(
            `Failed to insert attempt evaluation: ${evalError?.message ?? 'no row'}`
          );
        }
        evaluationId = String((insertedEval as { id: string }).id);
      }

      const itemRows = input.evaluationItems.map((item) => ({
        evaluation_id: evaluationId,
        question_id: item.questionId,
        answer_key_id: item.answerKeyId,
        answer_key_revision: item.answerKeyRevision,
        selected_option: item.selectedOption,
        status: item.status,
        is_correct: item.isCorrect,
        marks_awarded: item.marksAwarded,
        max_marks: item.maxMarks,
      }));

      const { error: itemsError } = await client
        .from('attempt_evaluation_items')
        .upsert(itemRows, {
          onConflict: 'evaluation_id,question_id',
          ignoreDuplicates: true,
        });

      if (itemsError) {
        throw new Error(`Failed to persist evaluation items: ${itemsError.message}`);
      }

      const { data: finalizedRow, error: finalizeError } = await client
        .from('user_attempts')
        .update({
          status: 'EVALUATED',
          score: input.result.totalScore,
          max_score: input.result.maxScore,
          evaluated_at: input.evaluatedAt,
        })
        .eq('id', input.attemptId)
        .eq('status', 'SUBMITTED')
        .select(ATTEMPT_COLUMNS)
        .maybeSingle();

      if (finalizeError) {
        throw new Error(`Failed to finalize attempt evaluation: ${finalizeError.message}`);
      }

      if (finalizedRow) {
        const row = finalizedRow as unknown as Record<string, unknown>;
        const duration = await resolvePaperDuration(String(row.paper_id));
        return mapAttemptRow(row, duration);
      }

      const latest = await this.findAttemptById(input.attemptId);
      if (!latest) {
        throw new Error('Evaluated attempt disappeared during finalization.');
      }
      return latest;
    },

    async getCurrentEvaluationReview(
      attemptId: string
    ): Promise<EvaluatedAttemptReview | null> {
      const attempt = await this.findAttemptById(attemptId);
      if (!attempt) return null;

      const { data: evalData, error: evalErr } = await client
        .from('attempt_evaluations')
        .select(EVALUATION_COLUMNS)
        .eq('attempt_id', attemptId)
        .eq('is_current', true)
        .maybeSingle();

      if (evalErr) {
        throw new Error(`Failed to load attempt evaluation: ${evalErr.message}`);
      }
      if (!evalData) return null;

      const evalRow = evalData as unknown as Record<string, unknown>;
      const { data: itemsData, error: itemsErr } = await client
        .from('attempt_evaluation_items')
        .select(EVALUATION_ITEM_COLUMNS)
        .eq('evaluation_id', String(evalRow.id));

      if (itemsErr) {
        throw new Error(`Failed to load attempt evaluation items: ${itemsErr.message}`);
      }

      const questionsWithKeys = await this.listPaperQuestionsWithCurrentAnswerKeys(
        attempt.paperId
      );

      const itemRows = (itemsData ?? []) as unknown as Array<Record<string, unknown>>;
      const itemsByQuestionId = new Map(
        itemRows.map((item) => [String(item.question_id), item])
      );

      const keyIds = itemRows
        .map((item) => String(item.answer_key_id))
        .filter((id) => UUID_REGEX.test(id));
      const keyDetailsById = new Map<string, { correct_option: string; explanation: string | null }>();

      if (keyIds.length > 0) {
        const { data: exactKeys } = await client
          .from('question_answer_keys')
          .select('id, correct_option, explanation')
          .in('id', keyIds);
        for (const k of (exactKeys ?? []) as unknown as Array<Record<string, unknown>>) {
          keyDetailsById.set(String(k.id), {
            correct_option: String(k.correct_option),
            explanation: k.explanation ? String(k.explanation) : null,
          });
        }
      }

      const answerKey: EvaluatedQuestionReview[] = questionsWithKeys.map((q) => {
        const evalItem = itemsByQuestionId.get(q.id);
        const pinnedKey = evalItem
          ? keyDetailsById.get(String(evalItem.answer_key_id))
          : undefined;
        return {
          questionId: q.id,
          questionNumber: q.questionNumber,
          section: q.section,
          questionText: q.questionText,
          userOption: evalItem?.selected_option ? String(evalItem.selected_option) : null,
          correctOption: pinnedKey?.correct_option ?? q.correctOption,
          isCorrect: Boolean(evalItem?.is_correct ?? false),
          marks: Number(evalItem?.marks_awarded ?? 0),
          explanation: pinnedKey?.explanation ?? q.explanation,
        };
      });

      const startMs = attempt.startedAt ? Date.parse(attempt.startedAt) : 0;
      const submitMs = attempt.submittedAt ? Date.parse(attempt.submittedAt) : 0;
      const timeTakenSeconds =
        startMs > 0 && submitMs >= startMs ? Math.floor((submitMs - startMs) / 1000) : 0;

      return {
        attemptId: attempt.id,
        paperId: attempt.paperId,
        score: Number(evalRow.total_score ?? 0),
        maxScore: Number(evalRow.max_score ?? 0),
        percentage: Number(evalRow.percentage ?? 0),
        correctCount: Number(evalRow.correct_count ?? 0),
        incorrectCount: Number(evalRow.incorrect_count ?? 0),
        unansweredCount: Number(evalRow.unanswered_count ?? 0),
        timeTakenSeconds,
        answerKey,
      };
    },
  };
}

export function createSubmissionServiceForUser(
  actorUserId: string
): AttemptSubmissionService {
  const repo = createSupabaseAttemptSubmissionRepository(actorUserId);
  return new AttemptSubmissionService(repo);
}
