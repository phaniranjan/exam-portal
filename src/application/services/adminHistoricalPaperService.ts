import type {
  AdminHistoricalPaperDetailDto,
  AdminHistoricalPaperListDto,
  AdminPrincipalDto,
} from '@/src/application/dto/admin';
import {
  AdminNotFoundError,
  assertStaffCapability,
  filterAndPaginateHistoricalPapers,
  InvalidAdminInputError,
  InvalidLifecycleTransitionError,
  normalizeHistoricalPaperFilter,
  pickPrimaryStaffRole,
  transitionHistoricalPaperLifecycle,
  validateAndNormalizeHistoricalPaperInput,
  type AdminExamSummary,
  type AdminPrincipal,
  type HistoricalPaperFilter,
  type HistoricalPaperInput,
  type HistoricalPaperQuestionProvenance,
  type HistoricalPaperRecord,
  type NormalizedHistoricalPaperFilter,
  type NormalizedHistoricalPaperInput,
  type PaperLifecycleAction,
  type QuestionBankPagination,
  type TransitionHistoricalPaperResult,
} from '@/src/domain/admin';

export interface CreateHistoricalPaperPersistenceInput extends NormalizedHistoricalPaperInput {
  readonly actorUserId: string;
  readonly actorRole: 'admin' | 'content_manager';
}

export interface UpdateHistoricalPaperPersistenceInput extends NormalizedHistoricalPaperInput {
  readonly actorUserId: string;
  readonly actorRole: 'admin' | 'content_manager';
  readonly paperId: string;
  readonly expectedUpdatedAt: string;
}

export interface LinkQuestionToPaperPersistenceInput {
  readonly actorUserId: string;
  readonly actorRole: 'admin' | 'content_manager';
  readonly paperId: string;
  readonly questionId: string;
  readonly questionNumber: number;
}

export interface PaginatedHistoricalPapersResult {
  readonly items: readonly HistoricalPaperRecord[];
  readonly pagination: QuestionBankPagination;
}

export interface AdminHistoricalPaperRepository {
  findExamById(examId: string): Promise<AdminExamSummary | null>;
  listHistoricalPapers(): Promise<readonly HistoricalPaperRecord[]>;
  queryHistoricalPapers?(
    filter: NormalizedHistoricalPaperFilter
  ): Promise<PaginatedHistoricalPapersResult>;
  findHistoricalPaperById(paperId: string): Promise<HistoricalPaperRecord | null>;
  listPaperQuestionProvenance(
    paperId: string
  ): Promise<readonly HistoricalPaperQuestionProvenance[]>;
  createHistoricalPaperWithAudit(
    input: CreateHistoricalPaperPersistenceInput
  ): Promise<HistoricalPaperRecord>;
  updateHistoricalPaperWithAudit(
    input: UpdateHistoricalPaperPersistenceInput
  ): Promise<HistoricalPaperRecord>;
  applyHistoricalPaperLifecycleTransitionWithAudit(
    transition: TransitionHistoricalPaperResult
  ): Promise<HistoricalPaperRecord>;
  linkQuestionToHistoricalPaperWithAudit(
    input: LinkQuestionToPaperPersistenceInput
  ): Promise<HistoricalPaperQuestionProvenance>;
}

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

export class AdminHistoricalPaperService {
  constructor(
    private readonly repo: AdminHistoricalPaperRepository,
    private readonly nowProvider: () => string = () => new Date().toISOString()
  ) {}

  private async assertValidExamAndClass(examId: string, targetClass: 6 | 9): Promise<void> {
    const exam = await this.repo.findExamById(examId);
    if (!exam) {
      throw new InvalidAdminInputError('Selected examination was not found.');
    }
    if (!exam.targetClasses.includes(targetClass)) {
      throw new InvalidAdminInputError(
        `Exam "${exam.name}" does not support Class ${targetClass}.`
      );
    }
  }

  async listPapers(
    principal: AdminPrincipal,
    filter: HistoricalPaperFilter = {}
  ): Promise<AdminHistoricalPaperListDto> {
    assertStaffCapability(principal, 'view_admin_portal');
    const normalized = normalizeHistoricalPaperFilter(filter);
    if (this.repo.queryHistoricalPapers) {
      const { items, pagination } = await this.repo.queryHistoricalPapers(normalized);
      return {
        principal: toPrincipalDto(principal),
        pagination,
        items,
      };
    }

    const allPapers = await this.repo.listHistoricalPapers();
    const { items, pagination } = filterAndPaginateHistoricalPapers(allPapers, normalized);
    return {
      principal: toPrincipalDto(principal),
      pagination,
      items,
    };
  }

  async getPaperDetail(
    principal: AdminPrincipal,
    paperId: string
  ): Promise<AdminHistoricalPaperDetailDto> {
    assertStaffCapability(principal, 'view_admin_portal');
    const normalizedId = paperId?.trim() ?? '';
    if (!normalizedId) throw new InvalidAdminInputError('paperId is required.');

    const [paper, questions] = await Promise.all([
      this.repo.findHistoricalPaperById(normalizedId),
      this.repo.listPaperQuestionProvenance(normalizedId),
    ]);
    if (!paper) {
      throw new AdminNotFoundError(`Historical paper "${normalizedId}" was not found.`);
    }

    return {
      principal: toPrincipalDto(principal),
      paper,
      questions,
    };
  }

