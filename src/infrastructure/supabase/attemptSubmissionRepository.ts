import 'server-only';
import { createPrivilegedServiceRoleClient } from '@/lib/supabaseServer';
import {
  PUBLIC_QUESTION_COLUMNS,
  normalizeOptionMap,
  type EvaluatedAttemptReview,
  type EvaluatedQuestionReview,
} from '@/src/application/dto/exam';
import {
  AttemptAlreadyEvaluatedError,
  AttemptNotFoundError,
  AttemptSubmissionService,
  IdempotencyConflictError,
  InvalidSubmissionInputError,
  PaperNotFoundError,
  SyncVersionConflictError,
  type AttemptSubmissionRepository,
  type FinalizeAttemptEvaluationTxInput,
  type FinalizeAttemptEvaluationTxResult,
  type ResumeExistingAttemptTxInput,
  type StartOrResumeAttemptTxInput,
  type StoredAttemptRecord,
  type StoredPaperRecord,
  type StoredQuestionWithAnswerKey,
  type SyncAttemptResponsesTxInput,
  type SyncResponsesResult,
} from '@/src/application/services/attemptSubmissionService';
import {
  AttemptExpiredError,
  AttemptOwnershipError,
  SessionConflictError,
  type AttemptStatus,
  type SubmissionReason,
} from '@/src/domain/attempts';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PAPER_COLUMNS =
  'id, exam_id, title, target_class, duration_minutes, total_marks, is_published, is_student_visible, paper_origin';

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
  'question_order',
  'question_option_orders',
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
  'question_id, answer_key_id, answer_key_revision, selected_option, is_correct, marks_awarded';

function parseQuestionOptionOrders(
  raw: unknown
): Record<string, string[]> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const result: Record<string, string[]> = {};
  for (const [qId, seq] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(seq)) {
      result[qId] = seq.map(String);
    }
  }
  return result;
}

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
    questionOrder: Array.isArray(row.question_order)
      ? row.question_order.map(String)
      : null,
    questionOptionOrders: parseQuestionOptionOrders(row.question_option_orders),
    lastSyncVersion: Number(row.last_sync_version ?? 0),
    score: Number(row.score ?? 0),
    maxScore: Number(row.max_score ?? 0),
    isSubmitted: Boolean(row.is_submitted),
    completedAt: row.completed_at ? String(row.completed_at) : null,
  };
}

function throwMappedRpcError(error: { code?: string; message?: string }): never {
  const code = error.code ?? '';
  const msg = error.message ?? 'Database RPC error';

  if (code === 'P0403') throw new AttemptOwnershipError(msg);
  if (code === 'P0404') {
    if (msg.toLowerCase().includes('paper')) throw new PaperNotFoundError(msg);
    throw new AttemptNotFoundError(msg);
  }
  if (code === 'P0400') throw new InvalidSubmissionInputError(msg);
  if (code === 'P0422') throw new AttemptExpiredError(msg);
  if (code === 'P0409') {
    const lower = msg.toLowerCase();
    if (lower.includes('sync version')) throw new SyncVersionConflictError(msg);
    if (lower.includes('session')) throw new SessionConflictError(msg);
    if (lower.includes('idempotency')) throw new IdempotencyConflictError(msg);
    throw new AttemptAlreadyEvaluatedError(msg);
  }

  throw new Error(msg);
}

/**
 * Privileged repository adapter for verified server-side attempt lifecycle,
 * protected answer-key scoring, and atomic PostgreSQL RPC evaluation persistence.
 *
 * SECURITY PRECONDITION:
 * Only instantiate after application-layer caller authentication (`authenticateRequest`)
 * has verified `actorUserId`.
 */
