import 'server-only';
import { createPrivilegedServiceRoleClient } from '@/lib/supabaseServer';
import type { AdminQuestionAnswerKeyDto } from '@/src/application/dto/admin';
import {
  AdminAuthoringService,
  type AdminAuthoringRepository,
  type CreateQuestionPersistenceInput,
  type CreateQuestionVersionPersistenceInput,
  type StoredQuestionVersionWithKey,
} from '@/src/application/services/adminAuthoringService';
import {
  AdminAuthService,
  type AdminAuthRepository,
  type StoredStaffProfileRecord,
} from '@/src/application/services/adminAuthService';
import {
  AdminFoundationService,
  type AdminFoundationRepository,
  type CreateExamInput,
  type CreateExamSectionInput,
  type CreateSubjectInput,
} from '@/src/application/services/adminFoundationService';
import {
  AdminHistoricalPaperService,
  type AdminHistoricalPaperRepository,
  type CreateHistoricalPaperPersistenceInput,
  type LinkQuestionToPaperPersistenceInput,
  type PaginatedHistoricalPapersResult,
  type UpdateHistoricalPaperPersistenceInput,
} from '@/src/application/services/adminHistoricalPaperService';
import {
  AdminIngestionService,
  type AdminIngestionRepository,
  type CreateBatchDocumentAndJobInput,
} from '@/src/application/services/adminIngestionService';
import {
  AdminConflictError,
  AdminNotFoundError,
  buildHistoricalPaperPagination,
  FourEyesViolationError,
  InvalidAdminInputError,
  InvalidLifecycleTransitionError,
  type AdminAuditLogEntry,
  type AdminAuditLogInput,
  type AdminExamSectionSummary,
  type AdminExamSummary,
  type AdminSubjectSummary,
  type HistoricalPaperQuestionProvenance,
  type HistoricalPaperRecord,
  type NormalizedHistoricalPaperFilter,
  type OriginProvenanceType,
  type PaperLanguageCode,
  type PaperLifecycleStatus,
  type PaperOrigin,
  type QuestionDifficulty,
  type QuestionLifecycleStatus,
  type QuestionOriginSource,
  type QuestionVersionRecord,
  type StaffRole,
  type TransitionHistoricalPaperResult,
  type TransitionLifecycleResult,
} from '@/src/domain/admin';
import type {
  DiagramBoundingBox,
  DraftReviewStatus,
  DuplicateResolutionMode,
  ExtractedQuestionDraftRecord,
  ExtractionOrigin,
  IngestionBatchRecord,
  IngestionBatchStatus,
  IngestionJobRecord,
  IngestionJobStatus,
  PdfKind,
  SourceDocumentRecord,
} from '@/src/domain/admin/ingestion';
import { SupabaseIngestionStorageAdapter } from '@/src/infrastructure/supabase/ingestionStorage';

const STAFF_PROFILE_COLUMNS =
  'id, account_type, auth_provider, external_subject_id, display_name, account_status';
const EXAM_COLUMNS = 'id, slug, name, target_classes, created_at';
const SUBJECT_COLUMNS = 'id, exam_id, target_class, slug, name, display_order, is_active, created_at';
const SECTION_COLUMNS =
  'id, exam_id, target_class, subject_id, slug, name, display_order, default_question_count, default_marks_per_question, is_active, created_at';
const QUESTION_VERSION_COLUMNS = [
  'id',
  'question_id',
  'version_number',
  'exam_id',
  'target_class',
  'subject_id',
  'section_id',
  'section_name',
  'topic_label',
  'difficulty',
  'question_type',
  'origin_source',
  'ai_confidence_score',
  'lifecycle_status',
  'question_text',
  'options',
  'diagram_url',
  'origin_year',
  'prepared_by',
  'reviewed_by',
  'approved_by',
  'published_by',
  'review_notes',
  'submitted_for_review_at',
  'approved_at',
  'published_at',
  'retired_at',
  'created_at',
  'updated_at',
].join(', ');
const AUDIT_LOG_COLUMNS = 'id, actor_user_id, actor_role, action, target_type, target_id, created_at';
const QUESTION_ANSWER_KEY_COLUMNS =
  'id, question_id, question_version_id, revision_number, is_current, correct_option, marks, negative_marks, explanation';
const HISTORICAL_PAPER_COLUMNS = [
  'id',
  'exam_id',
  'target_class',
  'title',
  'year',
  'session_label',
  'paper_set_code',
  'language_code',
  'official_source',
  'official_source_url',
  'provenance_notes',
  'source_checksum_sha256',
  'origin_provenance_type',
  'paper_origin',
  'duration_minutes',
  'total_marks',
  'sections',
  'lifecycle_status',
  'is_published',
  'prepared_by',
  'reviewed_by',
  'approved_by',
  'published_by',
  'archived_by',
  'review_notes',
  'submitted_for_review_at',
  'approved_at',
  'published_at',
  'archived_at',
  'created_at',
  'updated_at',
].join(', ');
const SAFE_PAPER_QUESTION_COLUMNS = 'id, paper_id, question_number, section, question_text, created_at';
const SAFE_PAPER_VERSION_PROVENANCE_COLUMNS =
  'id, question_id, version_number, section_name, question_text, origin_source, origin_year, lifecycle_status';
const INGESTION_BATCH_COLUMNS =
  'id, name, description, total_documents, status, created_by, cancelled_by, cancelled_at, created_at, updated_at, completed_at';
const SOURCE_DOCUMENT_COLUMNS = [
  'id',
  'batch_id',
  'exam_id',
  'target_class',
  'year',
  'language_code',
  'historical_paper_id',
  'original_filename',
  'storage_bucket',
  'storage_object_path',
  'mime_type',
  'file_size_bytes',
  'sha256_checksum',
  'reprocess_revision',
  'page_count',
  'pdf_kind',
  'official_source',
  'official_source_url',
  'copyright_verified',
  'rights_notes',
  'duplicate_resolution',
  'uploaded_by',
  'created_at',
  'updated_at',
].join(', ');
const INGESTION_JOB_COLUMNS = [
  'id',
  'batch_id',
  'source_document_id',
  'status',
  'attempt_count',
  'max_attempts',
  'next_retry_at',
  'worker_id',
  'lease_expires_at',
  'last_heartbeat_at',
  'error_code',
  'error_message',
  'extraction_summary_json',
  'started_at',
  'completed_at',
  'created_at',
  'updated_at',
].join(', ');
const EXTRACTED_QUESTION_COLUMNS = [
  'id',
  'batch_id',
  'source_document_id',
  'ingestion_job_id',
  'extraction_origin',
  'source_page',
  'question_number',
  'page_image_path',
  'bbox_json',
  'cropped_diagram_path',
  'raw_extraction_json',
  'question_text',
  'options',
  'suggested_correct_option',
  'suggested_marks',
  'suggested_negative_marks',
  'suggested_explanation',
  'passage_text',
  'language_code',
  'suggested_subject_id',
  'suggested_section_id',
  'suggested_topic_label',
  'suggested_difficulty',
  'confidence_score',
  'text_fingerprint',
  'near_duplicate_candidate_ids',
  'extraction_flags',
  'validation_errors',
  'review_status',
  'prepared_by',
  'reviewed_by',
  'approved_by',
  'review_notes',
  'reviewed_at',
  'approved_at',
  'promoted_question_id',
  'promoted_question_version_id',
  'created_at',
  'updated_at',
].join(', ');

function mapAdminDbError(err: { code?: string; message?: string }): Error {
  const code = err.code ?? '';
  const msg = err.message ?? 'Admin persistence operation failed.';
  if (code === '40001' || code === '23505') return new AdminConflictError(msg);
  if (code === 'P0002') return new AdminNotFoundError(msg);
  if (code === '23514' && /four[_-\s]?eyes/i.test(msg)) {
    return new FourEyesViolationError(msg);
  }
  if (code === '22023') return new InvalidLifecycleTransitionError(msg);
  if (code === '23503' || code === '23514') return new InvalidAdminInputError(msg);
  return new Error(msg);
}

