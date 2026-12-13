import 'server-only';
import { createPrivilegedServiceRoleClient } from '@/lib/supabaseServer';
import { normalizeOptionMap } from '@/src/application/dto/exam';
import type {
  PracticeSessionStatus,
  PracticeSessionSyncResultDto,
  PracticeSubmissionReason,
} from '@/src/application/dto/studentPracticeSessions';
import {
  InvalidPracticeSessionInputError,
  PracticeSessionConflictError,
  PracticeSessionExamClassMismatchError,
  PracticeSessionExpiredError,
  PracticeSessionNotFoundError,
  StudentPracticeSessionService,
  type PracticeQuestionBankItem,
  type PracticeSessionItemRecord,
  type PracticeSessionRecord,
  type PracticeSessionRepository,
} from '@/src/application/services/studentPracticeSessionService';
import { AttemptOwnershipError } from '@/src/domain/attempts';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SESSION_COLUMNS = [
  'id',
  'user_id',
  'exam_id',
  'target_class',
  'subject_id',
  'status',
  'submission_reason',
  'question_count',
  'duration_minutes',
  'started_at',
  'expires_at',
  'submitted_at',
  'evaluated_at',
  'active_session_token',
  'question_order',
  'question_option_orders',
  'responses',
  'last_sync_version',
  'submit_idempotency_key',
  'submit_request_hash',
  'total_score',
  'raw_score',
  'max_score',
  'percentage',
  'accuracy',
  'correct_count',
  'incorrect_count',
  'unanswered_count',
].join(', ');

const SESSION_ITEM_COLUMNS = [
  'question_id',
  'question_version_id',
  'position',
  'selected_option',
  'answer_key_id',
  'answer_key_revision',
  'status',
  'is_correct',
  'marks_awarded',
  'max_marks',
].join(', ');

const PUBLIC_QUESTION_VERSION_COLUMNS =
  'id, question_id, section_name, question_text, options, diagram_url';

const ANSWER_KEY_COLUMNS =
  'id, question_id, question_version_id, revision_number, correct_option, marks, negative_marks, explanation';

function parseOptionOrders(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const parsed: Record<string, string[]> = {};
  for (const [qId, seq] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(seq)) {
      parsed[qId] = seq.map(String);
    }
  }
  return parsed;
}

function parseResponsesMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim()) {
      out[k] = v.trim();
    }
  }
  return out;
}

function mapSessionItems(rows: readonly Record<string, unknown>[]): PracticeSessionItemRecord[] {
  return rows.map((row) => ({
    questionId: String(row.question_id),
    questionVersionId: String(row.question_version_id),
    position: Number(row.position ?? 0),
    selectedOption: row.selected_option ? String(row.selected_option) : null,
    answerKeyId: row.answer_key_id ? String(row.answer_key_id) : null,
    answerKeyRevision:
      row.answer_key_revision !== null && row.answer_key_revision !== undefined
        ? Number(row.answer_key_revision)
        : null,
    status:
      row.status === 'correct' || row.status === 'incorrect' || row.status === 'unanswered'
        ? row.status
        : null,
    isCorrect:
      typeof row.is_correct === 'boolean' ? row.is_correct : null,
    marksAwarded: Number(row.marks_awarded ?? 0),
    maxMarks: Number(row.max_marks ?? 0),
  }));
}

