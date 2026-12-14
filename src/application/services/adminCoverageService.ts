import type {
  AdminContentCoverageMatrixDto,
  AdminCoverageAuditSummaryItem,
  AdminCoverageQuestionReadinessDetail,
  AdminCoverageSourceDocumentDetail,
  AdminPaperReadinessDetailDto,
  AdminPrincipalDto,
} from '@/src/application/dto/admin';
import {
  AdminNotFoundError,
  assertStaffCapability,
  InvalidAdminInputError,
  pickPrimaryStaffRole,
  type AdminPrincipal,
} from '@/src/domain/admin';
import {
  buildCoverageOverviewMetrics,
  buildYearCoverageGaps,
  evaluateCoverageItemReadiness,
  filterAndPaginateCoverageMatrix,
  normalizeCoverageMatrixFilter,
  type CoverageMatrixFilter,
  type CoverageMatrixInputRow,
  type CoverageTargetType,
  type NormalizedCoverageMatrixFilter,
} from '@/src/domain/admin/coverageReadiness';
import { formatContentCoverageCsv } from '@/src/domain/admin/ingestionReporting';

export interface CoverageDocumentRawSummary {
  readonly totalSourceDocuments: number;
  readonly failedDocuments: number;
  readonly digitalDocuments: number;
  readonly scannedDocuments: number;
  readonly mixedDocuments: number;
  readonly unknownDocuments: number;
  readonly documentsWithValidationFailures: number;
}