function mapAnswerKeyRow(
  row: Record<string, unknown>,
  fallbackVersionId: string
): AdminQuestionAnswerKeyDto {
  return {
    id: String(row.id),
    questionVersionId: row.question_version_id
      ? String(row.question_version_id)
      : fallbackVersionId,
    revisionNumber: Number(row.revision_number ?? 1),
    isCurrent: Boolean(row.is_current),
    correctOption: String(row.correct_option),
    marks: Number(row.marks ?? 1),
    negativeMarks: Number(row.negative_marks ?? 0),
    explanation: row.explanation ? String(row.explanation) : null,
  };
}

async function hydrateQuestionVersionRows(
  client: ReturnType<typeof createPrivilegedServiceRoleClient>,
  rows: readonly Record<string, unknown>[]
): Promise<QuestionVersionRecord[]> {
  if (rows.length === 0) return [];
  const [{ data: examsData }, { data: subjectsData }] = await Promise.all([
    client.from('exams').select('id, slug, name'),
    client.from('subjects').select('id, name'),
  ]);

  const examById = new Map<string, { slug: string; name: string }>();
  for (const e of (examsData ?? []) as unknown as Array<Record<string, unknown>>) {
    examById.set(String(e.id), { slug: String(e.slug), name: String(e.name) });
  }
  const subjectNameById = new Map<string, string>();
  for (const s of (subjectsData ?? []) as unknown as Array<Record<string, unknown>>) {
    subjectNameById.set(String(s.id), String(s.name));
  }

  return rows.map((row) => {
    const exam = examById.get(String(row.exam_id));
    const subjectId = row.subject_id ? String(row.subject_id) : null;
    return {
      id: String(row.id),
      questionId: String(row.question_id),
      versionNumber: Number(row.version_number),
      examId: String(row.exam_id),
      examSlug: exam?.slug ?? null,
      examName: exam?.name ?? null,
      targetClass: Number(row.target_class) === 9 ? 9 : 6,
      subjectId,
      subjectName: subjectId ? (subjectNameById.get(subjectId) ?? null) : null,
      sectionId: row.section_id ? String(row.section_id) : null,
      sectionName: String(row.section_name),
      topicLabel: row.topic_label ? String(row.topic_label) : null,
      difficulty: String(row.difficulty) as QuestionDifficulty,
      questionType: 'single_choice',
      originSource: String(row.origin_source) as QuestionOriginSource,
      aiConfidenceScore:
        row.ai_confidence_score !== null && row.ai_confidence_score !== undefined
          ? Number(row.ai_confidence_score)
          : null,
      lifecycleStatus: String(row.lifecycle_status) as QuestionLifecycleStatus,
      questionText: String(row.question_text),
      options:
        row.options && typeof row.options === 'object' && !Array.isArray(row.options)
          ? (row.options as Record<string, string>)
          : {},
      diagramUrl: row.diagram_url ? String(row.diagram_url) : null,
      originYear:
        row.origin_year !== null && row.origin_year !== undefined
          ? Number(row.origin_year)
          : null,
      preparedBy: row.prepared_by ? String(row.prepared_by) : null,
      reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null,
      approvedBy: row.approved_by ? String(row.approved_by) : null,
      publishedBy: row.published_by ? String(row.published_by) : null,
      reviewNotes: row.review_notes ? String(row.review_notes) : null,
      submittedForReviewAt: row.submitted_for_review_at
        ? String(row.submitted_for_review_at)
        : null,
      approvedAt: row.approved_at ? String(row.approved_at) : null,
      publishedAt: row.published_at ? String(row.published_at) : null,
      retiredAt: row.retired_at ? String(row.retired_at) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  });
}

function firstRpcRow(data: unknown): Record<string, unknown> | null {
  if (Array.isArray(data)) {
    const first = data[0];
    return first && typeof first === 'object' ? (first as Record<string, unknown>) : null;
  }
  return data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
}

function mapExamRow(row: Record<string, unknown>): AdminExamSummary {
  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    targetClasses: Array.isArray(row.target_classes)
      ? row.target_classes.map(Number)
      : [],
    createdAt: String(row.created_at),
  };
}

function mapSubjectRow(row: Record<string, unknown>): AdminSubjectSummary {
  return {
    id: String(row.id),
    examId: String(row.exam_id),
    targetClass: Number(row.target_class) === 9 ? 9 : 6,
    slug: String(row.slug),
    name: String(row.name),
    displayOrder: Number(row.display_order ?? 1),
    isActive: Boolean(row.is_active),
    createdAt: String(row.created_at),
  };
}

function mapSectionRow(row: Record<string, unknown>): AdminExamSectionSummary {
  return {
    id: String(row.id),
    examId: String(row.exam_id),
    targetClass: Number(row.target_class) === 9 ? 9 : 6,
    subjectId: row.subject_id ? String(row.subject_id) : null,
    slug: String(row.slug),
    name: String(row.name),
    displayOrder: Number(row.display_order ?? 1),
    defaultQuestionCount: Number(row.default_question_count ?? 25),
    defaultMarksPerQuestion: Number(row.default_marks_per_question ?? 2),
    isActive: Boolean(row.is_active),
    createdAt: String(row.created_at),
  };
}

export class SupabaseAdminAuthRepository implements AdminAuthRepository {
  async findStaffAccountByExternalSubject(
    externalSubjectId: string
  ): Promise<StoredStaffProfileRecord | null> {
    const client = createPrivilegedServiceRoleClient({
      authorizedBy: 'rbac_admin',
      reason: 'Verify verified Supabase Auth user belongs to an active staff profile with RBAC roles',
      actorId: externalSubjectId,
    });

    const { data: bySubject, error: subErr } = await client
      .from('profiles')
      .select(STAFF_PROFILE_COLUMNS)
      .eq('auth_provider', 'supabase_auth')
      .eq('external_subject_id', externalSubjectId)
      .maybeSingle();

    if (subErr) {
      throw new Error(`Failed to resolve staff profile: ${subErr.message}`);
    }

    let profileRow = bySubject as unknown as Record<string, unknown> | null;
    if (!profileRow) {
      const { data: byId, error: idErr } = await client
        .from('profiles')
        .select(STAFF_PROFILE_COLUMNS)
        .eq('id', externalSubjectId)
        .maybeSingle();
      if (idErr) {
        throw new Error(`Failed to resolve staff profile by id: ${idErr.message}`);
      }
      profileRow = byId as unknown as Record<string, unknown> | null;
    }

    if (!profileRow) return null;

    const { data: roleRows, error: roleErr } = await client
      .from('user_roles')
      .select('role')
      .eq('user_id', String(profileRow.id));

    if (roleErr) {
      throw new Error(`Failed to load staff roles: ${roleErr.message}`);
    }

    return {
      id: String(profileRow.id),
      accountType: String(profileRow.account_type) as 'staff' | 'guardian' | 'student',
      accountStatus: String(profileRow.account_status),
      displayName: String(profileRow.display_name),
      roles: ((roleRows ?? []) as unknown as Array<Record<string, unknown>>).map((r) =>
        String(r.role)
      ),
    };
  }
}

export class SupabaseAdminFoundationRepository implements AdminFoundationRepository {
  private readonly normalizedActorUserId: string;

  constructor(actorUserId: string) {
    const trimmed = actorUserId?.trim() ?? '';
    if (!trimmed) {
      throw new Error('Authenticated actorUserId is required for admin repository.');
    }
    this.normalizedActorUserId = trimmed;
  }

  private getClient(reason: string) {
    return createPrivilegedServiceRoleClient({
      authorizedBy: 'rbac_admin',
      reason,
      actorId: this.normalizedActorUserId,
    });
  }

  async listExams(): Promise<readonly AdminExamSummary[]> {
    const client = this.getClient('List examinations for admin console');
    const { data, error } = await client
      .from('exams')
      .select(EXAM_COLUMNS)
      .order('created_at', { ascending: true });
    if (error) throw new Error(`Failed to list exams: ${error.message}`);
    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map(mapExamRow);
  }

