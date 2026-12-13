import { randomUUID } from 'node:crypto';
import type {
  AdminGeneratedMockDetailDto,
  AdminMockOverviewDto,
  AdminMockPaperQuestionItemDto,
  AdminMockPreviewDto,
  AdminPrincipalDto,
} from '@/src/application/dto/admin';
import {
  AdminNotFoundError,
  assertStaffCapability,
  InvalidAdminInputError,
  pickPrimaryStaffRole,
  type AdminExamSummary,
  type AdminPrincipal,
} from '@/src/domain/admin';
import {
  filterEligibleMockCandidates,
  selectQuestionsForMockBlueprint,
  transitionGeneratedMockLifecycle,
  validateAndNormalizeMockBlueprintInput,
  type GeneratedMockPaperRecord,
  type GeneratedPaperRunRecord,
  type MockBlueprintInput,
  type MockBlueprintRecord,
  type MockCandidateQuestion,
  type MockGenerationShortfallDiagnostics,
  type MockPaperLifecycleAction,
  type NormalizedMockBlueprintInput,
  type SelectedMockQuestion,
} from '@/src/domain/admin/mocks';

export interface AdminMockRepository {
  findExamById(examId: string): Promise<AdminExamSummary | null>;
  listBlueprints(): Promise<readonly MockBlueprintRecord[]>;
  findBlueprintById(blueprintId: string): Promise<MockBlueprintRecord | null>;
  upsertBlueprintWithAudit(input: {
    readonly blueprintId?: string | null;
    readonly actorUserId: string;
    readonly actorRole: 'admin' | 'content_manager';
    readonly normalized: NormalizedMockBlueprintInput;
  }): Promise<MockBlueprintRecord>;
  listEligibleMockCandidates(params: {
    readonly examId: string;
    readonly targetClass: 6 | 9;
    readonly allowCrossPoolOverride: boolean;
  }): Promise<readonly MockCandidateQuestion[]>;
  listRecentUsedQuestionIds(params: {
    readonly examId: string;
    readonly targetClass: 6 | 9;
    readonly limitRecentMocks: number;
    readonly targetStudentUserId?: string | null;
  }): Promise<readonly string[]>;
  createGeneratedMockWithRunAndAudit(input: {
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
  }>;
  recordShortfallRunWithAudit(input: {
    readonly actorUserId: string;
    readonly actorRole: 'admin' | 'content_manager';
    readonly blueprintId: string;
    readonly seed: string;
    readonly selectedCount: number;
    readonly diagnostics: MockGenerationShortfallDiagnostics;
    readonly excludedRecentQuestionIds: readonly string[];
  }): Promise<GeneratedPaperRunRecord>;
  listGeneratedMockPapers(): Promise<readonly GeneratedMockPaperRecord[]>;
  findGeneratedMockPaperDetail(paperId: string): Promise<{
    readonly paper: GeneratedMockPaperRecord;
    readonly run: GeneratedPaperRunRecord | null;
    readonly questions: readonly AdminMockPaperQuestionItemDto[];
  } | null>;
  listGeneratedPaperRuns(limit?: number): Promise<readonly GeneratedPaperRunRecord[]>;
  transitionGeneratedMockLifecycleWithAudit(input: {
    readonly actorUserId: string;
    readonly actorRole: 'admin' | 'content_manager' | 'reviewer';
    readonly paperId: string;
    readonly expectedPreviousStatus: GeneratedMockPaperRecord['lifecycleStatus'];
    readonly action: MockPaperLifecycleAction;
    readonly reviewNotes: string | null;
  }): Promise<GeneratedMockPaperRecord>;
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

export class MockShortfallError extends Error {
  constructor(
    message: string,
    readonly diagnostics: MockGenerationShortfallDiagnostics,
    readonly run: GeneratedPaperRunRecord
  ) {
    super(message);
    this.name = 'MockShortfallError';
  }
}

export class AdminMockService {
  constructor(private readonly repo: AdminMockRepository) {}

  async getOverview(principal: AdminPrincipal): Promise<AdminMockOverviewDto> {
    assertStaffCapability(principal, 'view_admin_portal');
    const [blueprints, generatedPapers, recentRuns] = await Promise.all([
      this.repo.listBlueprints(),
      this.repo.listGeneratedMockPapers(),
      this.repo.listGeneratedPaperRuns(20),
    ]);
    return {
      principal: toPrincipalDto(principal),
      blueprints,
      generatedPapers,
      recentRuns,
    };
  }

  async upsertBlueprint(
    principal: AdminPrincipal,
    input: MockBlueprintInput & { readonly blueprintId?: string | null }
  ): Promise<MockBlueprintRecord> {
    assertStaffCapability(principal, 'manage_mock_blueprints');
    const role = pickPrimaryStaffRole(principal, 'manage_mock_blueprints');
    const actorRole: 'admin' | 'content_manager' =
      role === 'admin' ? 'admin' : 'content_manager';

    const examId = input.examId?.trim() ?? '';
    const exam = await this.repo.findExamById(examId);
    if (!exam) {
      throw new InvalidAdminInputError('Selected exam was not found.');
    }

    const normalized = validateAndNormalizeMockBlueprintInput(input, exam.targetClasses);
    return this.repo.upsertBlueprintWithAudit({
      blueprintId: input.blueprintId?.trim() || null,
      actorUserId: principal.id,
      actorRole,
      normalized,
    });
  }

  async previewBlueprint(
    principal: AdminPrincipal,
    input: {
      readonly blueprintId: string;
      readonly targetStudentUserId?: string | null;
      readonly seed?: string | null;
    }
  ): Promise<AdminMockPreviewDto> {
    assertStaffCapability(principal, 'view_admin_portal');
    const blueprintId = input.blueprintId?.trim() ?? '';
    if (!blueprintId) throw new InvalidAdminInputError('blueprintId is required.');

    const blueprint = await this.repo.findBlueprintById(blueprintId);
    if (!blueprint) {
      throw new AdminNotFoundError(`Mock blueprint "${blueprintId}" was not found.`);
    }

    const [candidates, recentIds] = await Promise.all([
      this.repo.listEligibleMockCandidates({
        examId: blueprint.examId,
        targetClass: blueprint.targetClass,
        allowCrossPoolOverride: blueprint.allowCrossPoolOverride,
      }),
      this.repo.listRecentUsedQuestionIds({
        examId: blueprint.examId,
        targetClass: blueprint.targetClass,
        limitRecentMocks: blueprint.recentExclusionLimit,
        targetStudentUserId: input.targetStudentUserId?.trim() || null,
      }),
    ]);

    const eligiblePool = filterEligibleMockCandidates(candidates, blueprint);
    const seed = input.seed?.trim() || `preview-${blueprint.id}-v${blueprint.blueprintVersion}`;
    const selection = selectQuestionsForMockBlueprint({
      blueprint,
      candidates,
      recentQuestionIds: new Set(recentIds),
      seed,
    });

    return {
      principal: toPrincipalDto(principal),
      blueprint,
      seed,
      ok: selection.ok,
      requestedQuestionCount: blueprint.totalQuestions,
      selectedQuestionCount: selection.ok
        ? selection.selectedQuestionCount
        : selection.diagnostics.selectedQuestionCount,
      reusedRecentCount: selection.ok ? selection.reusedRecentCount : 0,
      excludedRecentCount: recentIds.length,
      eligiblePoolCount: eligiblePool.length,
      diagnostics: selection.ok ? null : selection.diagnostics,
      selectedSummary: selection.ok
        ? selection.selectedQuestions.map((q) => ({
            questionNumber: q.questionNumber,
            questionId: q.questionId,
            questionVersionId: q.questionVersionId,
            sectionName: q.sectionName,
            topicLabel: q.topicLabel,
            difficulty: q.difficulty,
            marks: q.marks,
            negativeMarks: q.negativeMarks,
            wasRecentlyUsed: q.wasRecentlyUsed,
          }))
        : [],
    };
  }

  async generateMockPaper(
    principal: AdminPrincipal,
    input: {
      readonly blueprintId: string;
      readonly title?: string | null;
      readonly year?: number | null;
      readonly targetStudentUserId?: string | null;
      readonly seed?: string | null;
    }
  ): Promise<{
    readonly paper: GeneratedMockPaperRecord;
    readonly run: GeneratedPaperRunRecord;
  }> {
    assertStaffCapability(principal, 'generate_mock_papers');
    const role = pickPrimaryStaffRole(principal, 'generate_mock_papers');
    const actorRole: 'admin' | 'content_manager' =
      role === 'admin' ? 'admin' : 'content_manager';

    const blueprintId = input.blueprintId?.trim() ?? '';
    if (!blueprintId) throw new InvalidAdminInputError('blueprintId is required.');

    const blueprint = await this.repo.findBlueprintById(blueprintId);
    if (!blueprint) {
      throw new AdminNotFoundError(`Mock blueprint "${blueprintId}" was not found.`);
    }
    if (blueprint.status !== 'active') {
      throw new InvalidAdminInputError('Archived blueprints cannot generate new mock tests.');
    }

    const [candidates, recentIds] = await Promise.all([
      this.repo.listEligibleMockCandidates({
        examId: blueprint.examId,
        targetClass: blueprint.targetClass,
        allowCrossPoolOverride: blueprint.allowCrossPoolOverride,
      }),
      this.repo.listRecentUsedQuestionIds({
        examId: blueprint.examId,
        targetClass: blueprint.targetClass,
        limitRecentMocks: blueprint.recentExclusionLimit,
        targetStudentUserId: input.targetStudentUserId?.trim() || null,
      }),
    ]);

    const seed = input.seed?.trim() || randomUUID();
    const selection = selectQuestionsForMockBlueprint({
      blueprint,
      candidates,
      recentQuestionIds: new Set(recentIds),
      seed,
    });

    if (!selection.ok) {
      const shortfallRun = await this.repo.recordShortfallRunWithAudit({
        actorUserId: principal.id,
        actorRole,
        blueprintId: blueprint.id,
        seed,
        selectedCount: selection.diagnostics.selectedQuestionCount,
        diagnostics: selection.diagnostics,
        excludedRecentQuestionIds: selection.excludedRecentQuestionIds,
      });
      throw new MockShortfallError(
        `Insufficient eligible published questions to satisfy blueprint "${blueprint.title}" (${selection.diagnostics.selectedQuestionCount}/${selection.diagnostics.requestedQuestionCount}).`,
        selection.diagnostics,
        shortfallRun
      );
    }

    const currentYear = new Date().getUTCFullYear();
    const year = input.year ?? currentYear;
    if (!Number.isInteger(year) || year < 1990 || year > 2100) {
      throw new InvalidAdminInputError('year must be an integer between 1990 and 2100.');
    }

    const mockTitle =
      input.title?.trim() || `${blueprint.title} (${year} Mock ${seed.slice(0, 6)})`;
    if (mockTitle.length < 3 || mockTitle.length > 180) {
      throw new InvalidAdminInputError('title must be between 3 and 180 characters.');
    }

    return this.repo.createGeneratedMockWithRunAndAudit({
      actorUserId: principal.id,
      actorRole,
      blueprintId: blueprint.id,
      title: mockTitle,
      year,
      seed,
      selectedQuestions: selection.selectedQuestions,
      excludedRecentQuestionIds: selection.excludedRecentQuestionIds,
      selectionMetadata: {
        reusedRecentCount: selection.reusedRecentCount,
        targetStudentUserId: input.targetStudentUserId?.trim() || null,
      },
    });
  }

  async getGeneratedMockDetail(
    principal: AdminPrincipal,
    paperId: string
  ): Promise<AdminGeneratedMockDetailDto> {
    assertStaffCapability(principal, 'view_admin_portal');
    const id = paperId?.trim() ?? '';
    if (!id) throw new InvalidAdminInputError('paperId is required.');
    const detail = await this.repo.findGeneratedMockPaperDetail(id);
    if (!detail) {
      throw new AdminNotFoundError(`Generated mock paper "${id}" was not found.`);
    }
    return {
      principal: toPrincipalDto(principal),
      ...detail,
    };
  }

  async transitionLifecycle(
    principal: AdminPrincipal,
    input: {
      readonly paperId: string;
      readonly action: MockPaperLifecycleAction;
      readonly reviewNotes?: string | null;
    }
  ): Promise<GeneratedMockPaperRecord> {
    const paperId = input.paperId?.trim() ?? '';
    if (!paperId) throw new InvalidAdminInputError('paperId is required.');

    const detail = await this.repo.findGeneratedMockPaperDetail(paperId);
    if (!detail) {
      throw new AdminNotFoundError(`Generated mock paper "${paperId}" was not found.`);
    }

    const transition = transitionGeneratedMockLifecycle({
      paper: detail.paper,
      action: input.action,
      actor: principal,
      reviewNotes: input.reviewNotes,
    });

    const capability =
      input.action === 'submit_for_review' || input.action === 'return_to_draft'
        ? 'generate_mock_papers'
        : input.action === 'publish'
          ? 'publish_mock_papers'
          : input.action === 'archive'
            ? 'archive_mock_papers'
            : 'review_mock_papers';
    const actorRole = pickPrimaryStaffRole(principal, capability);

    return this.repo.transitionGeneratedMockLifecycleWithAudit({
      actorUserId: principal.id,
      actorRole,
      paperId,
      expectedPreviousStatus: transition.expectedPreviousStatus,
      action: input.action,
      reviewNotes: transition.reviewNotes,
    });
  }
}
