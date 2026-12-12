import type {
  AdminDashboardSummaryDto,
  AdminPrincipalDto,
  AdminQuestionBankListDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';
import {
  AdminNotFoundError,
  assertStaffCapability,
  filterAndPaginateQuestionVersions,
  InvalidAdminInputError,
  pickPrimaryStaffRole,
  transitionQuestionLifecycle,
  type AdminAuditLogEntry,
  type AdminAuditLogInput,
  type AdminExamSectionSummary,
  type AdminExamSummary,
  type AdminPrincipal,
  type AdminSubjectSummary,
  type QuestionBankFilter,
  type QuestionLifecycleAction,
  type QuestionLifecycleStatus,
  type QuestionVersionRecord,
  type TransitionLifecycleResult,
} from '@/src/domain/admin';

export interface CreateExamInput {
  readonly slug: string;
  readonly name: string;
  readonly targetClasses: readonly number[];
}

export interface CreateSubjectInput {
  readonly examId: string;
  readonly targetClass: 6 | 9;
  readonly slug: string;
  readonly name: string;
  readonly displayOrder: number;
}

export interface CreateExamSectionInput {
  readonly examId: string;
  readonly targetClass: 6 | 9;
  readonly subjectId: string | null;
  readonly slug: string;
  readonly name: string;
  readonly displayOrder: number;
  readonly defaultQuestionCount: number;
  readonly defaultMarksPerQuestion: number;
}

export interface AdminFoundationRepository {
  listExams(): Promise<readonly AdminExamSummary[]>;
  createExam(input: CreateExamInput): Promise<AdminExamSummary>;
  updateExamTargetClasses(
    examId: string,
    targetClasses: readonly number[]
  ): Promise<AdminExamSummary | null>;

  listSubjects(): Promise<readonly AdminSubjectSummary[]>;
  createSubject(input: CreateSubjectInput): Promise<AdminSubjectSummary>;
  setSubjectActive(subjectId: string, isActive: boolean): Promise<AdminSubjectSummary | null>;

  listExamSections(): Promise<readonly AdminExamSectionSummary[]>;
  createExamSection(input: CreateExamSectionInput): Promise<AdminExamSectionSummary>;
  setExamSectionActive(
    sectionId: string,
    isActive: boolean
  ): Promise<AdminExamSectionSummary | null>;

  listQuestionVersions(): Promise<readonly QuestionVersionRecord[]>;
  findQuestionVersionById(versionId: string): Promise<QuestionVersionRecord | null>;
  applyQuestionLifecycleTransition(
    transition: TransitionLifecycleResult
  ): Promise<QuestionVersionRecord>;

  listRecentAuditLogs(limit: number): Promise<readonly AdminAuditLogEntry[]>;
  appendAuditLog(entry: AdminAuditLogInput): Promise<void>;
}

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function toPrincipalDto(principal: AdminPrincipal): AdminPrincipalDto {
  return {
    id: principal.id,
    displayName: principal.displayName,
    email: principal.email,
    accountType: 'staff',
    accountStatus: principal.accountStatus,
    roles: principal.roles,
  };
}

function normalizeSlug(raw: string, label: string): string {
  const normalized = raw.trim().toLowerCase();
  if (!SLUG_REGEX.test(normalized)) {
    throw new InvalidAdminInputError(
      `${label} slug must be lowercase alphanumeric with hyphens (e.g. "aissee-math").`
    );
  }
  return normalized;
}

function normalizeName(raw: string, label: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 2 || trimmed.length > 120) {
    throw new InvalidAdminInputError(`${label} name must be between 2 and 120 characters.`);
  }
  return trimmed;
}

function normalizeTargetClasses(classes: readonly number[]): readonly number[] {
  const unique = Array.from(new Set(classes)).sort((a, b) => a - b);
  if (unique.length === 0 || !unique.every((c) => c === 6 || c === 9)) {
    throw new InvalidAdminInputError('targetClasses must contain valid values (6 and/or 9).');
  }
  return unique;
}

export class AdminFoundationService {
  constructor(
    private readonly repo: AdminFoundationRepository,
    private readonly nowProvider: () => string = () => new Date().toISOString()
  ) {}