  async findExamById(examId: string): Promise<AdminExamSummary | null> {
    const client = this.getClient('Load single exam for taxonomy validation');
    const { data, error } = await client
      .from('exams')
      .select(EXAM_COLUMNS)
      .eq('id', examId)
      .maybeSingle();
    if (error) throw mapAdminDbError(error);
    return data ? mapExamRow(data as unknown as Record<string, unknown>) : null;
  }

  async createExamWithAudit(
    input: CreateExamInput,
    audit: AdminAuditLogInput
  ): Promise<AdminExamSummary> {
    const client = this.getClient('Atomically create exam and append audit log');
    const { data, error } = await client.rpc('admin_create_exam_with_audit', {
      p_actor_user_id: audit.actorUserId,
      p_actor_role: audit.actorRole,
      p_slug: input.slug,
      p_name: input.name,
      p_target_classes: [...input.targetClasses],
    });

    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(error ?? { message: 'Failed to create exam atomically' });
    }
    return mapExamRow(row);
  }

  async updateExamTargetClassesWithAudit(
    examId: string,
    targetClasses: readonly number[],
    audit: AdminAuditLogInput
  ): Promise<AdminExamSummary | null> {
    const client = this.getClient('Atomically update exam target classes and append audit log');
    const { data, error } = await client.rpc('admin_update_exam_classes_with_audit', {
      p_actor_user_id: audit.actorUserId,
      p_actor_role: audit.actorRole,
      p_exam_id: examId,
      p_target_classes: [...targetClasses],
    });
    if (error) throw mapAdminDbError(error);
    const row = firstRpcRow(data);
    return row ? mapExamRow(row) : null;
  }

  async listSubjects(): Promise<readonly AdminSubjectSummary[]> {
    const client = this.getClient('List subjects for admin taxonomy');
    const { data, error } = await client
      .from('subjects')
      .select(SUBJECT_COLUMNS)
      .order('display_order', { ascending: true });
    if (error) throw new Error(`Failed to list subjects: ${error.message}`);
    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map(mapSubjectRow);
  }

  async findSubjectById(subjectId: string): Promise<AdminSubjectSummary | null> {
    const client = this.getClient('Load single subject for section taxonomy validation');
    const { data, error } = await client
      .from('subjects')
      .select(SUBJECT_COLUMNS)
      .eq('id', subjectId)
      .maybeSingle();
    if (error) throw mapAdminDbError(error);
    return data ? mapSubjectRow(data as unknown as Record<string, unknown>) : null;
  }

  async createSubjectWithAudit(
    input: CreateSubjectInput,
    audit: AdminAuditLogInput
  ): Promise<AdminSubjectSummary> {
    const client = this.getClient('Atomically create subject and append audit log');
    const { data, error } = await client.rpc('admin_create_subject_with_audit', {
      p_actor_user_id: audit.actorUserId,
      p_actor_role: audit.actorRole,
      p_exam_id: input.examId,
      p_target_class: input.targetClass,
      p_slug: input.slug,
      p_name: input.name,
      p_display_order: input.displayOrder,
    });
    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(error ?? { message: 'Failed to create subject atomically' });
    }
    return mapSubjectRow(row);
  }

  async setSubjectActiveWithAudit(
    subjectId: string,
    isActive: boolean,
    audit: AdminAuditLogInput
  ): Promise<AdminSubjectSummary | null> {
    const client = this.getClient('Atomically toggle subject active state and append audit log');
    const { data, error } = await client.rpc('admin_set_subject_active_with_audit', {
      p_actor_user_id: audit.actorUserId,
      p_actor_role: audit.actorRole,
      p_subject_id: subjectId,
      p_is_active: isActive,
    });
    if (error) throw mapAdminDbError(error);
    const row = firstRpcRow(data);
    return row ? mapSubjectRow(row) : null;
  }

  async listExamSections(): Promise<readonly AdminExamSectionSummary[]> {
    const client = this.getClient('List exam sections for admin taxonomy');
    const { data, error } = await client
      .from('exam_sections')
      .select(SECTION_COLUMNS)
      .order('display_order', { ascending: true });
    if (error) throw new Error(`Failed to list exam sections: ${error.message}`);
    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map(mapSectionRow);
  }

  async createExamSectionWithAudit(
    input: CreateExamSectionInput,
    audit: AdminAuditLogInput
  ): Promise<AdminExamSectionSummary> {
    const client = this.getClient('Atomically create exam section and append audit log');
    const { data, error } = await client.rpc('admin_create_exam_section_with_audit', {
      p_actor_user_id: audit.actorUserId,
      p_actor_role: audit.actorRole,
      p_exam_id: input.examId,
      p_target_class: input.targetClass,
      p_subject_id: input.subjectId,
      p_slug: input.slug,
      p_name: input.name,
      p_display_order: input.displayOrder,
      p_default_question_count: input.defaultQuestionCount,
      p_default_marks_per_question: input.defaultMarksPerQuestion,
    });
    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(error ?? { message: 'Failed to create exam section atomically' });
    }
    return mapSectionRow(row);
  }

  async setExamSectionActiveWithAudit(
    sectionId: string,
    isActive: boolean,
    audit: AdminAuditLogInput
  ): Promise<AdminExamSectionSummary | null> {
    const client = this.getClient(
      'Atomically toggle exam section active state and append audit log'
    );
    const { data, error } = await client.rpc('admin_set_exam_section_active_with_audit', {
      p_actor_user_id: audit.actorUserId,
      p_actor_role: audit.actorRole,
      p_section_id: sectionId,
      p_is_active: isActive,
    });
    if (error) throw mapAdminDbError(error);
    const row = firstRpcRow(data);
    return row ? mapSectionRow(row) : null;
  }

  private async hydrateQuestionVersions(
    rows: readonly Record<string, unknown>[]
  ): Promise<QuestionVersionRecord[]> {
    if (rows.length === 0) return [];
    const client = this.getClient('Hydrate question bank exam/subject labels');
    return hydrateQuestionVersionRows(client, rows);
  }

  async listQuestionVersions(): Promise<readonly QuestionVersionRecord[]> {
    const client = this.getClient('List question versions in admin question bank');
    const { data, error } = await client
      .from('question_versions')
      .select(QUESTION_VERSION_COLUMNS)
      .order('updated_at', { ascending: false });
    if (error) throw new Error(`Failed to list question versions: ${error.message}`);
    return this.hydrateQuestionVersions(
      (data ?? []) as unknown as Array<Record<string, unknown>>
    );
  }

  async findQuestionVersionById(versionId: string): Promise<QuestionVersionRecord | null> {
    const client = this.getClient('Fetch single question version for lifecycle review');
    const { data, error } = await client
      .from('question_versions')
      .select(QUESTION_VERSION_COLUMNS)
      .eq('id', versionId)
      .maybeSingle();
    if (error) throw new Error(`Failed to load question version: ${error.message}`);
    if (!data) return null;
    const hydrated = await this.hydrateQuestionVersions([
      data as unknown as Record<string, unknown>,
    ]);
    return hydrated[0] ?? null;
  }

  async applyQuestionLifecycleTransitionWithAudit(
    transition: TransitionLifecycleResult,
    audit: AdminAuditLogInput
  ): Promise<QuestionVersionRecord> {
    const client = this.getClient(
      'Atomically lock, validate concurrency, transition lifecycle, and append audit log'
    );
    const { data, error } = await client.rpc('admin_transition_question_version_lifecycle_tx', {
      p_version_id: transition.versionId,
      p_expected_status: transition.previousStatus,
      p_action: transition.action,
      p_actor_user_id: audit.actorUserId,
      p_actor_role: audit.actorRole,
      p_review_notes: transition.reviewNotes,
    });

    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(
        error ?? { message: 'Failed to transition question lifecycle status atomically' }
      );
    }
    const hydrated = await this.hydrateQuestionVersions([row]);
    return hydrated[0]!;
  }

  async listRecentAuditLogs(limit: number): Promise<readonly AdminAuditLogEntry[]> {
    const client = this.getClient('Read recent admin audit logs');
    const { data, error } = await client
      .from('admin_audit_logs')
      .select(AUDIT_LOG_COLUMNS)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw new Error(`Failed to read admin audit logs: ${error.message}`);
    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map((row) => ({
      id: String(row.id),
      actorUserId: String(row.actor_user_id),
      actorRole: String(row.actor_role) as StaffRole,
      action: String(row.action),
      targetType: String(row.target_type),
      targetId: String(row.target_id),
      createdAt: String(row.created_at),
    }));
  }
}

