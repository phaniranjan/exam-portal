import 'server-only';
import { createPrivilegedServiceRoleClient } from '@/lib/supabaseServer';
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
  AdminConflictError,
  FourEyesViolationError,
  InvalidAdminInputError,
  InvalidLifecycleTransitionError,
  type AdminAuditLogEntry,
  type AdminAuditLogInput,
  type AdminExamSectionSummary,
  type AdminExamSummary,
  type AdminSubjectSummary,
  type QuestionDifficulty,
  type QuestionLifecycleStatus,
  type QuestionOriginSource,
  type QuestionVersionRecord,
  type StaffRole,
  type TransitionLifecycleResult,
} from '@/src/domain/admin';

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

function mapAdminDbError(err: { code?: string; message?: string }): Error {
  const code = err.code ?? '';
  const msg = err.message ?? 'Admin persistence operation failed.';
  if (code === '23505') return new AdminConflictError(msg);
  if (code === '23514' && msg.toLowerCase().includes('four_eyes')) {
    return new FourEyesViolationError(msg);
  }
  if (code === '22023') return new InvalidLifecycleTransitionError(msg);
  if (code === '23503' || code === '23514') return new InvalidAdminInputError(msg);
  return new Error(msg);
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

  async createExam(input: CreateExamInput): Promise<AdminExamSummary> {
    const client = this.getClient('Create exam entry in admin taxonomy');
    const { data, error } = await client
      .from('exams')
      .insert({
        slug: input.slug,
        name: input.name,
        target_classes: [...input.targetClasses],
      })
      .select(EXAM_COLUMNS)
      .maybeSingle();

    if (error || !data) {
      throw mapAdminDbError(error ?? { message: 'Failed to create exam' });
    }
    return mapExamRow(data as unknown as Record<string, unknown>);
  }

  async updateExamTargetClasses(
    examId: string,
    targetClasses: readonly number[]
  ): Promise<AdminExamSummary | null> {
    const client = this.getClient('Update exam target classes in admin taxonomy');
    const { data, error } = await client
      .from('exams')
      .update({ target_classes: [...targetClasses] })
      .eq('id', examId)
      .select(EXAM_COLUMNS)
      .maybeSingle();
    if (error) throw mapAdminDbError(error);
    return data ? mapExamRow(data as unknown as Record<string, unknown>) : null;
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

  async createSubject(input: CreateSubjectInput): Promise<AdminSubjectSummary> {
    const client = this.getClient('Create subject in admin taxonomy');
    const { data, error } = await client
      .from('subjects')
      .insert({
        exam_id: input.examId,
        target_class: input.targetClass,
        slug: input.slug,
        name: input.name,
        display_order: input.displayOrder,
      })
      .select(SUBJECT_COLUMNS)
      .maybeSingle();
    if (error || !data) {
      throw mapAdminDbError(error ?? { message: 'Failed to create subject' });
    }
    return mapSubjectRow(data as unknown as Record<string, unknown>);
  }

  async setSubjectActive(
    subjectId: string,
    isActive: boolean
  ): Promise<AdminSubjectSummary | null> {
    const client = this.getClient('Toggle subject active state');
    const { data, error } = await client
      .from('subjects')
      .update({ is_active: isActive, updated_at: new Date().toISOString() })
      .eq('id', subjectId)
      .select(SUBJECT_COLUMNS)
      .maybeSingle();
    if (error) throw mapAdminDbError(error);
    return data ? mapSubjectRow(data as unknown as Record<string, unknown>) : null;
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

  async createExamSection(input: CreateExamSectionInput): Promise<AdminExamSectionSummary> {
    const client = this.getClient('Create exam section in admin taxonomy');
    const { data, error } = await client
      .from('exam_sections')
      .insert({
        exam_id: input.examId,
        target_class: input.targetClass,
        subject_id: input.subjectId,
        slug: input.slug,
        name: input.name,
        display_order: input.displayOrder,
        default_question_count: input.defaultQuestionCount,
        default_marks_per_question: input.defaultMarksPerQuestion,
      })
      .select(SECTION_COLUMNS)
      .maybeSingle();
    if (error || !data) {
      throw mapAdminDbError(error ?? { message: 'Failed to create exam section' });
    }
    return mapSectionRow(data as unknown as Record<string, unknown>);
  }

  async setExamSectionActive(
    sectionId: string,
    isActive: boolean
  ): Promise<AdminExamSectionSummary | null> {
    const client = this.getClient('Toggle exam section active state');
    const { data, error } = await client
      .from('exam_sections')
      .update({ is_active: isActive, updated_at: new Date().toISOString() })
      .eq('id', sectionId)
      .select(SECTION_COLUMNS)
      .maybeSingle();
    if (error) throw mapAdminDbError(error);
    return data ? mapSectionRow(data as unknown as Record<string, unknown>) : null;
  }

  private async hydrateQuestionVersions(
    rows: readonly Record<string, unknown>[]
  ): Promise<QuestionVersionRecord[]> {
    if (rows.length === 0) return [];
    const client = this.getClient('Hydrate question bank exam/subject labels');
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

  async applyQuestionLifecycleTransition(
    transition: TransitionLifecycleResult
  ): Promise<QuestionVersionRecord> {
    const client = this.getClient('Apply verified question version lifecycle transition');
    const { data, error } = await client
      .from('question_versions')
      .update({
        lifecycle_status: transition.nextStatus,
        reviewed_by: transition.reviewedBy,
        approved_by: transition.approvedBy,
        published_by: transition.publishedBy,
        review_notes: transition.reviewNotes,
        submitted_for_review_at: transition.submittedForReviewAt,
        approved_at: transition.approvedAt,
        published_at: transition.publishedAt,
        retired_at: transition.retiredAt,
        updated_at: new Date().toISOString(),
      })
      .eq('id', transition.versionId)
      .select(QUESTION_VERSION_COLUMNS)
      .maybeSingle();

    if (error || !data) {
      throw mapAdminDbError(error ?? { message: 'Failed to update question lifecycle status' });
    }
    const hydrated = await this.hydrateQuestionVersions([
      data as unknown as Record<string, unknown>,
    ]);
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

  async appendAuditLog(entry: AdminAuditLogInput): Promise<void> {
    const client = this.getClient('Append admin audit log entry');
    const { error } = await client.from('admin_audit_logs').insert({
      actor_user_id: entry.actorUserId,
      actor_role: entry.actorRole,
      action: entry.action,
      target_type: entry.targetType,
      target_id: entry.targetId,
      metadata_json: entry.metadata,
    });
    if (error) {
      throw mapAdminDbError(error);
    }
  }
}

export function createAdminAuthService(): AdminAuthService {
  return new AdminAuthService(new SupabaseAdminAuthRepository());
}

export function createAdminFoundationService(actorUserId: string): AdminFoundationService {
  return new AdminFoundationService(new SupabaseAdminFoundationRepository(actorUserId));
}