function throwMappedPracticeRpcError(error: { code?: string; message?: string }): never {
  const code = error.code ?? '';
  const msg = error.message ?? 'Database RPC error';

  if (code === 'P0400') {
    throw new InvalidPracticeSessionInputError(msg);
  }
  if (code === 'P0403') {
    throw new AttemptOwnershipError(msg);
  }
  if (code === 'P0404') {
    throw new PracticeSessionNotFoundError(msg);
  }
  if (code === 'P0409') {
    throw new PracticeSessionConflictError(msg);
  }
  if (code === 'P0422') {
    if (msg.toLowerCase().includes('does not support class')) {
      throw new PracticeSessionExamClassMismatchError(msg);
    }
    const idMatch = msg.match(/"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i);
    throw new PracticeSessionExpiredError(msg, idMatch?.[1]);
  }

  throw new Error(msg);
}

/**
 * Actor-bound privileged repository for Phase 3.3.3.3 Subject Practice Sessions.
 *
 * SECURITY BOUNDARY:
 * Must only be constructed after application-layer student session authentication
 * (`authenticateStudentRequest`). Uses service_role only after enforcing caller ownership.
 */
export class SupabaseStudentPracticeSessionRepository implements PracticeSessionRepository {
  private readonly normalizedActorUserId: string;

  constructor(actorUserId: string) {
    const trimmed = actorUserId?.trim() ?? '';
    if (!trimmed) {
      throw new Error('Authenticated actorUserId is required for practice session repository.');
    }
    this.normalizedActorUserId = trimmed;
  }

  private createClient(reason: string) {
    return createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason,
      actorId: this.normalizedActorUserId,
    });
  }

  private assertOwnerMatch(studentUserId: string): void {
    if (studentUserId.trim() !== this.normalizedActorUserId) {
      throw new AttemptOwnershipError(
        'Authenticated repository actor cannot operate on another student practice session.'
      );
    }
  }

  private async loadItemsForSession(
    client: ReturnType<typeof createPrivilegedServiceRoleClient>,
    sessionId: string
  ): Promise<PracticeSessionItemRecord[]> {
    const { data, error } = await client
      .from('student_practice_session_items')
      .select(SESSION_ITEM_COLUMNS)
      .eq('session_id', sessionId)
      .order('position', { ascending: true });

    if (error) {
      throw new Error(`Failed to fetch practice session items: ${error.message}`);
    }
    return mapSessionItems((data ?? []) as unknown as Record<string, unknown>[]);
  }

  private async resolveExamAndSubjectMetadata(
    client: ReturnType<typeof createPrivilegedServiceRoleClient>,
    examId: string,
    subjectId: string
  ): Promise<{ examSlug: string; examName: string; subjectSlug: string; subjectName: string }> {
    const [{ data: examRow, error: examErr }, { data: subjRow, error: subjErr }] =
      await Promise.all([
        client.from('exams').select('slug, name').eq('id', examId).maybeSingle(),
        client.from('subjects').select('slug, name').eq('id', subjectId).maybeSingle(),
      ]);

    if (examErr) {
      throw new Error(`Failed to resolve exam metadata: ${examErr.message}`);
    }
    if (subjErr) {
      throw new Error(`Failed to resolve subject metadata: ${subjErr.message}`);
    }

    const exam = examRow as { slug?: unknown; name?: unknown } | null;
    const subj = subjRow as { slug?: unknown; name?: unknown } | null;

    return {
      examSlug: String(exam?.slug ?? 'aissee'),
      examName: String(exam?.name ?? 'AISSEE'),
      subjectSlug: String(subj?.slug ?? 'subject'),
      subjectName: String(subj?.name ?? 'Subject'),
    };
  }

  private mapSessionRow(
    row: Record<string, unknown>,
    meta: { examSlug: string; examName: string; subjectSlug: string; subjectName: string },
    items: readonly PracticeSessionItemRecord[]
  ): PracticeSessionRecord {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      examId: String(row.exam_id),
      examSlug: meta.examSlug,
      examName: meta.examName,
      targetClass: Number(row.target_class) === 9 ? 9 : 6,
      subjectId: String(row.subject_id),
      subjectSlug: meta.subjectSlug,
      subjectName: meta.subjectName,
      status: String(row.status) as PracticeSessionStatus,
      submissionReason:
        row.submission_reason === 'USER_SUBMITTED' || row.submission_reason === 'TIME_EXPIRED'
          ? row.submission_reason
          : null,
      questionCount: Number(row.question_count ?? items.length),
      durationMinutes: Number(row.duration_minutes ?? 10),
      startedAt: String(row.started_at),
      expiresAt: String(row.expires_at),
      submittedAt: row.submitted_at ? String(row.submitted_at) : null,
      evaluatedAt: row.evaluated_at ? String(row.evaluated_at) : null,
      activeSessionToken: String(row.active_session_token),
      questionOrder: Array.isArray(row.question_order)
        ? row.question_order.map(String)
        : items.map((i) => i.questionId),
      questionOptionOrders: parseOptionOrders(row.question_option_orders),
      responses: parseResponsesMap(row.responses),
      lastSyncVersion: Number(row.last_sync_version ?? 0),
      submitIdempotencyKey: row.submit_idempotency_key ? String(row.submit_idempotency_key) : null,
      submitRequestHash: row.submit_request_hash ? String(row.submit_request_hash) : null,
      totalScore: Number(row.total_score ?? 0),
      rawScore: Number(row.raw_score ?? 0),
      maxScore: Number(row.max_score ?? 0),
      percentage: Number(row.percentage ?? 0),
      accuracy: Number(row.accuracy ?? 0),
      correctCount: Number(row.correct_count ?? 0),
      incorrectCount: Number(row.incorrect_count ?? 0),
      unansweredCount: Number(row.unanswered_count ?? 0),
      items,
    };
  }

  async startOrResumeSessionTx(params: {
    studentUserId: string;
    examSlug: string;
    targetClass: 6 | 9;
    subjectId: string;
    questionCount: number;
    newSessionId: string;
    newSessionToken: string;
  }): Promise<{ resumed: boolean; session: PracticeSessionRecord }> {
    this.assertOwnerMatch(params.studentUserId);
    if (!UUID_REGEX.test(params.subjectId.trim())) {
      throw new InvalidPracticeSessionInputError('subjectId must be a valid UUID.');
    }

    const client = this.createClient(
      'Start or resume server-authoritative subject practice session via RPC'
    );

    const { data, error } = await client.rpc('start_or_resume_practice_session_tx', {
      p_user_id: this.normalizedActorUserId,
      p_exam_slug: params.examSlug,
      p_target_class: params.targetClass,
      p_subject_id: params.subjectId.trim(),
      p_requested_count: params.questionCount,
      p_new_session_id: params.newSessionId,
      p_new_session_token: params.newSessionToken,
    });

    if (error) {
      throwMappedPracticeRpcError(error);
    }

    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    if (rows.length === 0) {
      throw new Error('Practice session start RPC returned no data.');
    }

    const row = rows[0]!;
    const sessionId = String(row.session_id);
    const items = await this.loadItemsForSession(client, sessionId);

    const session: PracticeSessionRecord = {
      id: sessionId,
      userId: String(row.user_id),
      examId: String(row.exam_id),
      examSlug: String(row.exam_slug),
      examName: String(row.exam_name),
      targetClass: Number(row.target_class) === 9 ? 9 : 6,
      subjectId: String(row.subject_id),
      subjectSlug: String(row.subject_slug),
      subjectName: String(row.subject_name),
      status: String(row.status) as PracticeSessionStatus,
      submissionReason: null,
      questionCount: Number(row.question_count ?? items.length),
      durationMinutes: Number(row.duration_minutes ?? 10),
      startedAt: String(row.started_at),
      expiresAt: String(row.expires_at),
      submittedAt: null,
      evaluatedAt: null,
      activeSessionToken: String(row.active_session_token),
      questionOrder: Array.isArray(row.question_order)
        ? row.question_order.map(String)
        : items.map((i) => i.questionId),
      questionOptionOrders: parseOptionOrders(row.question_option_orders),
      responses: parseResponsesMap(row.responses),
      lastSyncVersion: Number(row.last_sync_version ?? 0),
      submitIdempotencyKey: null,
      submitRequestHash: null,
      totalScore: 0,
      rawScore: 0,
      maxScore: Number(row.max_score ?? 0),
      percentage: 0,
      accuracy: 0,
      correctCount: 0,
      incorrectCount: 0,
      unansweredCount: 0,
      items,
    };

    return {
      resumed: Boolean(row.resumed),
      session,
    };
  }

  async getSessionByIdForOwner(
    sessionId: string,
    studentUserId: string
  ): Promise<PracticeSessionRecord | null> {
    this.assertOwnerMatch(studentUserId);
    if (!UUID_REGEX.test(sessionId.trim())) {
      return null;
    }

    const client = this.createClient('Load owner-verified student practice session record');
    const { data, error } = await client
      .from('student_practice_sessions')
      .select(SESSION_COLUMNS)
      .eq('id', sessionId.trim())
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to fetch practice session: ${error.message}`);
    }
    if (!data) {
      return null;
    }

    const row = data as unknown as Record<string, unknown>;
    if (String(row.user_id) !== this.normalizedActorUserId) {
      throw new AttemptOwnershipError('Cannot access another student practice session.');
    }

    const [meta, items] = await Promise.all([
      this.resolveExamAndSubjectMetadata(client, String(row.exam_id), String(row.subject_id)),
      this.loadItemsForSession(client, String(row.id)),
    ]);

    return this.mapSessionRow(row, meta, items);
  }

  async loadPinnedPublicQuestions(
    sessionId: string
  ): Promise<
    readonly Omit<
      PracticeQuestionBankItem,
      'answerKeyId' | 'answerKeyRevision' | 'correctOption' | 'negativeMarks' | 'explanation'
    >[]
  > {
    if (!UUID_REGEX.test(sessionId.trim())) {
      return [];
    }

    const client = this.createClient(
      'Load public pinned question versions (no answer keys) for practice session'
    );
    const items = await this.loadItemsForSession(client, sessionId.trim());
    if (items.length === 0) {
      return [];
    }

    const versionIds = Array.from(new Set(items.map((i) => i.questionVersionId)));
    const { data: qvRows, error: qvErr } = await client
      .from('question_versions')
      .select(PUBLIC_QUESTION_VERSION_COLUMNS)
      .in('id', versionIds);

    if (qvErr) {
      throw new Error(`Failed to fetch pinned practice question versions: ${qvErr.message}`);
    }

    const qvMap = new Map<string, Record<string, unknown>>();
    for (const r of (qvRows ?? []) as unknown as Record<string, unknown>[]) {
      qvMap.set(String(r.id), r);
    }

    return items.map((item) => {
      const qv = qvMap.get(item.questionVersionId);
      if (!qv) {
        throw new Error(`Pinned question version "${item.questionVersionId}" not found.`);
      }
      return {
        questionId: item.questionId,
        questionVersionId: item.questionVersionId,
        questionNumber: item.position,
        sectionName: String(qv.section_name ?? 'Subject Practice'),
        questionText: String(qv.question_text ?? ''),
        diagramUrl: qv.diagram_url ? String(qv.diagram_url) : null,
        options: normalizeOptionMap(qv.options),
        marks: item.maxMarks,
      };
    });
  }

  async loadPinnedAnswerKeysForEvaluation(
    sessionId: string
  ): Promise<readonly PracticeQuestionBankItem[]> {
    if (!UUID_REGEX.test(sessionId.trim())) {
      return [];
    }

    const client = this.createClient(
      'Load pinned question versions and protected answer keys for server-side practice evaluation'
    );
    const items = await this.loadItemsForSession(client, sessionId.trim());
    if (items.length === 0) {
      return [];
    }

    const versionIds = Array.from(new Set(items.map((i) => i.questionVersionId)));
    const { data: qvRows, error: qvErr } = await client
      .from('question_versions')
      .select(PUBLIC_QUESTION_VERSION_COLUMNS)
      .in('id', versionIds);

    if (qvErr) {
      throw new Error(`Failed to fetch pinned question versions: ${qvErr.message}`);
    }

    const explicitKeyIds = Array.from(
      new Set(items.map((i) => i.answerKeyId).filter((id): id is string => Boolean(id)))
    );

    let keyRows: Record<string, unknown>[] = [];
    if (explicitKeyIds.length === items.length) {
      const { data, error } = await client
        .from('question_answer_keys')
        .select(ANSWER_KEY_COLUMNS)
        .in('id', explicitKeyIds);
      if (error) {
        throw new Error(`Failed to fetch evaluated answer keys: ${error.message}`);
      }
      keyRows = (data ?? []) as unknown as Record<string, unknown>[];
    } else {
      const { data, error } = await client
        .from('question_answer_keys')
        .select(ANSWER_KEY_COLUMNS)
        .in('question_version_id', versionIds)
        .eq('is_current', true);
      if (error) {
        throw new Error(`Failed to fetch current answer keys for evaluation: ${error.message}`);
      }
      keyRows = (data ?? []) as unknown as Record<string, unknown>[];
    }

    const qvMap = new Map<string, Record<string, unknown>>();
    for (const r of (qvRows ?? []) as unknown as Record<string, unknown>[]) {
      qvMap.set(String(r.id), r);
    }

    const keyById = new Map<string, Record<string, unknown>>();
    const keyByVersionId = new Map<string, Record<string, unknown>>();
    for (const k of keyRows) {
      keyById.set(String(k.id), k);
      if (k.question_version_id) {
        keyByVersionId.set(String(k.question_version_id), k);
      }
    }

    return items.map((item) => {
      const qv = qvMap.get(item.questionVersionId);
      if (!qv) {
        throw new Error(`Pinned question version "${item.questionVersionId}" not found.`);
      }
      const key =
        (item.answerKeyId ? keyById.get(item.answerKeyId) : undefined) ??
        keyByVersionId.get(item.questionVersionId);
      if (!key || String(key.question_id) !== item.questionId) {
        throw new Error(
          `Pinned answer key missing for question "${item.questionId}" version "${item.questionVersionId}".`
        );
      }
      return {
        questionId: item.questionId,
        questionVersionId: item.questionVersionId,
        questionNumber: item.position,
        sectionName: String(qv.section_name ?? 'Subject Practice'),
        questionText: String(qv.question_text ?? ''),
        diagramUrl: qv.diagram_url ? String(qv.diagram_url) : null,
        options: normalizeOptionMap(qv.options),
        answerKeyId: String(key.id),
        answerKeyRevision: Number(key.revision_number ?? 1),
        correctOption: String(key.correct_option).trim().toUpperCase(),
        marks: Number(key.marks ?? item.maxMarks),
        negativeMarks: Number(key.negative_marks ?? 0),
        explanation: key.explanation ? String(key.explanation) : null,
      };
    });
  }

  async syncResponsesTx(params: {
    sessionId: string;
    studentUserId: string;
    sessionToken: string;
    expectedSyncVersion: number;
    responses: Readonly<Record<string, string>>;
  }): Promise<PracticeSessionSyncResultDto> {
    this.assertOwnerMatch(params.studentUserId);
    if (!UUID_REGEX.test(params.sessionId.trim())) {
      throw new PracticeSessionNotFoundError();
    }

    const client = this.createClient('Synchronize student practice session responses via RPC');
    const { data, error } = await client.rpc('sync_practice_session_responses_tx', {
      p_session_id: params.sessionId.trim(),
      p_user_id: this.normalizedActorUserId,
      p_session_token: params.sessionToken,
      p_expected_sync_version: params.expectedSyncVersion,
      p_responses: params.responses,
    });

    if (error) {
      throwMappedPracticeRpcError(error);
    }

    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    if (rows.length === 0) {
      throw new Error('Practice response sync RPC returned no data.');
    }
    const row = rows[0]!;
    return {
      sessionId: String(row.session_id),
      lastSyncVersion: Number(row.last_sync_version),
      syncedAt: String(row.synced_at),
      expiresAt: String(row.expires_at),
    };
  }

  async finalizeEvaluationTx(params: {
    sessionId: string;
    actorUserId: string;
    sessionToken?: string;
    idempotencyKey: string;
    requestHash: string;
    submissionReason: PracticeSubmissionReason;
    responses: Readonly<Record<string, string>>;
    totalScore: number;
    rawScore: number;
    maxScore: number;
    percentage: number;
    accuracy: number;
    correctCount: number;
    incorrectCount: number;
    unansweredCount: number;
    items: readonly PracticeSessionItemRecord[];
  }): Promise<{
    outcome: 'EVALUATED' | 'IDEMPOTENT_REPLAY';
    session: PracticeSessionRecord;
  }> {
    this.assertOwnerMatch(params.actorUserId);
    if (!UUID_REGEX.test(params.sessionId.trim())) {
      throw new PracticeSessionNotFoundError();
    }

    const client = this.createClient(
      'Finalize server-side practice session evaluation transactionally via RPC'
    );

    const payloadItems = params.items.map((item) => ({
      question_id: item.questionId,
      answer_key_id: item.answerKeyId,
      answer_key_revision: item.answerKeyRevision,
      selected_option: item.selectedOption,
      status: item.status,
      is_correct: item.isCorrect,
      marks_awarded: item.marksAwarded,
      max_marks: item.maxMarks,
    }));

    const { data, error } = await client.rpc('finalize_practice_session_evaluation_tx', {
      p_session_id: params.sessionId.trim(),
      p_actor_user_id: this.normalizedActorUserId,
      p_session_token: params.sessionToken ?? '',
      p_idempotency_key: params.idempotencyKey,
      p_request_hash: params.requestHash,
      p_submission_reason: params.submissionReason,
      p_responses: params.responses,
      p_total_score: params.totalScore,
      p_raw_score: params.rawScore,
      p_max_score: params.maxScore,
      p_percentage: params.percentage,
      p_accuracy: params.accuracy,
      p_correct_count: params.correctCount,
      p_incorrect_count: params.incorrectCount,
      p_unanswered_count: params.unansweredCount,
      p_evaluated_items: payloadItems,
    });

    if (error) {
      throwMappedPracticeRpcError(error);
    }

    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    if (rows.length === 0) {
      throw new Error('Practice evaluation RPC returned no data.');
    }

    const resultRow = rows[0]!;
    const outcome =
      resultRow.outcome === 'IDEMPOTENT_REPLAY' ? 'IDEMPOTENT_REPLAY' : 'EVALUATED';

    const hydrated = await this.getSessionByIdForOwner(
      params.sessionId.trim(),
      this.normalizedActorUserId
    );
    if (!hydrated) {
      throw new PracticeSessionNotFoundError();
    }

    return {
      outcome,
      session: hydrated,
    };
  }
}

export function createStudentPracticeSessionServiceForUser(
  actorUserId: string
): StudentPracticeSessionService {
  return new StudentPracticeSessionService(
    new SupabaseStudentPracticeSessionRepository(actorUserId)
  );
}