export class SupabaseAdminAuthoringRepository implements AdminAuthoringRepository {
  private readonly normalizedActorUserId: string;
  private readonly foundationRepo: SupabaseAdminFoundationRepository;

  constructor(actorUserId: string) {
    const trimmed = actorUserId?.trim() ?? '';
    if (!trimmed) {
      throw new Error('Authenticated actorUserId is required for admin authoring repository.');
    }
    this.normalizedActorUserId = trimmed;
    this.foundationRepo = new SupabaseAdminFoundationRepository(trimmed);
  }

  private getClient(reason: string) {
    return createPrivilegedServiceRoleClient({
      authorizedBy: 'rbac_admin',
      reason,
      actorId: this.normalizedActorUserId,
    });
  }

  findExamById(examId: string): Promise<AdminExamSummary | null> {
    return this.foundationRepo.findExamById(examId);
  }

  findSubjectById(subjectId: string): Promise<AdminSubjectSummary | null> {
    return this.foundationRepo.findSubjectById(subjectId);
  }

  async findExamSectionById(sectionId: string): Promise<AdminExamSectionSummary | null> {
    const client = this.getClient('Load single exam section for question authoring validation');
    const { data, error } = await client
      .from('exam_sections')
      .select(SECTION_COLUMNS)
      .eq('id', sectionId)
      .maybeSingle();
    if (error) throw mapAdminDbError(error);
    return data ? mapSectionRow(data as unknown as Record<string, unknown>) : null;
  }

  private async fetchVersionWithAnswerKey(
    client: ReturnType<typeof createPrivilegedServiceRoleClient>,
    versionRow: Record<string, unknown>
  ): Promise<StoredQuestionVersionWithKey> {
    const hydrated = await hydrateQuestionVersionRows(client, [versionRow]);
    const version = hydrated[0]!;
    const { data: keyData, error: keyErr } = await client
      .from('question_answer_keys')
      .select(QUESTION_ANSWER_KEY_COLUMNS)
      .eq('question_version_id', version.id)
      .maybeSingle();
    if (keyErr || !keyData) {
      throw mapAdminDbError(keyErr ?? { message: 'Failed to load question version answer key' });
    }
    return {
      version,
      answerKey: mapAnswerKeyRow(keyData as unknown as Record<string, unknown>, version.id),
    };
  }

  async createQuestionWithAnswerKeyAndAudit(
    input: CreateQuestionPersistenceInput
  ): Promise<StoredQuestionVersionWithKey> {
    const client = this.getClient(
      'Atomically create standalone bank question, v1 draft, protected answer key, and audit log'
    );
    const { data, error } = await client.rpc('admin_author_create_question_tx', {
      p_actor_user_id: input.actorUserId,
      p_actor_role: input.actorRole,
      p_exam_id: input.examId,
      p_target_class: input.targetClass,
      p_subject_id: input.subjectId,
      p_section_id: input.sectionId,
      p_topic_label: input.topicLabel,
      p_difficulty: input.difficulty,
      p_question_text: input.questionText,
      p_options: input.options,
      p_correct_option: input.correctOption,
      p_marks: input.marks,
      p_negative_marks: input.negativeMarks,
      p_explanation: input.explanation,
      p_diagram_url: input.diagramUrl,
      p_origin_year: input.originYear,
    });
    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(error ?? { message: 'Failed to create authored question atomically' });
    }
    return this.fetchVersionWithAnswerKey(client, row);
  }

  async getQuestionAuthoringHistory(
    questionId: string
  ): Promise<readonly StoredQuestionVersionWithKey[]> {
    const client = this.getClient(
      'Fetch immutable version history and protected answer keys for verified admin staff'
    );
    const [{ data: versionRows, error: verErr }, { data: keyRows, error: keyErr }] =
      await Promise.all([
        client
          .from('question_versions')
          .select(QUESTION_VERSION_COLUMNS)
          .eq('question_id', questionId)
          .order('version_number', { ascending: false }),
        client
          .from('question_answer_keys')
          .select(QUESTION_ANSWER_KEY_COLUMNS)
          .eq('question_id', questionId)
          .order('revision_number', { ascending: false }),
      ]);

    if (verErr) throw mapAdminDbError(verErr);
    if (keyErr) throw mapAdminDbError(keyErr);

    const rawVersions = (versionRows ?? []) as unknown as Array<Record<string, unknown>>;
    if (rawVersions.length === 0) return [];

    const hydratedVersions = await hydrateQuestionVersionRows(client, rawVersions);
    const rawKeys = (keyRows ?? []) as unknown as Array<Record<string, unknown>>;
    const keyByVersionId = new Map<string, AdminQuestionAnswerKeyDto>();

    for (const kr of rawKeys) {
      if (!kr.question_version_id) continue;
      const versionId = String(kr.question_version_id);
      keyByVersionId.set(versionId, mapAnswerKeyRow(kr, versionId));
    }

    return hydratedVersions.map((version) => {
      const matched = keyByVersionId.get(version.id);
      if (!matched) {
        throw new Error(`Missing answer key association for question version ${version.id}`);
      }
      return {
        version,
        answerKey: matched,
      };
    });
  }

  async createQuestionVersionWithAnswerKeyAndAudit(
    input: CreateQuestionVersionPersistenceInput
  ): Promise<StoredQuestionVersionWithKey> {
    const client = this.getClient(
      'Atomically create new immutable question version, answer key revision, and audit log'
    );
    const { data, error } = await client.rpc('admin_author_create_question_version_tx', {
      p_actor_user_id: input.actorUserId,
      p_actor_role: input.actorRole,
      p_question_id: input.questionId,
      p_base_version_id: input.baseVersionId,
      p_expected_latest_version_number: input.expectedLatestVersionNumber,
      p_exam_id: input.examId,
      p_target_class: input.targetClass,
      p_subject_id: input.subjectId,
      p_section_id: input.sectionId,
      p_topic_label: input.topicLabel,
      p_difficulty: input.difficulty,
      p_question_text: input.questionText,
      p_options: input.options,
      p_correct_option: input.correctOption,
      p_marks: input.marks,
      p_negative_marks: input.negativeMarks,
      p_explanation: input.explanation,
      p_diagram_url: input.diagramUrl,
      p_origin_year: input.originYear,
    });
    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(
        error ?? { message: 'Failed to create new question version atomically' }
      );
    }
    return this.fetchVersionWithAnswerKey(client, row);
  }
}

