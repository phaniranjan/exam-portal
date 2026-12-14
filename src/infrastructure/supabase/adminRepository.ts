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
  AdminMockService,
  type AdminMockRepository,
} from '@/src/application/services/adminMockService';
import {
  AdminCoverageService,
  type AdminCoverageRepository,
  type CoverageDocumentRawSummary,
} from '@/src/application/services/adminCoverageService';
import type {
  AdminCoverageAuditSummaryItem,
  AdminCoverageQuestionReadinessDetail,
  AdminCoverageSourceDocumentDetail,
  AdminMockPaperQuestionItemDto,
} from '@/src/application/dto/admin';
import type {
  CoverageMatrixInputRow,
  CoverageTargetType,
  NormalizedCoverageMatrixFilter,
} from '@/src/domain/admin/coverageReadiness';
import type {
  GeneratedMockPaperRecord,
  GeneratedPaperRunRecord,
  MockBlueprintRecord,
  MockBlueprintSectionConfig,
  MockCandidateQuestion,
  MockGenerationShortfallDiagnostics,
  MockPaperLifecycleAction,
  NormalizedMockBlueprintInput,
  SelectedMockQuestion,
} from '@/src/domain/admin/mocks';
import {
  AdminConflictError,
  AdminForbiddenError,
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
  DetailedIngestionQualitySummary,
  DiagramBoundingBox,
  DraftReviewStatus,
  DuplicateResolutionMode,
  ExtractedQuestionDraftRecord,
  ExtractionOrigin,
  IngestionAuditEventRecord,
  IngestionBatchRecord,
  IngestionBatchStatus,
  IngestionJobRecord,
  IngestionJobStatus,
  IngestionQualityBreakdownRow,
  IngestionQualityReportScope,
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
  'submitted_by',
  'submitted_at',
  'reviewed_by',
  'approved_by',
  'answer_key_verified_by',
  'answer_key_verified_at',
  'validation_reconciled_at',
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
  if (code === '42501') return new AdminForbiddenError(msg);
  if (code === '22023') return new InvalidLifecycleTransitionError(msg);
  if (code === '22P02' || code === '23503' || code === '23514') {
    return new InvalidAdminInputError(msg);
  }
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
    submittedBy: row.submitted_by ? String(row.submitted_by) : null,
    submittedAt: row.submitted_at ? String(row.submitted_at) : null,
    reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null,
    approvedBy: row.approved_by ? String(row.approved_by) : null,
    answerKeyVerifiedBy: row.answer_key_verified_by ? String(row.answer_key_verified_by) : null,
    answerKeyVerifiedAt: row.answer_key_verified_at ? String(row.answer_key_verified_at) : null,
    validationReconciledAt: row.validation_reconciled_at
      ? String(row.validation_reconciled_at)
      : null,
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
    readonly examId?: string;
    readonly targetClass?: 6 | 9;
    readonly hasBlockingErrors?: boolean;
    readonly limit?: number;
    readonly offset?: number;
  } = {}): Promise<readonly ExtractedQuestionDraftRecord[]> {
    const client = this.getClient('List extracted_questions review queue for admin reviewers');
    const boundedLimit = Math.min(Math.max(Math.trunc(filter.limit ?? 100), 1), 100);
    const boundedOffset = Math.max(Math.trunc(filter.offset ?? 0), 0);

    let scopedDocIds: string[] | null = null;
    if (filter.examId || filter.targetClass !== undefined) {
      let docQuery = client.from('source_documents').select('id');
      if (filter.examId) docQuery = docQuery.eq('exam_id', filter.examId);
      if (filter.targetClass !== undefined) docQuery = docQuery.eq('target_class', filter.targetClass);
      const { data: docRows, error: docErr } = await docQuery.limit(500);
      if (docErr) throw mapAdminDbError(docErr);
      scopedDocIds = ((docRows ?? []) as Array<{ id?: unknown }>).map((r) => String(r.id));
      if (scopedDocIds.length === 0) return [];
    }

    let query = client
      .from('extracted_questions')
      .select(EXTRACTED_QUESTION_COLUMNS)
      .order('confidence_score', { ascending: true })
      .order('question_number', { ascending: true })
      .range(boundedOffset, boundedOffset + boundedLimit - 1);
    if (filter.sourceDocumentId) query = query.eq('source_document_id', filter.sourceDocumentId);
    if (filter.batchId) query = query.eq('batch_id', filter.batchId);
    if (filter.reviewStatus) query = query.eq('review_status', filter.reviewStatus);
    if (scopedDocIds) query = query.in('source_document_id', scopedDocIds);

    const { data, error } = await query;
    if (error) throw mapAdminDbError(error);
    const drafts = ((data ?? []) as unknown as Array<Record<string, unknown>>).map(
      mapExtractedDraftRow
    );
    if (filter.hasBlockingErrors === undefined) {
      return drafts;
    }
    return drafts.filter((draft) => {
      const hasBlocking = draft.validationErrors.some(
        (err) => err && typeof err === 'object' && (err as { severity?: unknown }).severity === 'error'
      );
      return filter.hasBlockingErrors ? hasBlocking : !hasBlocking;
    });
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
    readonly submittedBy?: string | null;
    readonly submittedAt?: string | null;
    readonly reviewedBy: string | null;
    readonly approvedBy: string | null;
    readonly approvedAt: string | null;
    readonly answerKeyVerifiedBy?: string | null;
    readonly answerKeyVerifiedAt?: string | null;
    readonly validationReconciledAt?: string | null;
    readonly reviewNotes: string | null;
    readonly edits?: Record<string, unknown> | null;
    readonly extractionFlags?: readonly string[];
    readonly validationErrors?: readonly unknown[];
    readonly expectedUpdatedAt?: string | null;
  }): Promise<ExtractedQuestionDraftRecord> {
    const client = this.getClient('Apply human review transition on extracted_question draft atomically');
    const { data, error } = await client.rpc('admin_review_extracted_question_tx', {
      p_actor_user_id: input.actorUserId,
      p_actor_role: input.actorRole,
      p_draft_id: input.draftId,
      p_action: input.action,
      p_edits: input.edits ?? null,
      p_review_notes: input.reviewNotes,
      p_extraction_flags: input.extractionFlags ? [...input.extractionFlags] : null,
      p_validation_errors: input.validationErrors ?? null,
      p_expected_updated_at: input.expectedUpdatedAt ?? null,
    });
    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(error ?? { message: 'Failed to review extracted draft atomically' });
    }
    return mapExtractedDraftRow(row);
  }

  async getQualityReport(filter: {
    readonly batchId?: string;
    readonly sourceDocumentId?: string;
    readonly examId?: string;
    readonly targetClass?: 6 | 9;
    readonly from?: string;
    readonly to?: string;
    readonly scope: IngestionQualityReportScope;
    readonly breakdownLimit: number;
  }): Promise<{
    readonly summary: DetailedIngestionQualitySummary;
    readonly breakdowns: readonly IngestionQualityBreakdownRow[];
  }> {
    const client = this.getClient('Aggregate ingestion quality metrics in PostgreSQL');
    const { data, error } = await client.rpc('admin_get_ingestion_quality_report', {
      p_batch_id: filter.batchId ?? null,
      p_source_document_id: filter.sourceDocumentId ?? null,
      p_exam_id: filter.examId ?? null,
      p_target_class: filter.targetClass ?? null,
      p_from: filter.from ?? null,
      p_to: filter.to ?? null,
      p_breakdown_scope: filter.scope,
      p_breakdown_limit: filter.breakdownLimit,
    });
    if (error || !data || typeof data !== 'object') {
      throw mapAdminDbError(error ?? { message: 'Failed to aggregate ingestion quality report' });
    }
    const payload = data as {
      summary?: DetailedIngestionQualitySummary;
      breakdowns?: IngestionQualityBreakdownRow[];
    };
    if (!payload.summary || !Array.isArray(payload.breakdowns)) {
      throw new Error('Malformed ingestion quality report response from PostgreSQL.');
    }
    return {
      summary: payload.summary,
      breakdowns: payload.breakdowns,
    };
  }

  async listAuditEvents(filter: {
    readonly batchId?: string;
    readonly sourceDocumentId?: string;
    readonly examId?: string;
    readonly targetClass?: 6 | 9;
    readonly action?: string;
    readonly actorUserId?: string;
    readonly from?: string;
    readonly to?: string;
    readonly cursorCreatedAt?: string;
    readonly cursorId?: string;
    readonly limit: number;
  }): Promise<readonly IngestionAuditEventRecord[]> {
    const client = this.getClient('List cursor-paginated ingestion audit events from PostgreSQL');
    const { data, error } = await client.rpc('admin_list_ingestion_audit_events', {
      p_batch_id: filter.batchId ?? null,
      p_source_document_id: filter.sourceDocumentId ?? null,
      p_exam_id: filter.examId ?? null,
      p_target_class: filter.targetClass ?? null,
      p_action: filter.action ?? null,
      p_actor_user_id: filter.actorUserId ?? null,
      p_from: filter.from ?? null,
      p_to: filter.to ?? null,
      p_cursor_created_at: filter.cursorCreatedAt ?? null,
      p_cursor_id: filter.cursorId ?? null,
      p_limit: filter.limit,
    });
    if (error) throw mapAdminDbError(error);
    return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
      eventId: String(row.event_id),
      eventSource:
        row.event_source === 'admin_audit_logs' ? 'admin_audit_logs' : 'content_review_history',
      action: String(row.action),
      actorUserId: String(row.actor_user_id),
      actorRole: String(row.actor_role),
      actorDisplayName: String(row.actor_display_name),
      targetType: String(row.target_type),
      targetId: String(row.target_id),
      batchId: row.batch_id ? String(row.batch_id) : null,
      batchName: row.batch_name ? String(row.batch_name) : null,
      sourceDocumentId: row.source_document_id ? String(row.source_document_id) : null,
      documentFilename: row.document_filename ? String(row.document_filename) : null,
      examId: row.exam_id ? String(row.exam_id) : null,
      examName: row.exam_name ? String(row.exam_name) : null,
      targetClass:
        row.target_class !== null && row.target_class !== undefined
          ? (Number(row.target_class) === 9 ? 9 : 6)
          : null,
      questionNumber:
        row.question_number !== null && row.question_number !== undefined
          ? Number(row.question_number)
          : null,
      sourcePage:
        row.source_page !== null && row.source_page !== undefined ? Number(row.source_page) : null,
      notes: row.notes ? String(row.notes) : null,
      metadata:
        row.metadata_json &&
        typeof row.metadata_json === 'object' &&
        !Array.isArray(row.metadata_json)
          ? (row.metadata_json as Record<string, unknown>)
          : {},
      createdAt: String(row.created_at),
    }));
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