export function createSupabaseAttemptSubmissionRepository(
  actorUserId: string
): AttemptSubmissionRepository {
  const normalizedActorUserId = actorUserId?.trim() ?? '';
  if (!normalizedActorUserId) {
    throw new Error('Authenticated actorUserId is required for attempt submission repository.');
  }

  const client = createPrivilegedServiceRoleClient({
    authorizedBy: 'authenticated_owner',
    reason: 'Authenticated student attempt lifecycle, sync, protected answer-key scoring, and transactional evaluation persistence',
    actorId: normalizedActorUserId,
  });

  async function resolvePaperDuration(paperId: string): Promise<number> {
    const { data } = await client
      .from('test_papers')
      .select('duration_minutes')
      .eq('id', paperId)
      .maybeSingle();
    return Number((data as { duration_minutes?: number } | null)?.duration_minutes ?? 150);
  }

  async function hydrateAttemptTxResult(
    row: Record<string, unknown>,
    actorId: string
  ): Promise<{ resumed: boolean; attempt: StoredAttemptRecord }> {
    const startedAttemptId = String(row.attempt_id);
    let questionOrder: string[] | null = null;
    let questionOptionOrders: Record<string, string[]> | null = null;
    try {
      const { data: presRow } = await client
        .from('user_attempts')
        .select('question_order, question_option_orders')
        .eq('id', startedAttemptId)
        .maybeSingle();
      if (presRow && typeof presRow === 'object') {
        const typedPres = presRow as Record<string, unknown>;
        if (Array.isArray(typedPres.question_order)) {
          questionOrder = typedPres.question_order.map(String);
        }
        questionOptionOrders = parseQuestionOptionOrders(typedPres.question_option_orders);
      }
    } catch {
      // Optional column fallback for partial test stubs
    }

    return {
      resumed: Boolean(row.resumed),
      attempt: {
        id: startedAttemptId,
        userId: actorId,
        paperId: String(row.paper_id),
        durationMinutes: Number(row.duration_minutes),
        status: String(row.status) as AttemptStatus,
        createdAt: String(row.started_at),
        startedAt: String(row.started_at),
        expiresAt: String(row.expires_at),
        submittedAt: null,
        evaluatedAt: null,
        submissionReason: null,
        activeSessionToken: String(row.active_session_token),
        submitIdempotencyKey: null,
        submitRequestHash: null,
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
        questionOrder,
        questionOptionOrders,
        lastSyncVersion: Number(row.last_sync_version ?? 0),
        score: 0,
        maxScore: 0,
        isSubmitted: false,
        completedAt: null,
      },
    };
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
          .eq('is_student_visible', true)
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
            targetClass:
              row.target_class !== null && row.target_class !== undefined
                ? Number(row.target_class)
                : null,
            isPublished: Boolean(row.is_published),
            isStudentVisible:
              row.is_student_visible === undefined ? true : Boolean(row.is_student_visible),
            paperOrigin: row.paper_origin ? String(row.paper_origin) : null,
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
        .eq('is_student_visible', true)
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
        targetClass:
          row.target_class !== null && row.target_class !== undefined
            ? Number(row.target_class)
            : null,
        isPublished: Boolean(row.is_published),
        isStudentVisible:
          row.is_student_visible === undefined ? true : Boolean(row.is_student_visible),
        paperOrigin: row.paper_origin ? String(row.paper_origin) : null,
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

    async startOrResumeAttemptTx(
      input: StartOrResumeAttemptTxInput
    ): Promise<{ resumed: boolean; attempt: StoredAttemptRecord }> {
      const { data, error } = await client.rpc('start_or_resume_attempt_tx', {
        p_user_id: input.userId,
        p_paper_identifier: input.paperIdentifier,
        p_new_attempt_id: input.attemptId,
        p_new_session_token: input.activeSessionToken,
      });

      if (error) {
        throwMappedRpcError(error);
      }

      const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
      if (!row) {
        throw new Error('start_or_resume_attempt_tx returned no row.');
      }

      return hydrateAttemptTxResult(row, input.userId);
    },

    async resumeExistingAttemptTx(
      input: ResumeExistingAttemptTxInput
    ): Promise<{ resumed: boolean; attempt: StoredAttemptRecord }> {
      const { data, error } = await client.rpc('resume_existing_attempt_tx', {
        p_user_id: input.userId,
        p_paper_identifier: input.paperIdentifier,
        p_expected_attempt_id: input.expectedAttemptId,
      });

      if (error) {
        throwMappedRpcError(error);
      }

      const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
      if (!row) {
        throw new Error('resume_existing_attempt_tx returned no row.');
      }

      return hydrateAttemptTxResult(row, input.userId);
    },

    async syncAttemptResponsesTx(
      input: SyncAttemptResponsesTxInput
    ): Promise<SyncResponsesResult> {
      const { data, error } = await client.rpc('sync_attempt_responses_tx', {
        p_attempt_id: input.attemptId,
        p_user_id: input.actorUserId,
        p_session_token: input.sessionToken,
        p_expected_sync_version: input.expectedSyncVersion,
        p_responses: input.responses,
        p_palette_status: input.paletteStatus,
      });

      if (error) {
        throwMappedRpcError(error);
      }

      const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
      if (!row) {
        throw new Error('sync_attempt_responses_tx returned no row.');
      }

      return {
        attemptId: String(row.attempt_id),
        lastSyncVersion: Number(row.last_sync_version),
        syncedAt: String(row.synced_at),
        expiresAt: String(row.expires_at),
      };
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
        // Check GENERATED_MOCK / CURATED_CUSTOM pinned test_paper_questions -> question_versions
        const { data: tpqData, error: tpqError } = await client
          .from('test_paper_questions')
          .select('question_id, question_version_id, question_number, section_name, marks, negative_marks')
          .eq('paper_id', paperId)
          .order('question_number', { ascending: true });

        if (tpqError) {
          throw new Error(`Failed to load generated paper question links: ${tpqError.message}`);
        }
        const tpqRows = (tpqData ?? []) as unknown as Array<Record<string, unknown>>;
        if (tpqRows.length === 0) {
          return [];
        }

        const versionIds = tpqRows.map((r) => String(r.question_version_id));
        const [{ data: qvData, error: qvErr }, { data: vKeyData, error: vKeyErr }] =
          await Promise.all([
            client
              .from('question_versions')
              .select('id, question_id, question_text, options')
              .in('id', versionIds),
            client
              .from('question_answer_keys')
              .select(ANSWER_KEY_COLUMNS + ', question_version_id')
              .in('question_version_id', versionIds)
              .eq('is_current', true),
          ]);

        if (qvErr) throw new Error(`Failed to load pinned question versions: ${qvErr.message}`);
        if (vKeyErr) throw new Error(`Failed to load pinned answer keys: ${vKeyErr.message}`);

        const qvMap = new Map<string, Record<string, unknown>>();
        for (const r of (qvData ?? []) as unknown as Array<Record<string, unknown>>) {
          qvMap.set(String(r.id), r);
        }
        const keyByVersionId = new Map<string, Record<string, unknown>>();
        for (const k of (vKeyData ?? []) as unknown as Array<Record<string, unknown>>) {
          if (k.question_version_id) {
            keyByVersionId.set(String(k.question_version_id), k);
          }
        }

        return tpqRows.map((tpq) => {
          const qId = String(tpq.question_id);
          const qvId = String(tpq.question_version_id);
          const qvRow = qvMap.get(qvId);
          const keyRow = keyByVersionId.get(qvId);
          if (!qvRow || !keyRow) {
            throw new Error(
              `Missing pinned question_version or current answer key for question ${qId} (version ${qvId})`
            );
          }
          return {
            id: qId,
            paperId,
            questionNumber: Number(tpq.question_number),
            section: String(tpq.section_name),
            questionText: String(qvRow.question_text),
            options: normalizeOptionMap(qvRow.options),
            answerKeyId: String(keyRow.id),
            answerKeyRevision: Number(keyRow.revision_number),
            correctOption: String(keyRow.correct_option),
            marks: Number(tpq.marks ?? keyRow.marks ?? 1),
            negativeMarks: Number(tpq.negative_marks ?? keyRow.negative_marks ?? 0),
            explanation: keyRow.explanation ? String(keyRow.explanation) : null,
          };
        });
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

    async finalizeAttemptSubmissionAndEvaluationTx(
      input: FinalizeAttemptEvaluationTxInput
    ): Promise<FinalizeAttemptEvaluationTxResult> {
      const rpcItems = input.evaluationItems.map((item) => ({
        question_id: item.questionId,
        answer_key_id: item.answerKeyId,
        answer_key_revision: item.answerKeyRevision,
        selected_option: item.selectedOption,
        status: item.status,
        is_correct: item.isCorrect,
        marks_awarded: item.marksAwarded,
        max_marks: item.maxMarks,
      }));

      const { data, error } = await client.rpc(
        'finalize_attempt_submission_and_evaluation_tx',
        {
          p_attempt_id: input.attemptId,
          p_actor_user_id: input.actorUserId,
          p_session_token: input.sessionToken ?? '',
          p_idempotency_key: input.idempotencyKey,
          p_request_hash: input.requestHash,
          p_submission_reason: input.submissionReason,
          p_responses: input.responses,
          p_palette_status: input.paletteStatus,
          p_total_score: input.result.totalScore,
          p_raw_score: input.result.rawScore,
          p_max_score: input.result.maxScore,
          p_percentage: input.result.percentage,
          p_accuracy: input.result.accuracy,
          p_correct_count: input.result.correctCount,
          p_incorrect_count: input.result.incorrectCount,
          p_unanswered_count: input.result.unansweredCount,
          p_section_breakdown: input.result.sectionSummaries,
          p_evaluation_items: rpcItems,
        }
      );

      if (error) {
        throwMappedRpcError(error);
      }

      const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
      if (!row) {
        throw new Error('finalize_attempt_submission_and_evaluation_tx returned no row.');
      }

      const fullAttempt = await this.findAttemptById(input.attemptId);
      if (!fullAttempt) {
        throw new AttemptNotFoundError('Finalized attempt could not be reloaded.');
      }

      return {
        outcome:
          row.outcome === 'REPLAY_EVALUATED' ? 'REPLAY_EVALUATED' : 'EVALUATED',
        attempt: fullAttempt,
      };
    },

    async getCurrentEvaluationReview(
      attemptId: string
    ): Promise<EvaluatedAttemptReview | null> {
      const attempt = await this.findAttemptById(attemptId);
      if (!attempt) return null;

      if (!attempt.userId || attempt.userId !== normalizedActorUserId) {
        throw new AttemptOwnershipError(
          'Authenticated user does not own this attempt evaluation.'
        );
      }

      const { data: evalData, error: evalErr } = await client
        .from('attempt_evaluations')
        .select(EVALUATION_COLUMNS)
        .eq('attempt_id', attempt.id)
        .eq('is_current', true)
        .maybeSingle();

      if (evalErr) {
        throw new Error(`Failed to load attempt evaluation: ${evalErr.message}`);
      }
      if (!evalData) return null;

      const evalRow = evalData as unknown as Record<string, unknown>;
      if (String(evalRow.attempt_id) !== attempt.id) {
        throw new Error(
          `Attempt evaluation "${String(evalRow.id)}" does not match verified attempt "${attempt.id}".`
        );
      }
      const { data: itemsData, error: itemsErr } = await client
        .from('attempt_evaluation_items')
        .select(EVALUATION_ITEM_COLUMNS)
        .eq('evaluation_id', String(evalRow.id));

      if (itemsErr) {
        throw new Error(`Failed to load attempt evaluation items: ${itemsErr.message}`);
      }

      const { data: questionsData, error: qError } = await client
        .from('questions')
        .select(PUBLIC_QUESTION_COLUMNS)
        .eq('paper_id', attempt.paperId)
        .order('question_number', { ascending: true });

      if (qError) {
        throw new Error(`Failed to load paper questions for review: ${qError.message}`);
      }

      const questionById = new Map<string, Record<string, unknown>>();
      for (const qRow of (questionsData ?? []) as unknown as Array<Record<string, unknown>>) {
        questionById.set(String(qRow.id), qRow);
      }

      if (questionById.size === 0) {
        const { data: tpqData } = await client
          .from('test_paper_questions')
          .select('question_id, question_version_id, question_number, section_name')
          .eq('paper_id', attempt.paperId)
          .order('question_number', { ascending: true });
        const tpqRows = (tpqData ?? []) as unknown as Array<Record<string, unknown>>;
        const versionIds = tpqRows.map((r) => String(r.question_version_id));
        if (versionIds.length > 0) {
          const { data: qvRows } = await client
            .from('question_versions')
            .select('id, question_text, options')
            .in('id', versionIds);
          const qvById = new Map<string, Record<string, unknown>>();
          for (const qv of (qvRows ?? []) as unknown as Array<Record<string, unknown>>) {
            qvById.set(String(qv.id), qv);
          }
          for (const tpq of tpqRows) {
            const qv = qvById.get(String(tpq.question_version_id));
            if (qv) {
              questionById.set(String(tpq.question_id), {
                id: tpq.question_id,
                question_number: tpq.question_number,
                section: tpq.section_name,
                question_text: qv.question_text,
                options: qv.options,
              });
            }
          }
        }
      }

      const itemRows = (itemsData ?? []) as unknown as Array<Record<string, unknown>>;
      const keyIds = Array.from(
        new Set(itemRows.map((item) => String(item.answer_key_id)).filter((id) => id.length > 0))
      );

      const keyDetailsById = new Map<
        string,
        {
          question_id: string;
          revision_number: number;
          correct_option: string;
          explanation: string | null;
        }
      >();

      if (keyIds.length > 0) {
        const { data: exactKeys, error: exactKeysErr } = await client
          .from('question_answer_keys')
          .select('id, question_id, revision_number, correct_option, explanation')
          .in('id', keyIds);

        if (exactKeysErr) {
          throw new Error(
            `Failed to load historical answer-key revisions: ${exactKeysErr.message}`
          );
        }

        for (const k of (exactKeys ?? []) as unknown as Array<Record<string, unknown>>) {
          keyDetailsById.set(String(k.id), {
            question_id: String(k.question_id),
            revision_number: Number(k.revision_number),
            correct_option: String(k.correct_option),
            explanation: k.explanation ? String(k.explanation) : null,
          });
        }
      }

      const answerKey: EvaluatedQuestionReview[] = itemRows
        .map((evalItem) => {
          const questionId = String(evalItem.question_id);
          const answerKeyId = String(evalItem.answer_key_id);
          const expectedRevision = Number(evalItem.answer_key_revision);

          const questionRow = questionById.get(questionId);
          if (!questionRow) {
            throw new Error(
              `Evaluation item references missing question "${questionId}" on paper "${attempt.paperId}".`
            );
          }

          const pinnedKey = keyDetailsById.get(answerKeyId);
          if (
            !pinnedKey ||
            pinnedKey.question_id !== questionId ||
            pinnedKey.revision_number !== expectedRevision
          ) {
            throw new Error(
              `Historical answer-key revision "${answerKeyId}" (rev ${expectedRevision}) could not be loaded for question "${questionId}".`
            );
          }

          const optOrder = attempt.questionOptionOrders?.[questionId];
          return {
            questionId,
            questionNumber: Number(questionRow.question_number),
            section: String(questionRow.section),
            questionText: String(questionRow.question_text),
            userOption: evalItem.selected_option ? String(evalItem.selected_option) : null,
            correctOption: pinnedKey.correct_option,
            isCorrect: Boolean(evalItem.is_correct),
            marks: Number(evalItem.marks_awarded ?? 0),
            explanation: pinnedKey.explanation,
            ...(optOrder && optOrder.length > 0
              ? {
                  displayedOptionOrder: [...optOrder],
                  displayedOptions: normalizeOptionMap(questionRow.options),
                }
              : {}),
          };
        })
        .sort((a, b) => {
          if (attempt.questionOrder && attempt.questionOrder.length > 0) {
            const idxA = attempt.questionOrder.indexOf(a.questionId);
            const idxB = attempt.questionOrder.indexOf(b.questionId);
            if (idxA !== -1 && idxB !== -1) return idxA - idxB;
          }
          return a.questionNumber - b.questionNumber;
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