function mapHistoricalPaperRow(
  row: Record<string, unknown>,
  exam?: { slug: string; name: string },
  questionCount?: number
): HistoricalPaperRecord {
  return {
    id: String(row.id),
    examId: String(row.exam_id),
    examSlug: row.exam_slug ? String(row.exam_slug) : (exam?.slug ?? null),
    examName: row.exam_name ? String(row.exam_name) : (exam?.name ?? null),
    targetClass: Number(row.target_class) === 9 ? 9 : 6,
    title: String(row.title),
    year: Number(row.year),
    sessionLabel: row.session_label ? String(row.session_label) : null,
    paperSetCode: row.paper_set_code ? String(row.paper_set_code) : null,
    languageCode: String(row.language_code ?? 'en') as PaperLanguageCode,
    officialSource: row.official_source ? String(row.official_source) : null,
    officialSourceUrl: row.official_source_url ? String(row.official_source_url) : null,
    provenanceNotes: row.provenance_notes ? String(row.provenance_notes) : null,
    sourceChecksumSha256: row.source_checksum_sha256 ? String(row.source_checksum_sha256) : null,
    originProvenanceType: String(row.origin_provenance_type ?? 'OFFICIAL_ARCHIVE') as OriginProvenanceType,
    paperOrigin: String(row.paper_origin ?? 'HISTORICAL_OFFICIAL') as PaperOrigin,
    durationMinutes: Number(row.duration_minutes),
    totalMarks: Number(row.total_marks),
    sections: Array.isArray(row.sections) ? row.sections.map(String) : [],
    lifecycleStatus: String(row.lifecycle_status ?? 'draft') as PaperLifecycleStatus,
    isPublished: Boolean(row.is_published),
    preparedBy: row.prepared_by ? String(row.prepared_by) : null,
    reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null,
    approvedBy: row.approved_by ? String(row.approved_by) : null,
    publishedBy: row.published_by ? String(row.published_by) : null,
    archivedBy: row.archived_by ? String(row.archived_by) : null,
    reviewNotes: row.review_notes ? String(row.review_notes) : null,
    submittedForReviewAt: row.submitted_for_review_at ? String(row.submitted_for_review_at) : null,
    approvedAt: row.approved_at ? String(row.approved_at) : null,
    publishedAt: row.published_at ? String(row.published_at) : null,
    archivedAt: row.archived_at ? String(row.archived_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    questionCount:
      questionCount !== undefined
        ? questionCount
        : Number(row.question_count ?? 0),
  };
}

async function hydrateHistoricalPaperRows(
  client: ReturnType<typeof createPrivilegedServiceRoleClient>,
  rows: readonly Record<string, unknown>[]
): Promise<HistoricalPaperRecord[]> {
  if (rows.length === 0) return [];
  const paperIds = rows.map((r) => String(r.id));
  const [{ data: examsData }, { data: questionRefs }] = await Promise.all([
    client.from('exams').select('id, slug, name'),
    client.from('questions').select('paper_id').in('paper_id', paperIds),
  ]);

  const examById = new Map<string, { slug: string; name: string }>();
  for (const e of (examsData ?? []) as unknown as Array<Record<string, unknown>>) {
    examById.set(String(e.id), { slug: String(e.slug), name: String(e.name) });
  }

  const countByPaperId = new Map<string, number>();
  for (const q of (questionRefs ?? []) as unknown as Array<Record<string, unknown>>) {
    if (!q.paper_id) continue;
    const pid = String(q.paper_id);
    countByPaperId.set(pid, (countByPaperId.get(pid) ?? 0) + 1);
  }

  return rows.map((row) =>
    mapHistoricalPaperRow(
      row,
      examById.get(String(row.exam_id)),
      countByPaperId.get(String(row.id)) ?? 0
    )
  );
}

export class SupabaseAdminHistoricalPaperRepository implements AdminHistoricalPaperRepository {
  private readonly normalizedActorUserId: string;
  private readonly foundationRepo: SupabaseAdminFoundationRepository;

  constructor(actorUserId: string) {
    const trimmed = actorUserId?.trim() ?? '';
    if (!trimmed) {
      throw new Error('Authenticated actorUserId is required for admin historical paper repository.');
    }
    this.normalizedActorUserId = trimmed;
    this.foundationRepo = new SupabaseAdminFoundationRepository(trimmed);
  }

  private getClient(reason: string) {
    return createPrivilegedServiceRoleClient({
      authorizedBy: 'rbac_admin',
      reason,
      actorId: this.normalizedActorUserId,
    });
  }

  findExamById(examId: string): Promise<AdminExamSummary | null> {
    return this.foundationRepo.findExamById(examId);
  }

  async listHistoricalPapers(): Promise<readonly HistoricalPaperRecord[]> {
    const client = this.getClient('List historical examination papers for admin management');
    const { data, error } = await client
      .from('test_papers')
      .select(HISTORICAL_PAPER_COLUMNS)
      .eq('paper_origin', 'HISTORICAL_OFFICIAL')
      .order('year', { ascending: false });
    if (error) throw mapAdminDbError(error);
    return hydrateHistoricalPaperRows(
      client,
      (data ?? []) as unknown as Array<Record<string, unknown>>
    );
  }

  async queryHistoricalPapers(
    filter: NormalizedHistoricalPaperFilter
  ): Promise<PaginatedHistoricalPapersResult> {
    const client = this.getClient(
      'Filter, sort, and paginate historical examination papers in PostgreSQL'
    );
    const { data, error } = await client.rpc('admin_list_historical_papers_tx', {
      p_exam_id: filter.examId ?? null,
      p_target_class: filter.targetClass ?? null,
      p_year: filter.year ?? null,
      p_language_code: filter.languageCode ?? null,
      p_lifecycle_status: filter.lifecycleStatus ?? null,
      p_search_query: filter.searchQuery ?? null,
      p_page: filter.page,
      p_page_size: filter.pageSize,
    });
    if (error) throw mapAdminDbError(error);

    const payload =
      data && typeof data === 'object' && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : {};
    const totalItems = Number(payload.totalItems ?? 0);
    const rawItems = Array.isArray(payload.items)
      ? (payload.items as Array<Record<string, unknown>>)
      : [];

    return {
      items: rawItems.map((row) => mapHistoricalPaperRow(row)),
      pagination: buildHistoricalPaperPagination(filter.page, filter.pageSize, totalItems),
    };
  }

  async findHistoricalPaperById(paperId: string): Promise<HistoricalPaperRecord | null> {
    const client = this.getClient('Load single historical paper metadata');
    const { data, error } = await client
      .from('test_papers')
      .select(HISTORICAL_PAPER_COLUMNS)
      .eq('id', paperId)
      .maybeSingle();
    if (error) throw mapAdminDbError(error);
    if (!data) return null;
    const hydrated = await hydrateHistoricalPaperRows(client, [
      data as unknown as Record<string, unknown>,
    ]);
    return hydrated[0] ?? null;
  }

  async listPaperQuestionProvenance(
    paperId: string
  ): Promise<readonly HistoricalPaperQuestionProvenance[]> {
    const client = this.getClient(
      'List safe question provenance linked to historical paper without answer keys'
    );
    const { data: qData, error: qErr } = await client
      .from('questions')
      .select(SAFE_PAPER_QUESTION_COLUMNS)
      .eq('paper_id', paperId)
      .order('question_number', { ascending: true });
    if (qErr) throw mapAdminDbError(qErr);
    const questions = (qData ?? []) as unknown as Array<Record<string, unknown>>;
    if (questions.length === 0) return [];

    const questionIds = questions.map((q) => String(q.id));
    const { data: vData, error: vErr } = await client
      .from('question_versions')
      .select(SAFE_PAPER_VERSION_PROVENANCE_COLUMNS)
      .in('question_id', questionIds)
      .order('version_number', { ascending: false });
    if (vErr) throw mapAdminDbError(vErr);

    const latestVersionByQ = new Map<string, Record<string, unknown>>();
    for (const v of (vData ?? []) as unknown as Array<Record<string, unknown>>) {
      const qid = String(v.question_id);
      if (!latestVersionByQ.has(qid)) {
        latestVersionByQ.set(qid, v);
      }
    }

    return questions.map((q) => {
      const qid = String(q.id);
      const latest = latestVersionByQ.get(qid);
      return {
        questionId: qid,
        latestVersionId: latest ? String(latest.id) : qid,
        questionNumber: Number(q.question_number),
        sectionName: String(latest?.section_name ?? q.section ?? 'General'),
        questionText: String(latest?.question_text ?? q.question_text ?? ''),
        originSource: String(latest?.origin_source ?? 'SEED_IMPORT') as QuestionOriginSource,
        originYear:
          latest && latest.origin_year !== null && latest.origin_year !== undefined
            ? Number(latest.origin_year)
            : null,
        lifecycleStatus: String(
          latest?.lifecycle_status ?? 'draft'
        ) as QuestionLifecycleStatus,
        versionNumber: latest ? Number(latest.version_number ?? 1) : 1,
      };
    });
  }

  async createHistoricalPaperWithAudit(
    input: CreateHistoricalPaperPersistenceInput
  ): Promise<HistoricalPaperRecord> {
    const client = this.getClient('Atomically create historical paper and admin audit log');
    const { data, error } = await client.rpc('admin_create_historical_paper_tx', {
      p_actor_user_id: input.actorUserId,
      p_actor_role: input.actorRole,
      p_exam_id: input.examId,
      p_target_class: input.targetClass,
      p_title: input.title,
      p_year: input.year,
      p_session_label: input.sessionLabel,
      p_paper_set_code: input.paperSetCode,
      p_language_code: input.languageCode,
      p_official_source: input.officialSource,
      p_official_source_url: input.officialSourceUrl,
      p_provenance_notes: input.provenanceNotes,
      p_source_checksum_sha256: input.sourceChecksumSha256,
      p_duration_minutes: input.durationMinutes,
      p_total_marks: input.totalMarks,
      p_sections: input.sections,
    });
    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(error ?? { message: 'Failed to create historical paper atomically' });
    }
    const hydrated = await hydrateHistoricalPaperRows(client, [row]);
    return hydrated[0]!;
  }

  async updateHistoricalPaperWithAudit(
    input: UpdateHistoricalPaperPersistenceInput
  ): Promise<HistoricalPaperRecord> {
    const client = this.getClient('Atomically update historical paper metadata and admin audit log');
    const { data, error } = await client.rpc('admin_update_historical_paper_tx', {
      p_actor_user_id: input.actorUserId,
      p_actor_role: input.actorRole,
      p_paper_id: input.paperId,
      p_expected_updated_at: input.expectedUpdatedAt,
      p_exam_id: input.examId,
      p_target_class: input.targetClass,
      p_title: input.title,
      p_year: input.year,
      p_session_label: input.sessionLabel,
      p_paper_set_code: input.paperSetCode,
      p_language_code: input.languageCode,
      p_official_source: input.officialSource,
      p_official_source_url: input.officialSourceUrl,
      p_provenance_notes: input.provenanceNotes,
      p_source_checksum_sha256: input.sourceChecksumSha256,
      p_duration_minutes: input.durationMinutes,
      p_total_marks: input.totalMarks,
      p_sections: input.sections,
    });
    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(error ?? { message: 'Failed to update historical paper atomically' });
    }
    const hydrated = await hydrateHistoricalPaperRows(client, [row]);
    return hydrated[0]!;
  }

  async applyHistoricalPaperLifecycleTransitionWithAudit(
    transition: TransitionHistoricalPaperResult
  ): Promise<HistoricalPaperRecord> {
    const client = this.getClient(
      'Atomically transition historical paper lifecycle and record admin audit log'
    );
    const { data, error } = await client.rpc('admin_transition_historical_paper_lifecycle_tx', {
      p_paper_id: transition.paperId,
      p_expected_status: transition.previousStatus,
      p_action: transition.action,
      p_actor_user_id: this.normalizedActorUserId,
      p_actor_role: transition.actorRole,
      p_review_notes: transition.reviewNotes,
    });
    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(
        error ?? { message: 'Failed to transition historical paper lifecycle atomically' }
      );
    }
    const hydrated = await hydrateHistoricalPaperRows(client, [row]);
    return hydrated[0]!;
  }

  async linkQuestionToHistoricalPaperWithAudit(
    input: LinkQuestionToPaperPersistenceInput
  ): Promise<HistoricalPaperQuestionProvenance> {
    const client = this.getClient(
      'Atomically link standalone bank question to historical paper and record audit log'
    );
    const { error } = await client.rpc('admin_link_question_to_historical_paper_tx', {
      p_actor_user_id: input.actorUserId,
      p_actor_role: input.actorRole,
      p_paper_id: input.paperId,
      p_question_id: input.questionId,
      p_question_number: input.questionNumber,
    });
    if (error) {
      throw mapAdminDbError(error);
    }

    const items = await this.listPaperQuestionProvenance(input.paperId);
    const linked = items.find((item) => item.questionId === input.questionId);
    if (!linked) {
      throw new AdminNotFoundError(
        `Linked question "${input.questionId}" was not found after linking.`
      );
    }
    return linked;
  }
}

