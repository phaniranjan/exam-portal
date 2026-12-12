export type StaffRole = 'admin' | 'content_manager' | 'reviewer';

export type QuestionLifecycleStatus =
  | 'draft'
  | 'in_review'
  | 'approved'
  | 'published'
  | 'rejected'
  | 'retired';

export type QuestionOriginSource = 'MANUAL_AUTHORED' | 'AI_EXTRACTED' | 'SEED_IMPORT';
export type QuestionDifficulty = 'easy' | 'medium' | 'difficult';
export type QuestionType = 'single_choice';

export type QuestionLifecycleAction =
  | 'submit_for_review'
  | 'approve'
  | 'reject'
  | 'return_to_draft'
  | 'publish'
  | 'retire';

export type AdminCapability =
  | 'view_admin_portal'
  | 'manage_exams'
  | 'manage_taxonomy'
  | 'submit_question_for_review'
  | 'return_question_to_draft'
  | 'review_question_decision'
  | 'publish_question_version'
  | 'retire_question_version';

export class AdminAuthRequiredError extends Error {
  constructor(message = 'Staff authentication is required.') {
    super(message);
    this.name = 'AdminAuthRequiredError';
  }
}

export class AdminForbiddenError extends Error {
  constructor(message = 'You do not have permission to perform this administrative operation.') {
    super(message);
    this.name = 'AdminForbiddenError';
  }
}

export class AdminNotFoundError extends Error {
  constructor(message = 'Requested administrative resource was not found.') {
    super(message);
    this.name = 'AdminNotFoundError';
  }
}

export class AdminConflictError extends Error {
  constructor(message = 'Administrative resource conflict.') {
    super(message);
    this.name = 'AdminConflictError';
  }
}

export class InvalidAdminInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidAdminInputError';
  }
}

export class InvalidLifecycleTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidLifecycleTransitionError';
  }
}

export class FourEyesViolationError extends Error {
  constructor(
    message = 'Four-eyes verification requires an independent reviewer distinct from the preparer.'
  ) {
    super(message);
    this.name = 'FourEyesViolationError';
  }
}

export interface AdminPrincipal {
  readonly id: string;
  readonly accountType: 'staff' | 'guardian' | 'student';
  readonly accountStatus: string;
  readonly displayName: string;
  readonly email: string | null;
  readonly roles: readonly StaffRole[];
}

export interface AdminExamSummary {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly targetClasses: readonly number[];
  readonly createdAt: string;
}

export interface AdminSubjectSummary {
  readonly id: string;
  readonly examId: string;
  readonly targetClass: 6 | 9;
  readonly slug: string;
  readonly name: string;
  readonly displayOrder: number;
  readonly isActive: boolean;
  readonly createdAt: string;
}

export interface AdminExamSectionSummary {
  readonly id: string;
  readonly examId: string;
  readonly targetClass: 6 | 9;
  readonly subjectId: string | null;
  readonly slug: string;
  readonly name: string;
  readonly displayOrder: number;
  readonly defaultQuestionCount: number;
  readonly defaultMarksPerQuestion: number;
  readonly isActive: boolean;
  readonly createdAt: string;
}