  async getDashboardSummary(principal: AdminPrincipal): Promise<AdminDashboardSummaryDto> {
    assertStaffCapability(principal, 'view_admin_portal');

    const [exams, subjects, sections, versions, recentAuditLogs] = await Promise.all([
      this.repo.listExams(),
      this.repo.listSubjects(),
      this.repo.listExamSections(),
      this.repo.listQuestionVersions(),
      this.repo.listRecentAuditLogs(10),
    ]);

    const lifecycleCounts: Record<QuestionLifecycleStatus, number> = {
      draft: 0,
      in_review: 0,
      approved: 0,
      published: 0,
      rejected: 0,
      retired: 0,
    };
    for (const v of versions) {
      lifecycleCounts[v.lifecycleStatus] += 1;
    }

    return {
      principal: toPrincipalDto(principal),
      lifecycleCounts,
      totalExams: exams.length,
      activeSubjects: subjects.filter((s) => s.isActive).length,
      activeSections: sections.filter((s) => s.isActive).length,
      recentAuditLogs,
    };
  }

  async getTaxonomyOverview(principal: AdminPrincipal): Promise<AdminTaxonomyOverviewDto> {
    assertStaffCapability(principal, 'view_admin_portal');
    const [exams, subjects, sections] = await Promise.all([
      this.repo.listExams(),
      this.repo.listSubjects(),
      this.repo.listExamSections(),
    ]);

    return {
      principal: toPrincipalDto(principal),
      exams,
      subjects,
      sections,
    };
  }

  async createExam(
    principal: AdminPrincipal,
    input: CreateExamInput
  ): Promise<AdminExamSummary> {
    assertStaffCapability(principal, 'manage_exams');
    const slug = normalizeSlug(input.slug, 'Exam');
    const name = normalizeName(input.name, 'Exam');
    const targetClasses = normalizeTargetClasses(input.targetClasses);

    const created = await this.repo.createExam({ slug, name, targetClasses });
    await this.repo.appendAuditLog({
      actorUserId: principal.id,
      actorRole: pickPrimaryStaffRole(principal, 'manage_exams'),
      action: 'EXAM_CREATED',
      targetType: 'exam',
      targetId: created.id,
      metadata: { slug: created.slug, targetClasses },
    });
    return created;
  }

  async updateExamTargetClasses(
    principal: AdminPrincipal,
    examId: string,
    targetClasses: readonly number[]
  ): Promise<AdminExamSummary> {
    assertStaffCapability(principal, 'manage_exams');
    const normalizedId = examId.trim();
    if (!normalizedId) {
      throw new InvalidAdminInputError('examId is required.');
    }
    const validClasses = normalizeTargetClasses(targetClasses);
    const updated = await this.repo.updateExamTargetClasses(normalizedId, validClasses);
    if (!updated) {
      throw new AdminNotFoundError('Exam was not found.');
    }
    await this.repo.appendAuditLog({
      actorUserId: principal.id,
      actorRole: pickPrimaryStaffRole(principal, 'manage_exams'),
      action: 'EXAM_CLASSES_UPDATED',
      targetType: 'exam',
      targetId: updated.id,
      metadata: { targetClasses: validClasses },
    });
    return updated;
  }

  async createSubject(
    principal: AdminPrincipal,
    input: CreateSubjectInput
  ): Promise<AdminSubjectSummary> {
    assertStaffCapability(principal, 'manage_taxonomy');
    const examId = input.examId.trim();
    if (!examId) throw new InvalidAdminInputError('examId is required.');
    if (input.targetClass !== 6 && input.targetClass !== 9) {
      throw new InvalidAdminInputError('targetClass must be 6 or 9.');
    }
    const slug = normalizeSlug(input.slug, 'Subject');
    const name = normalizeName(input.name, 'Subject');
    const displayOrder = Number.isInteger(input.displayOrder) && input.displayOrder >= 1 ? input.displayOrder : 1;

    const created = await this.repo.createSubject({
      examId,
      targetClass: input.targetClass,
      slug,
      name,
      displayOrder,
    });
    await this.repo.appendAuditLog({
      actorUserId: principal.id,
      actorRole: pickPrimaryStaffRole(principal, 'manage_taxonomy'),
      action: 'SUBJECT_CREATED',
      targetType: 'subject',
      targetId: created.id,
      metadata: { examId, targetClass: input.targetClass, slug },
    });
    return created;
  }

  async setSubjectActive(
    principal: AdminPrincipal,
    subjectId: string,
    isActive: boolean
  ): Promise<AdminSubjectSummary> {
    assertStaffCapability(principal, 'manage_taxonomy');
    const updated = await this.repo.setSubjectActive(subjectId.trim(), isActive);
    if (!updated) {
      throw new AdminNotFoundError('Subject was not found.');
    }
    await this.repo.appendAuditLog({
      actorUserId: principal.id,
      actorRole: pickPrimaryStaffRole(principal, 'manage_taxonomy'),
      action: isActive ? 'SUBJECT_ACTIVATED' : 'SUBJECT_DEACTIVATED',
      targetType: 'subject',
      targetId: updated.id,
      metadata: { isActive },
    });
    return updated;
  }