function mapBatchRow(row: Record<string, unknown>): IngestionBatchRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    description: row.description ? String(row.description) : null,
    totalDocuments: Number(row.total_documents),
    status: String(row.status) as IngestionBatchStatus,
    createdBy: String(row.created_by),
    cancelledBy: row.cancelled_by ? String(row.cancelled_by) : null,
    cancelledAt: row.cancelled_at ? String(row.cancelled_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    completedAt: row.completed_at ? String(row.completed_at) : null,
  };
}

function mapSourceDocRow(
  row: Record<string, unknown>,
  examById?: ReadonlyMap<string, { slug: string; name: string }>
): SourceDocumentRecord {
  const examId = String(row.exam_id);
  const exam = examById?.get(examId);
  return {
    id: String(row.id),
    batchId: String(row.batch_id),
    examId,
    examSlug: exam?.slug ?? null,
    examName: exam?.name ?? null,
    targetClass: Number(row.target_class) === 9 ? 9 : 6,
    year: Number(row.year),
    languageCode: String(row.language_code ?? 'en') as PaperLanguageCode,
    historicalPaperId: row.historical_paper_id ? String(row.historical_paper_id) : null,
    originalFilename: String(row.original_filename),
    storageBucket: String(row.storage_bucket ?? 'exam-source-pdfs'),
    storageObjectPath: String(row.storage_object_path),
    mimeType: 'application/pdf',
    fileSizeBytes: Number(row.file_size_bytes),
    sha256Checksum: String(row.sha256_checksum),
    reprocessRevision: Number(row.reprocess_revision ?? 1),
    pageCount: row.page_count !== null && row.page_count !== undefined ? Number(row.page_count) : null,
    pdfKind: String(row.pdf_kind ?? 'UNKNOWN') as PdfKind,
    officialSource: String(row.official_source),
    officialSourceUrl: row.official_source_url ? String(row.official_source_url) : null,
    copyrightVerified: Boolean(row.copyright_verified),
    rightsNotes: row.rights_notes ? String(row.rights_notes) : null,
    duplicateResolution: String(row.duplicate_resolution ?? 'UNIQUE') as DuplicateResolutionMode,
    uploadedBy: String(row.uploaded_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapIngestionJobRow(row: Record<string, unknown>): IngestionJobRecord {
  return {
    id: String(row.id),
    batchId: String(row.batch_id),
    sourceDocumentId: String(row.source_document_id),
    status: String(row.status) as IngestionJobStatus,
    attemptCount: Number(row.attempt_count ?? 0),
    maxAttempts: Number(row.max_attempts ?? 3),
    nextRetryAt: String(row.next_retry_at),
    workerId: row.worker_id ? String(row.worker_id) : null,
    leaseExpiresAt: row.lease_expires_at ? String(row.lease_expires_at) : null,
    lastHeartbeatAt: row.last_heartbeat_at ? String(row.last_heartbeat_at) : null,
    errorCode: row.error_code ? String(row.error_code) : null,
    errorMessage: row.error_message ? String(row.error_message) : null,
    extractionSummary:
      row.extraction_summary_json &&
      typeof row.extraction_summary_json === 'object' &&
      !Array.isArray(row.extraction_summary_json)
        ? (row.extraction_summary_json as Record<string, unknown>)
        : {},
    startedAt: row.started_at ? String(row.started_at) : null,
    completedAt: row.completed_at ? String(row.completed_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapExtractedDraftRow(row: Record<string, unknown>): ExtractedQuestionDraftRecord {
  const rawBbox = row.bbox_json;
  const bbox: DiagramBoundingBox | null =
    rawBbox && typeof rawBbox === 'object' && !Array.isArray(rawBbox)
      ? {
          ymin: Number((rawBbox as Record<string, unknown>).ymin ?? 0),
          xmin: Number((rawBbox as Record<string, unknown>).xmin ?? 0),
          ymax: Number((rawBbox as Record<string, unknown>).ymax ?? 0),
          xmax: Number((rawBbox as Record<string, unknown>).xmax ?? 0),
        }
      : null;

  return {
    id: String(row.id),
    batchId: String(row.batch_id),
    sourceDocumentId: String(row.source_document_id),
    ingestionJobId: row.ingestion_job_id ? String(row.ingestion_job_id) : null,
    extractionOrigin: String(row.extraction_origin) as ExtractionOrigin,
    sourcePage: Number(row.source_page),
    questionNumber: Number(row.question_number),
    pageImagePath: row.page_image_path ? String(row.page_image_path) : null,
    bbox,
    croppedDiagramPath: row.cropped_diagram_path ? String(row.cropped_diagram_path) : null,
    rawExtractionJson:
      row.raw_extraction_json &&
      typeof row.raw_extraction_json === 'object' &&
      !Array.isArray(row.raw_extraction_json)
        ? (row.raw_extraction_json as Record<string, unknown>)
        : null,
    questionText: String(row.question_text),
    options:
      row.options && typeof row.options === 'object' && !Array.isArray(row.options)
        ? (row.options as Record<string, string>)
        : {},
    suggestedCorrectOption: row.suggested_correct_option
      ? String(row.suggested_correct_option)
      : null,
    suggestedMarks: Number(row.suggested_marks ?? 1),
    suggestedNegativeMarks: Number(row.suggested_negative_marks ?? 0),
    suggestedExplanation: row.suggested_explanation ? String(row.suggested_explanation) : null,
    passageText: row.passage_text ? String(row.passage_text) : null,
    languageCode: String(row.language_code ?? 'en') as PaperLanguageCode,
    suggestedSubjectId: row.suggested_subject_id ? String(row.suggested_subject_id) : null,
    suggestedSectionId: row.suggested_section_id ? String(row.suggested_section_id) : null,
    suggestedTopicLabel: row.suggested_topic_label ? String(row.suggested_topic_label) : null,
    suggestedDifficulty: row.suggested_difficulty
      ? (String(row.suggested_difficulty) as QuestionDifficulty)
      : null,
    confidenceScore:
      row.confidence_score !== null && row.confidence_score !== undefined
        ? Number(row.confidence_score)
        : null,
    textFingerprint: row.text_fingerprint ? String(row.text_fingerprint) : null,
    nearDuplicateCandidateIds: Array.isArray(row.near_duplicate_candidate_ids)
      ? row.near_duplicate_candidate_ids.map(String)
      : [],
    extractionFlags: Array.isArray(row.extraction_flags) ? row.extraction_flags.map(String) : [],
    validationErrors: Array.isArray(row.validation_errors) ? row.validation_errors : [],
    reviewStatus: String(row.review_status) as DraftReviewStatus,
    preparedBy: String(row.prepared_by),
    reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null,
    approvedBy: row.approved_by ? String(row.approved_by) : null,
    reviewNotes: row.review_notes ? String(row.review_notes) : null,
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
    approvedAt: row.approved_at ? String(row.approved_at) : null,
    promotedQuestionId: row.promoted_question_id ? String(row.promoted_question_id) : null,
    promotedQuestionVersionId: row.promoted_question_version_id
      ? String(row.promoted_question_version_id)
      : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export class SupabaseAdminIngestionRepository implements AdminIngestionRepository {
  private readonly normalizedActorUserId: string;
  private readonly foundationRepo: SupabaseAdminFoundationRepository;

  constructor(actorUserId: string) {
    const trimmed = actorUserId?.trim() ?? '';
    if (!trimmed) {
      throw new Error('Authenticated actorUserId is required for admin ingestion repository.');
    }
    this.normalizedActorUserId = trimmed;
    this.foundationRepo = new SupabaseAdminFoundationRepository(trimmed);
  }

  private getClient(reason: string) {
    return createPrivilegedServiceRoleClient({
      authorizedBy: 'rbac_admin',
      reason,
      actorId: this.normalizedActorUserId,
    });
  }

  findExamById(examId: string): Promise<AdminExamSummary | null> {
    return this.foundationRepo.findExamById(examId);
  }

  findSubjectById(subjectId: string): Promise<AdminSubjectSummary | null> {
    return this.foundationRepo.findSubjectById(subjectId);
  }

  async findExamSectionById(sectionId: string): Promise<AdminExamSectionSummary | null> {
    const client = this.getClient('Read exam section for ingestion promotion verification');
    const { data, error } = await client
      .from('exam_sections')
      .select(SECTION_COLUMNS)
      .eq('id', sectionId)
      .maybeSingle();
    if (error) throw mapAdminDbError(error);
    return data ? mapSectionRow(data as unknown as Record<string, unknown>) : null;
  }

  async findSourceDocumentsByChecksum(
    sha256Checksum: string
  ): Promise<readonly SourceDocumentRecord[]> {
    const client = this.getClient('Check source_documents by SHA-256 checksum for duplicate detection');
    const [{ data: docsData, error: docsErr }, { data: examsData }] = await Promise.all([
      client
        .from('source_documents')
        .select(SOURCE_DOCUMENT_COLUMNS)
        .eq('sha256_checksum', sha256Checksum),
      client.from('exams').select('id, slug, name'),
    ]);
    if (docsErr) throw mapAdminDbError(docsErr);
    const examById = new Map<string, { slug: string; name: string }>();
    for (const e of (examsData ?? []) as unknown as Array<Record<string, unknown>>) {
      examById.set(String(e.id), { slug: String(e.slug), name: String(e.name) });
    }
    return ((docsData ?? []) as unknown as Array<Record<string, unknown>>).map((row) =>
      mapSourceDocRow(row, examById)
    );
  }

  async findSourceDocumentById(documentId: string): Promise<SourceDocumentRecord | null> {
    const client = this.getClient('Load single source_document for rights and provenance verification');
    const [{ data, error }, { data: examsData }] = await Promise.all([
      client
        .from('source_documents')
        .select(SOURCE_DOCUMENT_COLUMNS)
        .eq('id', documentId)
        .maybeSingle(),
      client.from('exams').select('id, slug, name'),
    ]);
    if (error) throw mapAdminDbError(error);
    if (!data) return null;
    const examById = new Map<string, { slug: string; name: string }>();
    for (const e of (examsData ?? []) as unknown as Array<Record<string, unknown>>) {
      examById.set(String(e.id), { slug: String(e.slug), name: String(e.name) });
    }
    return mapSourceDocRow(data as unknown as Record<string, unknown>, examById);
  }

  async listIngestionBatches(): Promise<readonly IngestionBatchRecord[]> {
    const client = this.getClient('List PDF ingestion batches for admin portal');
    const { data, error } = await client
      .from('ingestion_batches')
      .select(INGESTION_BATCH_COLUMNS)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) throw mapAdminDbError(error);
    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map(mapBatchRow);
  }

  async findIngestionBatchDetail(batchId: string): Promise<{
    readonly batch: IngestionBatchRecord;
    readonly documents: readonly SourceDocumentRecord[];
    readonly jobs: readonly IngestionJobRecord[];
  } | null> {
    const client = this.getClient('Load PDF ingestion batch detail, source documents, and job queue states');
    const [{ data: batchRow, error: batchErr }, { data: docRows, error: docErr }, { data: jobRows, error: jobErr }, { data: examsData }] =
      await Promise.all([
        client.from('ingestion_batches').select(INGESTION_BATCH_COLUMNS).eq('id', batchId).maybeSingle(),
        client
          .from('source_documents')
          .select(SOURCE_DOCUMENT_COLUMNS)
          .eq('batch_id', batchId)
          .order('created_at', { ascending: true }),
        client
          .from('ingestion_jobs')
          .select(INGESTION_JOB_COLUMNS)
          .eq('batch_id', batchId)
          .order('created_at', { ascending: true }),
        client.from('exams').select('id, slug, name'),
      ]);
    if (batchErr) throw mapAdminDbError(batchErr);
    if (docErr) throw mapAdminDbError(docErr);
    if (jobErr) throw mapAdminDbError(jobErr);
    if (!batchRow) return null;

    const examById = new Map<string, { slug: string; name: string }>();
    for (const e of (examsData ?? []) as unknown as Array<Record<string, unknown>>) {
      examById.set(String(e.id), { slug: String(e.slug), name: String(e.name) });
    }
    return {
      batch: mapBatchRow(batchRow as unknown as Record<string, unknown>),
      documents: ((docRows ?? []) as unknown as Array<Record<string, unknown>>).map((row) =>
        mapSourceDocRow(row, examById)
      ),
      jobs: ((jobRows ?? []) as unknown as Array<Record<string, unknown>>).map(mapIngestionJobRow),
    };
  }

  async createBatchDocumentAndJob(input: CreateBatchDocumentAndJobInput) {
    const client = this.getClient('Atomically register ingestion batch, source document, and QUEUED job');
    const { data, error } = await client.rpc('ingestion_create_batch_document_and_job_tx', {
      p_actor_user_id: input.actorUserId,
      p_actor_role: input.actorRole,
      p_batch_id: input.batchId,
      p_batch_name: input.batchName,
      p_total_documents: input.totalDocuments,
      p_exam_id: input.examId,
      p_target_class: input.targetClass,
      p_year: input.year,
      p_language_code: input.languageCode,
      p_historical_paper_id: input.historicalPaperId,
      p_original_filename: input.originalFilename,
      p_storage_bucket: input.storageBucket,
      p_storage_object_path: input.storageObjectPath,
      p_file_size_bytes: input.fileSizeBytes,
      p_sha256_checksum: input.sha256Checksum,
      p_reprocess_revision: input.reprocessRevision,
      p_pdf_kind: input.pdfKind,
      p_official_source: input.officialSource,
      p_official_source_url: input.officialSourceUrl,
      p_copyright_verified: input.copyrightVerified,
      p_rights_notes: input.rightsNotes,
      p_duplicate_resolution: input.duplicateResolution,
      p_enqueue_job: input.enqueueJob,
    });
    if (error || !data || typeof data !== 'object') {
      throw mapAdminDbError(error ?? { message: 'Failed to create ingestion batch document atomically' });
    }
    const payload = data as Record<string, unknown>;
    return {
      batch: mapBatchRow(payload.batch as Record<string, unknown>),
      sourceDocument: mapSourceDocRow(payload.sourceDocument as Record<string, unknown>),
      job: payload.job ? mapIngestionJobRow(payload.job as Record<string, unknown>) : null,
    };
  }

  async controlIngestionJob(input: {
    readonly actorUserId: string;
    readonly actorRole: 'admin' | 'content_manager';
    readonly jobId: string;
    readonly action: 'retry' | 'cancel';
  }) {
    const client = this.getClient('Control ingestion job (retry or cancel) atomically');
    const { data, error } = await client.rpc('ingestion_retry_or_cancel_job_tx', {
      p_actor_user_id: input.actorUserId,
      p_actor_role: input.actorRole,
      p_job_id: input.jobId,
      p_action: input.action,
    });
    if (error || !data || typeof data !== 'object') {
      throw mapAdminDbError(error ?? { message: 'Failed to control ingestion job atomically' });
    }
    const payload = data as Record<string, unknown>;
    return {
      batch: mapBatchRow(payload.batch as Record<string, unknown>),
      job: mapIngestionJobRow(payload.job as Record<string, unknown>),
    };
  }

  async listExtractedDrafts(filter: {
    readonly sourceDocumentId?: string;
    readonly batchId?: string;
    readonly reviewStatus?: string;
  } = {}): Promise<readonly ExtractedQuestionDraftRecord[]> {
    const client = this.getClient('List extracted_questions review queue for admin reviewers');
    let query = client
      .from('extracted_questions')
      .select(EXTRACTED_QUESTION_COLUMNS)
      .order('confidence_score', { ascending: true })
      .order('question_number', { ascending: true })
      .limit(200);
    if (filter.sourceDocumentId) query = query.eq('source_document_id', filter.sourceDocumentId);
    if (filter.batchId) query = query.eq('batch_id', filter.batchId);
    if (filter.reviewStatus) query = query.eq('review_status', filter.reviewStatus);

    const { data, error } = await query;
    if (error) throw mapAdminDbError(error);
    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map(mapExtractedDraftRow);
  }

  async findExtractedDraftById(draftId: string): Promise<ExtractedQuestionDraftRecord | null> {
    const client = this.getClient('Load single extracted_question draft for review');
    const { data, error } = await client
      .from('extracted_questions')
      .select(EXTRACTED_QUESTION_COLUMNS)
      .eq('id', draftId)
      .maybeSingle();
    if (error) throw mapAdminDbError(error);
    return data ? mapExtractedDraftRow(data as unknown as Record<string, unknown>) : null;
  }

  async reviewExtractedDraft(input: {
    readonly draftId: string;
    readonly actorUserId: string;
    readonly actorRole: 'admin' | 'content_manager' | 'reviewer';
    readonly action: 'edit' | 'submit_for_review' | 'approve' | 'reject';
    readonly nextStatus: ExtractedQuestionDraftRecord['reviewStatus'];
    readonly preparedBy: string;
    readonly reviewedBy: string | null;
    readonly approvedBy: string | null;
    readonly approvedAt: string | null;
    readonly reviewNotes: string | null;
    readonly edits?: Record<string, unknown> | null;
  }): Promise<ExtractedQuestionDraftRecord> {
    const client = this.getClient('Apply human review transition on extracted_question draft atomically');
    const { data, error } = await client.rpc('admin_review_extracted_question_tx', {
      p_actor_user_id: input.actorUserId,
      p_actor_role: input.actorRole,
      p_draft_id: input.draftId,
      p_action: input.action,
      p_edits: input.edits ?? null,
      p_review_notes: input.reviewNotes,
    });
    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(error ?? { message: 'Failed to review extracted draft atomically' });
    }
    return mapExtractedDraftRow(row);
  }

  async promoteApprovedDraftToBank(input: {
    readonly actorUserId: string;
    readonly actorRole: 'admin' | 'reviewer';
    readonly draftId: string;
    readonly subjectId: string;
    readonly sectionId: string;
    readonly topicLabel?: string | null;
    readonly difficulty?: QuestionDifficulty | null;
  }): Promise<QuestionVersionRecord> {
    const client = this.getClient(
      'Promote four-eyes approved draft into draft Question Bank version (no auto-publish)'
    );
    const { data, error } = await client.rpc('admin_promote_extracted_question_tx', {
      p_actor_user_id: input.actorUserId,
      p_actor_role: input.actorRole,
      p_draft_id: input.draftId,
      p_subject_id: input.subjectId,
      p_section_id: input.sectionId,
      p_topic_label: input.topicLabel ?? null,
      p_difficulty: input.difficulty ?? null,
    });
    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(error ?? { message: 'Failed to promote extracted draft atomically' });
    }
    const hydrated = await hydrateQuestionVersionRows(client, [row]);
    return hydrated[0]!;
  }
}

export function createAdminAuthService(): AdminAuthService {
  return new AdminAuthService(new SupabaseAdminAuthRepository());
}

export function createAdminFoundationService(actorUserId: string): AdminFoundationService {
  return new AdminFoundationService(new SupabaseAdminFoundationRepository(actorUserId));
}

export function createAdminAuthoringService(actorUserId: string): AdminAuthoringService {
  return new AdminAuthoringService(new SupabaseAdminAuthoringRepository(actorUserId));
}

export function createAdminHistoricalPaperService(
  actorUserId: string
): AdminHistoricalPaperService {
  return new AdminHistoricalPaperService(
    new SupabaseAdminHistoricalPaperRepository(actorUserId)
  );
}

export function createAdminIngestionService(actorUserId: string): AdminIngestionService {
  return new AdminIngestionService(
    new SupabaseAdminIngestionRepository(actorUserId),
    new SupabaseIngestionStorageAdapter(actorUserId)
  );
}