  async createPaper(
    principal: AdminPrincipal,
    input: HistoricalPaperInput
  ): Promise<HistoricalPaperRecord> {
    assertStaffCapability(principal, 'manage_historical_papers');
    const normalized = validateAndNormalizeHistoricalPaperInput(input);
    await this.assertValidExamAndClass(normalized.examId, normalized.targetClass);

    const role = pickPrimaryStaffRole(principal, 'manage_historical_papers');
    const actorRole: 'admin' | 'content_manager' =
      role === 'admin' ? 'admin' : 'content_manager';

    return this.repo.createHistoricalPaperWithAudit({
      ...normalized,
      actorUserId: principal.id,
      actorRole,
    });
  }

  async updatePaper(
    principal: AdminPrincipal,
    input: HistoricalPaperInput & {
      readonly paperId: string;
      readonly expectedUpdatedAt: string;
    }
  ): Promise<HistoricalPaperRecord> {
    assertStaffCapability(principal, 'manage_historical_papers');
    const paperId = input.paperId?.trim() ?? '';
    const expectedUpdatedAt = input.expectedUpdatedAt?.trim() ?? '';
    if (!paperId) throw new InvalidAdminInputError('paperId is required.');
    if (!expectedUpdatedAt) {
      throw new InvalidAdminInputError('expectedUpdatedAt is required for optimistic updates.');
    }

    const existing = await this.repo.findHistoricalPaperById(paperId);
    if (!existing) {
      throw new AdminNotFoundError(`Historical paper "${paperId}" was not found.`);
    }
    if (existing.lifecycleStatus !== 'draft' && existing.lifecycleStatus !== 'rejected') {
      throw new InvalidLifecycleTransitionError(
        `Historical paper in "${existing.lifecycleStatus}" status cannot have metadata modified directly.`
      );
    }

    const normalized = validateAndNormalizeHistoricalPaperInput(input);
    await this.assertValidExamAndClass(normalized.examId, normalized.targetClass);

    const role = pickPrimaryStaffRole(principal, 'manage_historical_papers');
    const actorRole: 'admin' | 'content_manager' =
      role === 'admin' ? 'admin' : 'content_manager';

    return this.repo.updateHistoricalPaperWithAudit({
      ...normalized,
      paperId,
      expectedUpdatedAt,
      actorUserId: principal.id,
      actorRole,
    });
  }

  async transitionPaperLifecycle(
    principal: AdminPrincipal,
    input: {
      readonly paperId: string;
      readonly expectedStatus: string;
      readonly action: PaperLifecycleAction;
      readonly reviewNotes?: string | null;
    }
  ): Promise<HistoricalPaperRecord> {
    const paperId = input.paperId?.trim() ?? '';
    if (!paperId) throw new InvalidAdminInputError('paperId is required.');
    const expectedStatus = input.expectedStatus?.trim() ?? '';
    if (!expectedStatus) {
      throw new InvalidAdminInputError('expectedStatus is required for lifecycle transitions.');
    }

    const existing = await this.repo.findHistoricalPaperById(paperId);
    if (!existing) {
      throw new AdminNotFoundError(`Historical paper "${paperId}" was not found.`);
    }

    if (existing.lifecycleStatus !== expectedStatus) {
      // Delegate conflict detection cleanly or fail via lifecycle state check
      const transition = transitionHistoricalPaperLifecycle({
        paper: { ...existing, lifecycleStatus: expectedStatus as HistoricalPaperRecord['lifecycleStatus'] },
        action: input.action,
        actor: principal,
        reviewNotes: input.reviewNotes,
        nowIso: this.nowProvider(),
      });
      return this.repo.applyHistoricalPaperLifecycleTransitionWithAudit(transition);
    }

    const transition = transitionHistoricalPaperLifecycle({
      paper: existing,
      action: input.action,
      actor: principal,
      reviewNotes: input.reviewNotes,
      nowIso: this.nowProvider(),
    });

    return this.repo.applyHistoricalPaperLifecycleTransitionWithAudit(transition);
  }

  async linkQuestionToPaper(
    principal: AdminPrincipal,
    input: {
      readonly paperId: string;
      readonly questionId: string;
      readonly questionNumber: number;
    }
  ): Promise<HistoricalPaperQuestionProvenance> {
    assertStaffCapability(principal, 'manage_historical_papers');
    const paperId = input.paperId?.trim() ?? '';
    const questionId = input.questionId?.trim() ?? '';
    if (!paperId) throw new InvalidAdminInputError('paperId is required.');
    if (!questionId) throw new InvalidAdminInputError('questionId is required.');
    if (!Number.isInteger(input.questionNumber) || input.questionNumber < 1 || input.questionNumber > 300) {
      throw new InvalidAdminInputError('questionNumber must be an integer between 1 and 300.');
    }

    const existing = await this.repo.findHistoricalPaperById(paperId);
    if (!existing) {
      throw new AdminNotFoundError(`Historical paper "${paperId}" was not found.`);
    }
    if (existing.lifecycleStatus !== 'draft' && existing.lifecycleStatus !== 'rejected') {
      throw new InvalidLifecycleTransitionError(
        `Questions can only be linked while the historical paper is draft or rejected (current: "${existing.lifecycleStatus}").`
      );
    }

    const role = pickPrimaryStaffRole(principal, 'manage_historical_papers');
    const actorRole: 'admin' | 'content_manager' =
      role === 'admin' ? 'admin' : 'content_manager';

    return this.repo.linkQuestionToHistoricalPaperWithAudit({
      actorUserId: principal.id,
      actorRole,
      paperId,
      questionId,
      questionNumber: input.questionNumber,
    });
  }
}