const MOCK_BLUEPRINT_COLUMNS =
  'id, exam_id, target_class, blueprint_version, title, description, status, total_questions, total_marks, duration_minutes, marks_per_question, negative_marks_per_question, negative_marking_enabled, language_code, shuffle_questions, shuffle_options, recent_exclusion_limit, strict_recency_exclusion, allow_cross_pool_override, sections_config_json, topic_distribution_json, difficulty_distribution_json, created_by, updated_by, created_at, updated_at';

const GENERATED_PAPER_RUN_COLUMNS =
  'id, blueprint_id, blueprint_version, paper_id, exam_id, target_class, status, requested_question_count, selected_question_count, random_seed, shortfall_diagnostics_json, generated_by, created_at';

const GENERATED_MOCK_PAPER_COLUMNS =
  'id, blueprint_id, blueprint_version, exam_id, title, year, target_class, duration_minutes, total_marks, sections, language_code, shuffle_questions, shuffle_options, negative_marking_enabled, lifecycle_status, is_published, is_student_visible, prepared_by, reviewed_by, approved_by, published_by, review_notes, created_at, updated_at';

function mapBlueprintRow(row: Record<string, unknown>): MockBlueprintRecord {
  const diffRaw =
    row.difficulty_distribution_json && typeof row.difficulty_distribution_json === 'object'
      ? (row.difficulty_distribution_json as Record<string, unknown>)
      : {};
  const sectionsRaw = Array.isArray(row.sections_config_json)
    ? (row.sections_config_json as Array<Record<string, unknown>>)
    : [];
  const topicsRaw = Array.isArray(row.topic_distribution_json)
    ? (row.topic_distribution_json as Array<Record<string, unknown>>)
    : [];

  return {
    id: String(row.id),
    examId: String(row.exam_id),
    targetClass: Number(row.target_class) === 9 ? 9 : 6,
    blueprintVersion: Number(row.blueprint_version ?? 1),
    title: String(row.title),
    description: row.description ? String(row.description) : null,
    status: row.status === 'archived' ? 'archived' : 'active',
    totalQuestions: Number(row.total_questions),
    totalMarks: Number(row.total_marks),
    durationMinutes: Number(row.duration_minutes),
    marksPerQuestion: Number(row.marks_per_question),
    negativeMarksPerQuestion: Number(row.negative_marks_per_question ?? 0),
    negativeMarkingEnabled: Boolean(row.negative_marking_enabled),
    languageCode: String(row.language_code) as PaperLanguageCode,
    shuffleQuestions: Boolean(row.shuffle_questions),
    shuffleOptions: Boolean(row.shuffle_options),
    recentExclusionLimit: Number(row.recent_exclusion_limit ?? 3),
    strictRecencyExclusion: Boolean(row.strict_recency_exclusion),
    allowCrossPoolOverride: Boolean(row.allow_cross_pool_override),
    sectionsConfig: sectionsRaw.map((sec): MockBlueprintSectionConfig => ({
      sectionId: sec.sectionId ? String(sec.sectionId) : null,
      sectionName: String(sec.sectionName ?? ''),
      subjectId: sec.subjectId ? String(sec.subjectId) : null,
      questionCount: Number(sec.questionCount ?? 0),
      marksPerQuestion:
        sec.marksPerQuestion !== undefined ? Number(sec.marksPerQuestion) : undefined,
      negativeMarksPerQuestion:
        sec.negativeMarksPerQuestion !== undefined
          ? Number(sec.negativeMarksPerQuestion)
          : undefined,
      topicDistribution: Array.isArray(sec.topicDistribution)
        ? (sec.topicDistribution as Array<Record<string, unknown>>).map((tp) => ({
            topicLabel: String(tp.topicLabel ?? ''),
            questionCount: Number(tp.questionCount ?? 0),
          }))
        : [],
    })),
    topicDistribution: topicsRaw.map((t) => ({
      topicLabel: String(t.topicLabel ?? ''),
      questionCount: Number(t.questionCount ?? 0),
    })),
    difficultyDistribution: {
      easy: Number(diffRaw.easy ?? 0),
      medium: Number(diffRaw.medium ?? 0),
      difficult: Number(diffRaw.difficult ?? 0),
    },
    createdBy: String(row.created_by),
    updatedBy: row.updated_by ? String(row.updated_by) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapGeneratedPaperRunRow(row: Record<string, unknown>): GeneratedPaperRunRecord {
  const diagRaw =
    row.shortfall_diagnostics_json && typeof row.shortfall_diagnostics_json === 'object'
      ? (row.shortfall_diagnostics_json as MockGenerationShortfallDiagnostics)
      : null;
  return {
    id: String(row.id),
    blueprintId: String(row.blueprint_id),
    blueprintVersion: Number(row.blueprint_version),
    paperId: row.paper_id ? String(row.paper_id) : null,
    examId: String(row.exam_id),
    targetClass: Number(row.target_class) === 9 ? 9 : 6,
    status: row.status === 'FAILED_SHORTFALL' ? 'FAILED_SHORTFALL' : 'SUCCEEDED',
    requestedQuestionCount: Number(row.requested_question_count),
    selectedQuestionCount: Number(row.selected_question_count),
    randomSeed: String(row.random_seed),
    shortfallDiagnostics: diagRaw,
    generatedBy: String(row.generated_by),
    createdAt: String(row.created_at),
  };
}

function mapGeneratedMockPaperRow(
  row: Record<string, unknown>,
  examById: Map<string, { slug: string; name: string }>,
  questionCountByPaperId: Map<string, number>
): GeneratedMockPaperRecord {
  const examId = String(row.exam_id);
  const examMeta = examById.get(examId);
  return {
    id: String(row.id),
    blueprintId: row.blueprint_id ? String(row.blueprint_id) : null,
    blueprintVersion: row.blueprint_version !== null && row.blueprint_version !== undefined
      ? Number(row.blueprint_version)
      : null,
    examId,
    examSlug: examMeta?.slug ?? null,
    examName: examMeta?.name ?? null,
    title: String(row.title),
    year: Number(row.year),
    targetClass: Number(row.target_class) === 9 ? 9 : 6,
    durationMinutes: Number(row.duration_minutes),
    totalMarks: Number(row.total_marks),
    sections: Array.isArray(row.sections) ? row.sections.map(String) : [],
    languageCode: String(row.language_code ?? 'en') as PaperLanguageCode,
    shuffleQuestions: Boolean(row.shuffle_questions),
    shuffleOptions: Boolean(row.shuffle_options),
    negativeMarkingEnabled: Boolean(row.negative_marking_enabled),
    lifecycleStatus: String(row.lifecycle_status) as PaperLifecycleStatus,
    isPublished: Boolean(row.is_published),
    isStudentVisible: row.is_student_visible === undefined ? true : Boolean(row.is_student_visible),
    preparedBy: row.prepared_by ? String(row.prepared_by) : null,
    reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null,
    approvedBy: row.approved_by ? String(row.approved_by) : null,
    publishedBy: row.published_by ? String(row.published_by) : null,
    reviewNotes: row.review_notes ? String(row.review_notes) : null,
    questionCount: questionCountByPaperId.get(String(row.id)) ?? 0,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at ?? row.created_at),
  };
}

export class SupabaseAdminMockRepository implements AdminMockRepository {
  private readonly normalizedActorUserId: string;

  constructor(actorUserId: string) {
    const trimmed = actorUserId?.trim() ?? '';
    if (!trimmed) {
      throw new Error('Authenticated staff actorUserId is required for AdminMockRepository.');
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

  async findExamById(examId: string): Promise<AdminExamSummary | null> {
    const client = this.getClient('Validate exam metadata for mock blueprint');
    const { data, error } = await client
      .from('exams')
      .select(EXAM_COLUMNS)
      .eq('id', examId)
      .maybeSingle();
    if (error) throw new Error(`Failed to load exam: ${error.message}`);
    return data ? mapExamRow(data as unknown as Record<string, unknown>) : null;
  }

  async listBlueprints(): Promise<readonly MockBlueprintRecord[]> {
    const client = this.getClient('List mock test blueprints');
    const { data, error } = await client
      .from('mock_test_blueprints')
      .select(MOCK_BLUEPRINT_COLUMNS)
      .order('updated_at', { ascending: false });
    if (error) throw new Error(`Failed to list mock blueprints: ${error.message}`);
    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map(mapBlueprintRow);
  }

  async findBlueprintById(blueprintId: string): Promise<MockBlueprintRecord | null> {
    const client = this.getClient('Load mock blueprint by ID');
    const { data, error } = await client
      .from('mock_test_blueprints')
      .select(MOCK_BLUEPRINT_COLUMNS)
      .eq('id', blueprintId)
      .maybeSingle();
    if (error) throw new Error(`Failed to fetch mock blueprint: ${error.message}`);
    return data ? mapBlueprintRow(data as unknown as Record<string, unknown>) : null;
  }

  async upsertBlueprintWithAudit(input: {
    readonly blueprintId?: string | null;
    readonly actorUserId: string;
    readonly actorRole: 'admin' | 'content_manager';
    readonly normalized: NormalizedMockBlueprintInput;
  }): Promise<MockBlueprintRecord> {
    const client = this.getClient('Create or update mock blueprint atomically');
    const { data, error } = await client.rpc('admin_upsert_mock_blueprint_tx', {
      p_actor_user_id: input.actorUserId,
      p_actor_role: input.actorRole,
      p_blueprint_id: input.blueprintId ?? null,
      p_exam_id: input.normalized.examId,
      p_target_class: input.normalized.targetClass,
      p_title: input.normalized.title,
      p_description: input.normalized.description,
      p_status: input.normalized.status,
      p_total_questions: input.normalized.totalQuestions,
      p_total_marks: input.normalized.totalMarks,
      p_duration_minutes: input.normalized.durationMinutes,
      p_marks_per_question: input.normalized.marksPerQuestion,
      p_negative_marks_per_question: input.normalized.negativeMarksPerQuestion,
      p_negative_marking_enabled: input.normalized.negativeMarkingEnabled,
      p_language_code: input.normalized.languageCode,
      p_shuffle_questions: input.normalized.shuffleQuestions,
      p_shuffle_options: input.normalized.shuffleOptions,
      p_recent_exclusion_limit: input.normalized.recentExclusionLimit,
      p_strict_recency_exclusion: input.normalized.strictRecencyExclusion,
      p_allow_cross_pool_override: input.normalized.allowCrossPoolOverride,
      p_sections_config_json: input.normalized.sectionsConfig,
      p_topic_distribution_json: input.normalized.topicDistribution,
      p_difficulty_distribution_json: input.normalized.difficultyDistribution,
    });
    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(error ?? { message: 'Failed to save mock blueprint' });
    }
    return mapBlueprintRow(row);
  }

  async listEligibleMockCandidates(params: {
    readonly examId: string;
    readonly targetClass: 6 | 9;
    readonly allowCrossPoolOverride: boolean;
  }): Promise<readonly MockCandidateQuestion[]> {
    const client = this.getClient('Load published mock-eligible question versions and key status');
    let query = client
      .from('question_versions')
      .select(
        'id, question_id, version_number, exam_id, target_class, subject_id, section_id, section_name, topic_label, difficulty, lifecycle_status, is_mock_eligible, question_text, options'
      )
      .eq('lifecycle_status', 'published')
      .eq('is_mock_eligible', true);

    if (!params.allowCrossPoolOverride) {
      query = query.eq('exam_id', params.examId).eq('target_class', params.targetClass);
    }

    const { data, error } = await query;
    if (error) {
      throw new Error(`Failed to query mock question bank candidates: ${error.message}`);
    }

    const versionRows = (data ?? []) as unknown as Array<Record<string, unknown>>;
    if (versionRows.length === 0) return [];

    const versionIds = versionRows.map((r) => String(r.id));
    const { data: keyRows, error: keyErr } = await client
      .from('question_answer_keys')
      .select('question_version_id')
      .in('question_version_id', versionIds)
      .eq('is_current', true);

    if (keyErr) {
      throw new Error(`Failed to verify candidate current answer keys: ${keyErr.message}`);
    }

    const validVersionIds = new Set(
      ((keyRows ?? []) as Array<{ question_version_id?: string }>)
        .map((k) => k.question_version_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
    );

    return versionRows.map((row) => {
      const qvId = String(row.id);
      const rawOptions =
        row.options && typeof row.options === 'object' && !Array.isArray(row.options)
          ? (row.options as Record<string, unknown>)
          : {};
      const options: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawOptions)) {
        if (typeof v === 'string') options[k] = v;
      }

      return {
        questionId: String(row.question_id),
        questionVersionId: qvId,
        versionNumber: Number(row.version_number ?? 1),
        examId: String(row.exam_id),
        targetClass: Number(row.target_class) === 9 ? 9 : 6,
        subjectId: row.subject_id ? String(row.subject_id) : null,
        sectionId: row.section_id ? String(row.section_id) : null,
        sectionName: String(row.section_name ?? ''),
        topicLabel: row.topic_label ? String(row.topic_label) : null,
        difficulty: String(row.difficulty) as QuestionDifficulty,
        lifecycleStatus: String(row.lifecycle_status) as QuestionLifecycleStatus,
        isMockEligible: Boolean(row.is_mock_eligible),
        hasApprovedCurrentAnswerKey: validVersionIds.has(qvId),
        questionText: String(row.question_text ?? ''),
        options,
      };
    });
  }

  async listRecentUsedQuestionIds(params: {
    readonly examId: string;
    readonly targetClass: 6 | 9;
    readonly limitRecentMocks: number;
    readonly targetStudentUserId?: string | null;
  }): Promise<readonly string[]> {
    if (params.limitRecentMocks <= 0) return [];
    const client = this.getClient('Inspect recent generated mock logical question_ids for recency avoidance');
    const excluded = new Set<string>();

    // 1. Exclude logical question_ids used in the student's recent attempts when specified
    if (params.targetStudentUserId) {
      const { data: studentAttempts, error: stuErr } = await client
        .from('user_attempts')
        .select('id, paper_id')
        .eq('user_id', params.targetStudentUserId)
        .order('created_at', { ascending: false })
        .limit(params.limitRecentMocks);

      if (stuErr) {
        throw new Error(`Failed to query student recent attempts: ${stuErr.message}`);
      }

      const paperIds = Array.from(
        new Set(
          ((studentAttempts ?? []) as Array<{ paper_id?: string }>)
            .map((a) => a.paper_id)
            .filter((id): id is string => typeof id === 'string')
        )
      );
      if (paperIds.length > 0) {
        const { data: tpqRows } = await client
          .from('test_paper_questions')
          .select('question_id')
          .in('paper_id', paperIds);
        for (const r of (tpqRows ?? []) as Array<{ question_id?: string }>) {
          if (r.question_id) excluded.add(r.question_id);
        }
        const { data: qRows } = await client
          .from('questions')
          .select('id')
          .in('paper_id', paperIds);
        for (const r of (qRows ?? []) as Array<{ id?: string }>) {
          if (r.id) excluded.add(r.id);
        }
      }
      return Array.from(excluded);
    }

    // 2. Global pool recency across recent generated mocks in the same exam/class
    const { data: recentMocks, error: mockErr } = await client
      .from('test_papers')
      .select('id')
      .eq('paper_origin', 'GENERATED_MOCK')
      .eq('exam_id', params.examId)
      .eq('target_class', params.targetClass)
      .neq('lifecycle_status', 'archived')
      .order('created_at', { ascending: false })
      .limit(params.limitRecentMocks);

    if (mockErr) {
      throw new Error(`Failed to query recent generated mocks: ${mockErr.message}`);
    }

    const recentPaperIds = ((recentMocks ?? []) as Array<{ id?: string }>)
      .map((p) => p.id)
      .filter((id): id is string => typeof id === 'string');
    if (recentPaperIds.length === 0) return [];

    const { data: usedRows, error: usedErr } = await client
      .from('test_paper_questions')
      .select('question_id')
      .in('paper_id', recentPaperIds);

    if (usedErr) {
      throw new Error(`Failed to query recent mock question IDs: ${usedErr.message}`);
    }
    for (const r of (usedRows ?? []) as Array<{ question_id?: string }>) {
      if (r.question_id) excluded.add(r.question_id);
    }
    return Array.from(excluded);
  }

  async createGeneratedMockWithRunAndAudit(input: {
    readonly actorUserId: string;
    readonly actorRole: 'admin' | 'content_manager';
    readonly blueprintId: string;
    readonly title: string;
    readonly year: number;
    readonly seed: string;
    readonly selectedQuestions: readonly SelectedMockQuestion[];
    readonly excludedRecentQuestionIds: readonly string[];
    readonly selectionMetadata: Record<string, unknown>;
  }): Promise<{
    readonly paper: GeneratedMockPaperRecord;
    readonly run: GeneratedPaperRunRecord;
  }> {
    const client = this.getClient('Persist generated mock paper, question snapshots, and run audit');
    const selectedPayload = input.selectedQuestions.map((q) => ({
      question_id: q.questionId,
      question_version_id: q.questionVersionId,
      question_number: q.questionNumber,
      section_id: q.sectionId,
      section_name: q.sectionName,
      subject_id: q.subjectId,
      topic_label: q.topicLabel,
      difficulty: q.difficulty,
      marks: q.marks,
      negative_marks: q.negativeMarks,
    }));

    const { data, error } = await client.rpc('admin_create_generated_mock_tx', {
      p_actor_user_id: input.actorUserId,
      p_actor_role: input.actorRole,
      p_blueprint_id: input.blueprintId,
      p_title: input.title,
      p_year: input.year,
      p_random_seed: input.seed,
      p_selected_items_json: selectedPayload,
      p_excluded_recent_question_ids: [...input.excludedRecentQuestionIds],
      p_selection_metadata_json: input.selectionMetadata,
    });

    if (error || !data || typeof data !== 'object') {
      throw mapAdminDbError(error ?? { message: 'Failed to create generated mock atomically' });
    }
    const payload = data as { paper: Record<string, unknown>; run: Record<string, unknown> };
    const exams = await this.loadExamLookupMap(client);
    const countMap = new Map<string, number>([
      [String(payload.paper.id), input.selectedQuestions.length],
    ]);

    return {
      paper: mapGeneratedMockPaperRow(payload.paper, exams, countMap),
      run: mapGeneratedPaperRunRow(payload.run),
    };
  }

  async recordShortfallRunWithAudit(input: {
    readonly actorUserId: string;
    readonly actorRole: 'admin' | 'content_manager';
    readonly blueprintId: string;
    readonly seed: string;
    readonly selectedCount: number;
    readonly diagnostics: MockGenerationShortfallDiagnostics;
    readonly excludedRecentQuestionIds: readonly string[];
  }): Promise<GeneratedPaperRunRecord> {
    const client = this.getClient('Record fail-closed mock generation shortfall diagnostics');
    const { data, error } = await client.rpc('admin_record_mock_shortfall_run_tx', {
      p_actor_user_id: input.actorUserId,
      p_actor_role: input.actorRole,
      p_blueprint_id: input.blueprintId,
      p_random_seed: input.seed,
      p_selected_count: input.selectedCount,
      p_shortfall_diagnostics_json: input.diagnostics,
      p_excluded_recent_question_ids: [...input.excludedRecentQuestionIds],
    });
    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(error ?? { message: 'Failed to record mock shortfall run' });
    }
    return mapGeneratedPaperRunRow(row);
  }

  private async loadExamLookupMap(
    client: ReturnType<typeof this.getClient>
  ): Promise<Map<string, { slug: string; name: string }>> {
    const { data } = await client.from('exams').select('id, slug, name');
    const map = new Map<string, { slug: string; name: string }>();
    for (const row of (data ?? []) as Array<{ id: string; slug: string; name: string }>) {
      map.set(String(row.id), { slug: String(row.slug), name: String(row.name) });
    }
    return map;
  }

  async listGeneratedMockPapers(): Promise<readonly GeneratedMockPaperRecord[]> {
    const client = this.getClient('List generated mock test papers');
    const [{ data: paperRows, error: pErr }, exams] = await Promise.all([
      client
        .from('test_papers')
        .select(GENERATED_MOCK_PAPER_COLUMNS)
        .eq('paper_origin', 'GENERATED_MOCK')
        .order('created_at', { ascending: false }),
      this.loadExamLookupMap(client),
    ]);
    if (pErr) throw new Error(`Failed to list generated mock papers: ${pErr.message}`);

    const rows = (paperRows ?? []) as unknown as Array<Record<string, unknown>>;
    const paperIds = rows.map((r) => String(r.id));
    const countMap = new Map<string, number>();

    if (paperIds.length > 0) {
      const { data: tpqRows } = await client
        .from('test_paper_questions')
        .select('paper_id')
        .in('paper_id', paperIds);
      for (const r of (tpqRows ?? []) as Array<{ paper_id?: string }>) {
        if (r.paper_id) {
          countMap.set(r.paper_id, (countMap.get(r.paper_id) ?? 0) + 1);
        }
      }
    }

    return rows.map((row) => mapGeneratedMockPaperRow(row, exams, countMap));
  }

  async findGeneratedMockPaperDetail(paperId: string): Promise<{
    readonly paper: GeneratedMockPaperRecord;
    readonly run: GeneratedPaperRunRecord | null;
    readonly questions: readonly AdminMockPaperQuestionItemDto[];
  } | null> {
    const client = this.getClient('Load generated mock paper detail and pinned question versions');
    const [{ data: paperRow, error: pErr }, exams] = await Promise.all([
      client
        .from('test_papers')
        .select(GENERATED_MOCK_PAPER_COLUMNS)
        .eq('id', paperId)
        .eq('paper_origin', 'GENERATED_MOCK')
        .maybeSingle(),
      this.loadExamLookupMap(client),
    ]);
    if (pErr) throw new Error(`Failed to load generated mock paper: ${pErr.message}`);
    if (!paperRow) return null;

    const [{ data: tpqRows, error: qErr }, { data: runRow }] = await Promise.all([
      client
        .from('test_paper_questions')
        .select(
          'question_id, question_version_id, question_number, section_name, topic_label, difficulty, marks, negative_marks'
        )
        .eq('paper_id', paperId)
        .order('question_number', { ascending: true }),
      client
        .from('generated_paper_runs')
        .select(GENERATED_PAPER_RUN_COLUMNS)
        .eq('paper_id', paperId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    if (qErr) throw new Error(`Failed to load generated mock questions: ${qErr.message}`);
    const pinnedRows = (tpqRows ?? []) as unknown as Array<Record<string, unknown>>;
    const qvIds = pinnedRows.map((r) => String(r.question_version_id));
    const qvById = new Map<string, { versionNumber: number; questionText: string }>();

    if (qvIds.length > 0) {
      const { data: qvRows } = await client
        .from('question_versions')
        .select('id, version_number, question_text')
        .in('id', qvIds);
      for (const qv of (qvRows ?? []) as Array<Record<string, unknown>>) {
        qvById.set(String(qv.id), {
          versionNumber: Number(qv.version_number ?? 1),
          questionText: String(qv.question_text ?? ''),
        });
      }
    }

    const countMap = new Map<string, number>([[paperId, pinnedRows.length]]);
    const questions: AdminMockPaperQuestionItemDto[] = pinnedRows.map((row) => {
      const qvId = String(row.question_version_id);
      const qvMeta = qvById.get(qvId);
      return {
        questionNumber: Number(row.question_number),
        questionId: String(row.question_id),
        questionVersionId: qvId,
        versionNumber: qvMeta?.versionNumber ?? 1,
        sectionName: String(row.section_name),
        topicLabel: row.topic_label ? String(row.topic_label) : null,
        difficulty: String(row.difficulty),
        questionText: qvMeta?.questionText ?? '',
        marks: Number(row.marks),
        negativeMarks: Number(row.negative_marks ?? 0),
      };
    });

    return {
      paper: mapGeneratedMockPaperRow(paperRow as unknown as Record<string, unknown>, exams, countMap),
      run: runRow ? mapGeneratedPaperRunRow(runRow as unknown as Record<string, unknown>) : null,
      questions,
    };
  }

  async listGeneratedPaperRuns(limit = 20): Promise<readonly GeneratedPaperRunRecord[]> {
    const client = this.getClient('List recent mock generation runs');
    const { data, error } = await client
      .from('generated_paper_runs')
      .select(GENERATED_PAPER_RUN_COLUMNS)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw new Error(`Failed to list mock generation runs: ${error.message}`);
    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map(
      mapGeneratedPaperRunRow
    );
  }

  async transitionGeneratedMockLifecycleWithAudit(input: {
    readonly actorUserId: string;
    readonly actorRole: 'admin' | 'content_manager' | 'reviewer';
    readonly paperId: string;
    readonly expectedPreviousStatus: GeneratedMockPaperRecord['lifecycleStatus'];
    readonly action: MockPaperLifecycleAction;
    readonly reviewNotes: string | null;
  }): Promise<GeneratedMockPaperRecord> {
    const client = this.getClient('Transition generated mock lifecycle atomically');
    const { data, error } = await client.rpc('admin_transition_generated_mock_lifecycle_tx', {
      p_actor_user_id: input.actorUserId,
      p_actor_role: input.actorRole,
      p_paper_id: input.paperId,
      p_expected_status: input.expectedPreviousStatus,
      p_action: input.action,
      p_review_notes: input.reviewNotes,
    });
    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(error ?? { message: 'Failed to transition generated mock lifecycle' });
    }
    const exams = await this.loadExamLookupMap(client);
    const { count } = await client
      .from('test_paper_questions')
      .select('id', { count: 'exact', head: true })
      .eq('paper_id', input.paperId);
    const countMap = new Map<string, number>([[input.paperId, count ?? 0]]);
    return mapGeneratedMockPaperRow(row, exams, countMap);
  }
}

export function createAdminMockService(actorUserId: string): AdminMockService {
  return new AdminMockService(new SupabaseAdminMockRepository(actorUserId));
}

export class SupabaseAdminCoverageRepository implements AdminCoverageRepository {
  private readonly normalizedActorUserId: string;

  constructor(actorUserId: string) {
    const trimmed = actorUserId?.trim() ?? '';
    if (!trimmed) {
      throw new Error('Authenticated staff actorUserId is required for AdminCoverageRepository.');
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

  async fetchCoverageRaw(filter: NormalizedCoverageMatrixFilter): Promise<{
    readonly documentSummary: CoverageDocumentRawSummary;
    readonly items: readonly CoverageMatrixInputRow[];
  }> {
    const client = this.getClient('Aggregate content coverage & readiness metrics in PostgreSQL');
    const { data, error } = await client.rpc('admin_get_content_coverage_raw', {
      p_exam_id: filter.examId ?? null,
      p_target_class: filter.targetClass ?? null,
      p_year: filter.year ?? null,
      p_year_from: filter.yearFrom ?? null,
      p_year_to: filter.yearTo ?? null,
      p_pdf_kind: filter.pdfKind ?? null,
      p_ingestion_status: filter.ingestionStatus ?? null,
    });
    if (error || !data || typeof data !== 'object') {
      throw mapAdminDbError(error ?? { message: 'Failed to load content coverage report' });
    }
    const payload = data as {
      documentSummary?: CoverageDocumentRawSummary;
      items?: CoverageMatrixInputRow[];
    };
    if (!payload.documentSummary || !Array.isArray(payload.items)) {
      throw new Error('Malformed content coverage response from PostgreSQL.');
    }
    return {
      documentSummary: payload.documentSummary,
      items: payload.items,
    };
  }

  async fetchPaperReadinessDetailRaw(
    targetType: CoverageTargetType,
    targetId: string
  ): Promise<{
    readonly row: CoverageMatrixInputRow;
    readonly sourceDocuments: readonly AdminCoverageSourceDocumentDetail[];
    readonly questions: readonly AdminCoverageQuestionReadinessDetail[];
    readonly reviewHistory: readonly AdminCoverageAuditSummaryItem[];
  } | null> {
    const client = this.getClient('Load paper/document readiness drill-down from PostgreSQL');
    const { data, error } = await client.rpc('admin_get_paper_readiness_detail_raw', {
      p_target_type: targetType,
      p_target_id: targetId,
    });
    if (error) {
      if (error.code === 'P0002') {
        return null;
      }
      throw mapAdminDbError(error);
    }
    if (!data || typeof data !== 'object') {
      return null;
    }
    const payload = data as {
      row?: CoverageMatrixInputRow;
      sourceDocuments?: AdminCoverageSourceDocumentDetail[];
      questions?: AdminCoverageQuestionReadinessDetail[];
      reviewHistory?: AdminCoverageAuditSummaryItem[];
    };
    if (!payload.row) return null;
    return {
      row: payload.row,
      sourceDocuments: Array.isArray(payload.sourceDocuments) ? payload.sourceDocuments : [],
      questions: Array.isArray(payload.questions) ? payload.questions : [],
      reviewHistory: Array.isArray(payload.reviewHistory) ? payload.reviewHistory : [],
    };
  }

  async setSourceDocumentExpectedQuestionsTx(input: {
    readonly actorUserId: string;
    readonly actorRole: 'admin' | 'content_manager';
    readonly sourceDocumentId: string;
    readonly expectedQuestionCount: number | null;
    readonly sourcePdfCompared: boolean;
  }): Promise<{
    readonly sourceDocumentId: string;
    readonly expectedQuestionCount: number | null;
    readonly sourcePdfCompared: boolean;
    readonly attestedBy: string | null;
    readonly attestedAt: string | null;
    readonly verifiedAt: string | null;
  }> {
    const client = this.getClient('Update verified expected_question_count on source_document');
    const { data, error } = await client.rpc('admin_set_source_document_expected_questions_tx', {
      p_actor_user_id: input.actorUserId,
      p_actor_role: input.actorRole,
      p_source_document_id: input.sourceDocumentId,
      p_expected_question_count: input.expectedQuestionCount,
      p_source_pdf_compared: input.sourcePdfCompared,
    });
    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(error ?? { message: 'Failed to update expected question count' });
    }
    return {
      sourceDocumentId: String(row.id),
      expectedQuestionCount:
        typeof row.expected_question_count === 'number' ? row.expected_question_count : null,
      sourcePdfCompared: Boolean(row.expected_question_count_pdf_compared),
      attestedBy: row.expected_question_count_attested_by
        ? String(row.expected_question_count_attested_by)
        : null,
      attestedAt: row.expected_question_count_attested_at
        ? String(row.expected_question_count_attested_at)
        : null,
      verifiedAt: row.expected_question_count_verified_at
        ? String(row.expected_question_count_verified_at)
        : null,
    };
  }

  async verifyExtractedClassificationTx(input: {
    readonly actorUserId: string;
    readonly actorRole: 'admin' | 'reviewer';
    readonly draftId: string;
    readonly subjectId: string;
    readonly sectionId: string;
    readonly topicLabel: string;
    readonly notes: string | null;
  }): Promise<{
    readonly draftId: string;
    readonly classificationVerifiedAt: string;
  }> {
    const client = this.getClient('Verify extracted draft subject/topic classification atomically');
    const { data, error } = await client.rpc('admin_verify_extracted_classification_tx', {
      p_actor_user_id: input.actorUserId,
      p_actor_role: input.actorRole,
      p_draft_id: input.draftId,
      p_subject_id: input.subjectId,
      p_section_id: input.sectionId,
      p_topic_label: input.topicLabel,
      p_notes: input.notes,
    });
    const row = firstRpcRow(data);
    if (error || !row) {
      throw mapAdminDbError(error ?? { message: 'Failed to verify draft classification' });
    }
    return {
      draftId: String(row.id),
      classificationVerifiedAt: String(row.classification_verified_at),
    };
  }
}

export function createAdminCoverageService(actorUserId: string): AdminCoverageService {
  return new AdminCoverageService(new SupabaseAdminCoverageRepository(actorUserId));
}