  async createExamSection(
    principal: AdminPrincipal,
    input: CreateExamSectionInput
  ): Promise<AdminExamSectionSummary> {
    assertStaffCapability(principal, 'manage_taxonomy');
    const examId = input.examId.trim();
    if (!examId) throw new InvalidAdminInputError('examId is required.');
    if (input.targetClass !== 6 && input.targetClass !== 9) {
      throw new InvalidAdminInputError('targetClass must be 6 or 9.');
    }
    const slug = normalizeSlug(input.slug, 'Section');
    const name = normalizeName(input.name, 'Section');
    const displayOrder = Number.isInteger(input.displayOrder) && input.displayOrder >= 1 ? input.displayOrder : 1;
    const defaultQuestionCount =
      Number.isInteger(input.defaultQuestionCount) && input.defaultQuestionCount >= 0
        ? input.defaultQuestionCount
        : 25;
    const defaultMarksPerQuestion =
      typeof input.defaultMarksPerQuestion === 'number' && input.defaultMarksPerQuestion >= 0
        ? input.defaultMarksPerQuestion
        : 2;

    const created = await this.repo.createExamSection({
      examId,
      targetClass: input.targetClass,
      subjectId: input.subjectId?.trim() || null,
      slug,
      name,
      displayOrder,
      defaultQuestionCount,
      defaultMarksPerQuestion,
    });
    await this.repo.appendAuditLog({
      actorUserId: principal.id,
      actorRole: pickPrimaryStaffRole(principal, 'manage_taxonomy'),
      action: 'SECTION_CREATED',
      targetType: 'exam_section',
      targetId: created.id,
      metadata: { examId, targetClass: input.targetClass, slug },
    });
    return created;
  }

  async setExamSectionActive(
    principal: AdminPrincipal,
    sectionId: string,
    isActive: boolean
  ): Promise<AdminExamSectionSummary> {
    assertStaffCapability(principal, 'manage_taxonomy');
    const updated = await this.repo.setExamSectionActive(sectionId.trim(), isActive);
    if (!updated) {
      throw new AdminNotFoundError('Exam section was not found.');
    }
    await this.repo.appendAuditLog({
      actorUserId: principal.id,
      actorRole: pickPrimaryStaffRole(principal, 'manage_taxonomy'),
      action: isActive ? 'SECTION_ACTIVATED' : 'SECTION_DEACTIVATED',
      targetType: 'exam_section',
      targetId: updated.id,
      metadata: { isActive },
    });
    return updated;
  }

  async listQuestionBank(
    principal: AdminPrincipal,
    filter: QuestionBankFilter = {}
  ): Promise<AdminQuestionBankListDto> {
    assertStaffCapability(principal, 'view_admin_portal');
    const records = await this.repo.listQuestionVersions();
    const { items, pagination } = filterAndPaginateQuestionVersions(records, filter);
    return {
      principal: toPrincipalDto(principal),
      pagination,
      items,
    };
  }

  async transitionQuestionVersionLifecycle(
    principal: AdminPrincipal,
    input: {
      readonly versionId: string;
      readonly action: QuestionLifecycleAction;
      readonly reviewNotes?: string | null;
    }
  ): Promise<QuestionVersionRecord> {
    const versionId = input.versionId?.trim() ?? '';
    if (!versionId) {
      throw new InvalidAdminInputError('versionId is required.');
    }

    const existing = await this.repo.findQuestionVersionById(versionId);
    if (!existing) {
      throw new AdminNotFoundError(`Question version "${versionId}" was not found.`);
    }

    const transition = transitionQuestionLifecycle({
      version: existing,
      action: input.action,
      actor: principal,
      reviewNotes: input.reviewNotes,
      nowIso: this.nowProvider(),
    });

    const updated = await this.repo.applyQuestionLifecycleTransition(transition);
    await this.repo.appendAuditLog({
      actorUserId: principal.id,
      actorRole: transition.actorRole,
      action: `QUESTION_LIFECYCLE_${input.action.toUpperCase()}`,
      targetType: 'question_version',
      targetId: updated.id,
      metadata: {
        previousStatus: transition.previousStatus,
        nextStatus: transition.nextStatus,
        versionNumber: updated.versionNumber,
      },
    });
    return updated;
  }
}