export interface AdminCoverageRepository {
  fetchCoverageRaw(filter: NormalizedCoverageMatrixFilter): Promise<{
    readonly documentSummary: CoverageDocumentRawSummary;
    readonly items: readonly CoverageMatrixInputRow[];
  }>;
  fetchPaperReadinessDetailRaw(
    targetType: CoverageTargetType,
    targetId: string
  ): Promise<{
    readonly row: CoverageMatrixInputRow;
    readonly sourceDocuments: readonly AdminCoverageSourceDocumentDetail[];
    readonly questions: readonly AdminCoverageQuestionReadinessDetail[];
    readonly reviewHistory: readonly AdminCoverageAuditSummaryItem[];
  } | null>;
  setSourceDocumentExpectedQuestionsTx(input: {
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
  }>;
  verifyExtractedClassificationTx(input: {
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
  }>;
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

export class AdminCoverageService {
  constructor(
    private readonly repo: AdminCoverageRepository,
    private readonly nowProvider: () => string = () => new Date().toISOString()
  ) {}

  async getCoverageMatrix(
    principal: AdminPrincipal,
    filter: CoverageMatrixFilter = {}
  ): Promise<AdminContentCoverageMatrixDto> {
    assertStaffCapability(principal, 'view_admin_portal');
    const normalized = normalizeCoverageMatrixFilter(filter);
    const raw = await this.repo.fetchCoverageRaw(normalized);
    const evaluated = raw.items.map(evaluateCoverageItemReadiness);

    const overview = buildCoverageOverviewMetrics({
      items: evaluated,
      ...raw.documentSummary,
    });
    const yearGaps = buildYearCoverageGaps({
      items: evaluated,
      yearFrom: normalized.yearFrom ?? normalized.year,
      yearTo: normalized.yearTo ?? normalized.year,
    });
    const { items, pagination } = filterAndPaginateCoverageMatrix(evaluated, normalized);

    return {
      principal: toPrincipalDto(principal),
      filters: {
        examId: normalized.examId ?? null,
        targetClass: normalized.targetClass ?? null,
        year: normalized.year ?? null,
        yearFrom: normalized.yearFrom ?? null,
        yearTo: normalized.yearTo ?? null,
        pdfKind: normalized.pdfKind ?? null,
        ingestionStatus: normalized.ingestionStatus ?? null,
        readinessStatus: normalized.readinessStatus ?? null,
        searchQuery: normalized.searchQuery ?? null,
        sortBy: normalized.sortBy,
      },
      overview,
      yearGaps,
      items,
      pagination,
      generatedAt: this.nowProvider(),
    };
  }

  async exportCoverageCsv(
    principal: AdminPrincipal,
    filter: CoverageMatrixFilter = {}
  ): Promise<{ readonly filename: string; readonly csv: string }> {
    assertStaffCapability(principal, 'view_admin_portal');
    const normalized = normalizeCoverageMatrixFilter({
      ...filter,
      page: 1,
      pageSize: 100,
    });
    const raw = await this.repo.fetchCoverageRaw(normalized);
    const evaluated = raw.items.map(evaluateCoverageItemReadiness);
    const { filteredAll } = filterAndPaginateCoverageMatrix(evaluated, normalized);
    const generatedAtIso = this.nowProvider();
    const csv = formatContentCoverageCsv({
      generatedAtIso,
      items: filteredAll,
    });
    const datePart = generatedAtIso.slice(0, 10);
    return {
      filename: `content-coverage-readiness-${datePart}.csv`,
      csv,
    };
  }

  async getPaperReadinessDetail(
    principal: AdminPrincipal,
    targetType: CoverageTargetType,
    targetId: string
  ): Promise<AdminPaperReadinessDetailDto> {
    assertStaffCapability(principal, 'view_admin_portal');
    if (targetType !== 'test_paper' && targetType !== 'source_document') {
      throw new InvalidAdminInputError('targetType must be test_paper or source_document.');
    }
    const cleanId = targetId?.trim() ?? '';
    if (!cleanId) {
      throw new InvalidAdminInputError('targetId is required.');
    }

    const detail = await this.repo.fetchPaperReadinessDetailRaw(targetType, cleanId);
    if (!detail) {
      throw new AdminNotFoundError('Requested paper or source document was not found.');
    }

    return {
      principal: toPrincipalDto(principal),
      targetType,
      readiness: evaluateCoverageItemReadiness(detail.row),
      sourceDocuments: detail.sourceDocuments,
      questions: detail.questions,
      reviewHistory: detail.reviewHistory,
      generatedAt: this.nowProvider(),
    };
  }

  async setDocumentExpectedQuestionCount(
    principal: AdminPrincipal,
    documentId: string,
    expectedQuestionCount: number | null,
    sourcePdfCompared = false
  ): Promise<{
    readonly sourceDocumentId: string;
    readonly expectedQuestionCount: number | null;
    readonly sourcePdfCompared: boolean;
    readonly attestedBy: string | null;
    readonly attestedAt: string | null;
    readonly verifiedAt: string | null;
  }> {
    assertStaffCapability(principal, 'manage_ingestion');
    const cleanDocId = documentId?.trim() ?? '';
    if (!cleanDocId) {
      throw new InvalidAdminInputError('documentId is required.');
    }
    if (
      expectedQuestionCount !== null &&
      (!Number.isInteger(expectedQuestionCount) ||
        expectedQuestionCount < 1 ||
        expectedQuestionCount > 500)
    ) {
      throw new InvalidAdminInputError(
        'expectedQuestionCount must be an integer between 1 and 500 (or null).'
      );
    }
    if (expectedQuestionCount !== null && sourcePdfCompared !== true) {
      throw new InvalidAdminInputError(
        'Explicit confirmation that the expected question count was compared against the source PDF is required.'
      );
    }

    const actorRole = pickPrimaryStaffRole(principal, 'manage_ingestion') as
      | 'admin'
      | 'content_manager';
    return this.repo.setSourceDocumentExpectedQuestionsTx({
      actorUserId: principal.id,
      actorRole,
      sourceDocumentId: cleanDocId,
      expectedQuestionCount,
      sourcePdfCompared: expectedQuestionCount !== null && sourcePdfCompared === true,
    });
  }

  async verifyDraftClassification(
    principal: AdminPrincipal,
    input: {
      readonly draftId: string;
      readonly subjectId: string;
      readonly sectionId: string;
      readonly topicLabel: string;
      readonly notes?: string | null;
    }
  ): Promise<{
    readonly draftId: string;
    readonly classificationVerifiedAt: string;
  }> {
    assertStaffCapability(principal, 'review_extracted_questions');
    const draftId = input.draftId?.trim() ?? '';
    const subjectId = input.subjectId?.trim() ?? '';
    const sectionId = input.sectionId?.trim() ?? '';
    const topicLabel = input.topicLabel?.trim() ?? '';
    const notes = input.notes?.trim() ? input.notes.trim().slice(0, 500) : null;

    if (!draftId || !subjectId || !sectionId || !topicLabel) {
      throw new InvalidAdminInputError(
        'draftId, subjectId, sectionId, and topicLabel are required to verify classification.'
      );
    }
    if (topicLabel.length > 160) {
      throw new InvalidAdminInputError('topicLabel must not exceed 160 characters.');
    }

    const actorRole = pickPrimaryStaffRole(principal, 'review_extracted_questions') as
      | 'admin'
      | 'reviewer';
    return this.repo.verifyExtractedClassificationTx({
      actorUserId: principal.id,
      actorRole,
      draftId,
      subjectId,
      sectionId,
      topicLabel,
      notes,
    });
  }
}