export interface QuestionVersionRecord {
  readonly id: string;
  readonly questionId: string;
  readonly versionNumber: number;
  readonly examId: string;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly targetClass: 6 | 9;
  readonly subjectId: string | null;
  readonly subjectName: string | null;
  readonly sectionId: string | null;
  readonly sectionName: string;
  readonly topicLabel: string | null;
  readonly difficulty: QuestionDifficulty;
  readonly questionType: QuestionType;
  readonly originSource: QuestionOriginSource;
  readonly aiConfidenceScore: number | null;
  readonly lifecycleStatus: QuestionLifecycleStatus;
  readonly questionText: string;
  readonly options: Readonly<Record<string, string>>;
  readonly diagramUrl: string | null;
  readonly originYear: number | null;
  readonly preparedBy: string | null;
  readonly reviewedBy: string | null;
  readonly approvedBy: string | null;
  readonly publishedBy: string | null;
  readonly reviewNotes: string | null;
  readonly submittedForReviewAt: string | null;
  readonly approvedAt: string | null;
  readonly publishedAt: string | null;
  readonly retiredAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AdminAuditLogInput {
  readonly actorUserId: string;
  readonly actorRole: StaffRole;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly metadata: Record<string, unknown>;
}

export interface AdminAuditLogEntry {
  readonly id: string;
  readonly actorUserId: string;
  readonly actorRole: StaffRole;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly createdAt: string;
}

export const STAFF_ROLES: readonly StaffRole[] = ['admin', 'content_manager', 'reviewer'];

const CAPABILITY_ROLE_MATRIX: Record<AdminCapability, readonly StaffRole[]> = {
  view_admin_portal: ['admin', 'content_manager', 'reviewer'],
  manage_exams: ['admin'],
  manage_taxonomy: ['admin', 'content_manager'],
  submit_question_for_review: ['admin', 'content_manager'],
  return_question_to_draft: ['admin', 'content_manager'],
  review_question_decision: ['admin', 'reviewer'],
  publish_question_version: ['admin', 'reviewer'],
  retire_question_version: ['admin'],
};

export function extractStaffRoles(rawRoles: readonly string[]): readonly StaffRole[] {
  return rawRoles.filter((role): role is StaffRole =>
    STAFF_ROLES.includes(role as StaffRole)
  );
}

export function pickPrimaryStaffRole(
  principal: Pick<AdminPrincipal, 'roles'>,
  capability: AdminCapability
): StaffRole {
  const allowed = CAPABILITY_ROLE_MATRIX[capability];
  for (const role of allowed) {
    if (principal.roles.includes(role)) {
      return role;
    }
  }
  return principal.roles[0] ?? 'admin';
}

export function assertStaffCapability(
  principal: AdminPrincipal,
  capability: AdminCapability
): void {
  if (principal.accountType !== 'staff') {
    throw new AdminForbiddenError('Only active staff accounts can access admin operations.');
  }
  if (principal.accountStatus !== 'active') {
    throw new AdminForbiddenError(
      `Staff account is not active (status: "${principal.accountStatus}").`
    );
  }
  const staffRoles = extractStaffRoles(principal.roles);
  if (staffRoles.length === 0) {
    throw new AdminForbiddenError('At least one staff role is required.');
  }
  const allowed = CAPABILITY_ROLE_MATRIX[capability];
  if (!staffRoles.some((role) => allowed.includes(role))) {
    throw new AdminForbiddenError(
      `Role(s) [${staffRoles.join(', ')}] lack permission for capability "${capability}".`
    );
  }
}

export interface TransitionLifecycleInput {
  readonly version: QuestionVersionRecord;
  readonly action: QuestionLifecycleAction;
  readonly actor: AdminPrincipal;
  readonly reviewNotes?: string | null;
  readonly nowIso: string;
}

export interface TransitionLifecycleResult {
  readonly versionId: string;
  readonly action: QuestionLifecycleAction;
  readonly previousStatus: QuestionLifecycleStatus;
  readonly nextStatus: QuestionLifecycleStatus;
  readonly actorRole: StaffRole;
  readonly reviewedBy: string | null;
  readonly approvedBy: string | null;
  readonly publishedBy: string | null;
  readonly reviewNotes: string | null;
  readonly submittedForReviewAt: string | null;
  readonly approvedAt: string | null;
  readonly publishedAt: string | null;
  readonly retiredAt: string | null;
}

export function transitionQuestionLifecycle(
  input: TransitionLifecycleInput
): TransitionLifecycleResult {
  const { version, action, actor, nowIso } = input;
  const trimmedNotes = input.reviewNotes?.trim() ? input.reviewNotes.trim() : null;

  const capabilityByAction: Record<QuestionLifecycleAction, AdminCapability> = {
    submit_for_review: 'submit_question_for_review',
    approve: 'review_question_decision',
    reject: 'review_question_decision',
    return_to_draft: 'return_question_to_draft',
    publish: 'publish_question_version',
    retire: 'retire_question_version',
  };

  const capability = capabilityByAction[action];
  assertStaffCapability(actor, capability);
  const actorRole = pickPrimaryStaffRole(actor, capability);

  const prev = version.lifecycleStatus;
  if (prev === 'retired') {
    throw new InvalidLifecycleTransitionError(
      'Retired question versions are terminal and cannot be transitioned.'
    );
  }

  switch (action) {
    case 'submit_for_review': {
      if (prev !== 'draft') {
        throw new InvalidLifecycleTransitionError(
          `Only draft question versions can be submitted for review (current: "${prev}").`
        );
      }
      return {
        versionId: version.id,
        action,
        previousStatus: prev,
        nextStatus: 'in_review',
        actorRole,
        reviewedBy: version.reviewedBy,
        approvedBy: null,
        publishedBy: null,
        reviewNotes: trimmedNotes ?? version.reviewNotes,
        submittedForReviewAt: nowIso,
        approvedAt: null,
        publishedAt: null,
        retiredAt: null,
      };
    }

    case 'approve': {
      if (prev !== 'in_review') {
        throw new InvalidLifecycleTransitionError(
          `Only in_review question versions can be approved (current: "${prev}").`
        );
      }
      if (version.preparedBy && version.preparedBy === actor.id) {
        throw new FourEyesViolationError(
          'The staff member who prepared a question version cannot approve it.'
        );
      }
      return {
        versionId: version.id,
        action,
        previousStatus: prev,
        nextStatus: 'approved',
        actorRole,
        reviewedBy: actor.id,
        approvedBy: actor.id,
        publishedBy: null,
        reviewNotes: trimmedNotes ?? version.reviewNotes,
        submittedForReviewAt: version.submittedForReviewAt,
        approvedAt: nowIso,
        publishedAt: null,
        retiredAt: null,
      };
    }

    case 'reject': {
      if (prev !== 'in_review') {
        throw new InvalidLifecycleTransitionError(
          `Only in_review question versions can be rejected (current: "${prev}").`
        );
      }
      if (!trimmedNotes) {
        throw new InvalidAdminInputError(
          'Review notes explaining the reason are required when rejecting a question version.'
        );
      }
      return {
        versionId: version.id,
        action,
        previousStatus: prev,
        nextStatus: 'rejected',
        actorRole,
        reviewedBy: actor.id,
        approvedBy: null,
        publishedBy: null,
        reviewNotes: trimmedNotes,
        submittedForReviewAt: version.submittedForReviewAt,
        approvedAt: null,
        publishedAt: null,
        retiredAt: null,
      };
    }

    case 'return_to_draft': {
      if (prev !== 'rejected') {
        throw new InvalidLifecycleTransitionError(
          `Only rejected question versions can be returned to draft (current: "${prev}").`
        );
      }
      return {
        versionId: version.id,
        action,
        previousStatus: prev,
        nextStatus: 'draft',
        actorRole,
        reviewedBy: version.reviewedBy,
        approvedBy: null,
        publishedBy: null,
        reviewNotes: trimmedNotes ?? version.reviewNotes,
        submittedForReviewAt: null,
        approvedAt: null,
        publishedAt: null,
        retiredAt: null,
      };
    }

    case 'publish': {
      // AI_EXTRACTED and manual drafts must NEVER skip human approval before publication.
      if (prev !== 'approved') {
        throw new InvalidLifecycleTransitionError(
          `Question version must be in "approved" state before publishing (current: "${prev}").`
        );
      }
      if (version.originSource !== 'SEED_IMPORT') {
        if (!version.approvedBy || !version.approvedAt) {
          throw new FourEyesViolationError(
            'An independent approval record is required before publishing.'
          );
        }
        if (version.preparedBy && version.preparedBy === actor.id) {
          throw new FourEyesViolationError(
            'The question preparer cannot publish their own question version.'
          );
        }
      }
      return {
        versionId: version.id,
        action,
        previousStatus: prev,
        nextStatus: 'published',
        actorRole,
        reviewedBy: version.reviewedBy,
        approvedBy: version.approvedBy,
        publishedBy: actor.id,
        reviewNotes: trimmedNotes ?? version.reviewNotes,
        submittedForReviewAt: version.submittedForReviewAt,
        approvedAt: version.approvedAt,
        publishedAt: nowIso,
        retiredAt: null,
      };
    }

    case 'retire': {
      if (prev !== 'published') {
        throw new InvalidLifecycleTransitionError(
          `Only published question versions can be retired (current: "${prev}").`
        );
      }
      return {
        versionId: version.id,
        action,
        previousStatus: prev,
        nextStatus: 'retired',
        actorRole,
        reviewedBy: version.reviewedBy,
        approvedBy: version.approvedBy,
        publishedBy: version.publishedBy,
        reviewNotes: trimmedNotes ?? version.reviewNotes,
        submittedForReviewAt: version.submittedForReviewAt,
        approvedAt: version.approvedAt,
        publishedAt: version.publishedAt,
        retiredAt: nowIso,
      };
    }
  }
}

export interface QuestionBankFilter {
  readonly examId?: string;
  readonly targetClass?: 6 | 9;
  readonly subjectId?: string;
  readonly sectionId?: string;
  readonly lifecycleStatus?: QuestionLifecycleStatus;
  readonly originSource?: QuestionOriginSource;
  readonly searchQuery?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface QuestionBankPagination {
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
  readonly totalPages: number;
  readonly hasNextPage: boolean;
  readonly hasPreviousPage: boolean;
}

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;

export function filterAndPaginateQuestionVersions(
  records: readonly QuestionVersionRecord[],
  filter: QuestionBankFilter
): {
  readonly items: readonly QuestionVersionRecord[];
  readonly pagination: QuestionBankPagination;
} {
  const page = filter.page ?? 1;
  const pageSize = filter.pageSize ?? DEFAULT_PAGE_SIZE;
  if (!Number.isInteger(page) || page < 1) {
    throw new InvalidAdminInputError('page must be a positive integer.');
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    throw new InvalidAdminInputError(
      `pageSize must be an integer between 1 and ${MAX_PAGE_SIZE}.`
    );
  }

  const examId = filter.examId?.trim() ?? '';
  const subjectId = filter.subjectId?.trim() ?? '';
  const sectionId = filter.sectionId?.trim() ?? '';
  const q = filter.searchQuery?.trim().toLowerCase() ?? '';

  const filtered = records
    .filter((rec) => {
      if (examId && rec.examId !== examId) return false;
      if (filter.targetClass !== undefined && rec.targetClass !== filter.targetClass) return false;
      if (subjectId && rec.subjectId !== subjectId) return false;
      if (sectionId && rec.sectionId !== sectionId) return false;
      if (filter.lifecycleStatus && rec.lifecycleStatus !== filter.lifecycleStatus) return false;
      if (filter.originSource && rec.originSource !== filter.originSource) return false;
      if (q) {
        const hay = `${rec.questionText} ${rec.sectionName} ${rec.topicLabel ?? ''} ${rec.examName ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const aMs = Date.parse(a.updatedAt) || 0;
      const bMs = Date.parse(b.updatedAt) || 0;
      if (aMs !== bMs) return bMs - aMs;
      return a.id.localeCompare(b.id);
    });

  const totalItems = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const offset = (page - 1) * pageSize;

  return {
    items: filtered.slice(offset, offset + pageSize),
    pagination: {
      page,
      pageSize,
      totalItems,
      totalPages,
      hasNextPage: page < totalPages,
      hasPreviousPage: page > 1,
    },
  };
}
