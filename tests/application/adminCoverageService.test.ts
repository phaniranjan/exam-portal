import { describe, expect, it, vi } from 'vitest';
import {
  AdminCoverageService,
  type AdminCoverageRepository,
} from '@/src/application/services/adminCoverageService';
import {
  AdminForbiddenError,
  AdminNotFoundError,
  InvalidAdminInputError,
  type AdminPrincipal,
} from '@/src/domain/admin';
import type { CoverageMatrixInputRow } from '@/src/domain/admin/coverageReadiness';

const ADMIN_PRINCIPAL: AdminPrincipal = {
  id: 'admin-1',
  accountType: 'staff',
  accountStatus: 'active',
  displayName: 'Lead Admin',
  email: 'admin@example.org',
  roles: ['admin'],
};

const REVIEWER_PRINCIPAL: AdminPrincipal = {
  id: 'rev-1',
  accountType: 'staff',
  accountStatus: 'active',
  displayName: 'Reviewer',
  email: 'rev@example.org',
  roles: ['reviewer'],
};

const STUDENT_PRINCIPAL: AdminPrincipal = {
  id: 'stu-1',
  accountType: 'student',
  accountStatus: 'active',
  displayName: 'Student',
  email: null,
  roles: [],
};

function makeRawRow(overrides: Partial<CoverageMatrixInputRow> = {}): CoverageMatrixInputRow {
  return {
    rowKey: 'paper:p-1',
    targetType: 'test_paper',
    paperId: 'p-1',
    sourceDocumentId: 'doc-1',
    batchId: 'batch-1',
    examId: 'exam-aissee',
    examSlug: 'aissee',
    examName: 'AISSEE',
    targetClass: 6,
    year: 2024,
    sessionLabel: 'Main',
    paperSetCode: 'A',
    title: 'AISSEE 2024 Class 6',
    paperOrigin: 'HISTORICAL_OFFICIAL',
    originProvenanceType: 'OFFICIAL_ARCHIVE',
    officialSource: 'NTA Official Archive',
    paperLifecycleStatus: 'published',
    isPublished: true,
    isStudentVisible: true,
    paperPreparedBy: 'cm-1',
    paperReviewedBy: 'rev-1',
    paperApprovedBy: 'rev-1',
    paperPublishedBy: 'rev-1',
    linkedSourceDocumentsCount: 1,
    pdfKind: 'DIGITAL',
    sourceFilename: 'aissee-2024.pdf',
    sha256Checksum: 'a'.repeat(64),
    ingestionStatus: 'EXTRACTED',
    copyrightVerified: true,
    expectedQuestionCount: 125,
    expectedQuestionCountPdfCompared: true,
    extractedQuestionCount: 125,
    draftPendingCount: 0,
    draftInReviewCount: 0,
    draftApprovedCount: 0,
    draftRejectedCount: 0,
    draftPromotedCount: 125,
    draftBlockingErrorCount: 0,
    unresolvedExtractionIssueCount: 0,
    answerKeyVerifiedCount: 125,
    answerKeyAwaitingCount: 0,
    answerKeyDiscrepancyCount: 0,
    subjectVerifiedCount: 125,
    topicVerifiedCount: 125,
    unresolvedClassificationCount: 0,
    nearDuplicateCandidateCount: 0,
    linkedQuestionCount: 125,
    linkedQuestionsPublishedCount: 125,
    linkedQuestionsMissingCurrentKeyCount: 0,
    linkedQuestionsMissingFourEyesCount: 0,
    mockEligibleQuestionCount: 100,
    mockExcludedFlagCount: 25,
    updatedAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}

describe('AdminCoverageService (TDD)', () => {
  function createMockRepo(rows: readonly CoverageMatrixInputRow[] = [makeRawRow()]): AdminCoverageRepository {
    return {
      fetchCoverageRaw: vi.fn(async () => ({
        documentSummary: {
          totalSourceDocuments: rows.filter((r) => r.linkedSourceDocumentsCount > 0).length,
          failedDocuments: 0,
          digitalDocuments: rows.filter((r) => r.pdfKind === 'DIGITAL').length,
          scannedDocuments: rows.filter((r) => r.pdfKind === 'SCANNED').length,
          mixedDocuments: rows.filter((r) => r.pdfKind === 'MIXED').length,
          unknownDocuments: rows.filter((r) => r.pdfKind === 'UNKNOWN').length,
          documentsWithValidationFailures: 0,
        },
        items: rows,
      })),
      fetchPaperReadinessDetailRaw: vi.fn(async (_type, id) => {
        const match = rows.find((r) => r.paperId === id || r.sourceDocumentId === id);
        if (!match) return null;
        return {
          row: match,
          sourceDocuments: [],
          questions: [],
          reviewHistory: [],
        };
      }),
      setSourceDocumentExpectedQuestionsTx: vi.fn(async (input) => ({
        sourceDocumentId: input.sourceDocumentId,
        expectedQuestionCount: input.expectedQuestionCount,
        sourcePdfCompared: input.sourcePdfCompared,
        attestedBy: input.expectedQuestionCount !== null && input.sourcePdfCompared ? input.actorUserId : null,
        attestedAt: input.expectedQuestionCount !== null && input.sourcePdfCompared ? '2026-12-14T10:00:00.000Z' : null,
        verifiedAt: input.expectedQuestionCount !== null ? '2026-12-14T10:00:00.000Z' : null,
      })),
      verifyExtractedClassificationTx: vi.fn(async (input) => ({
        draftId: input.draftId,
        classificationVerifiedAt: '2026-12-14T10:00:00.000Z',
      })),
    };
  }

  it('rejects non-staff access and returns evaluated overview, year gaps, and paginated matrix without mutating state', async () => {
    const repo = createMockRepo([
      makeRawRow({ rowKey: 'paper:p1', year: 2024 }),
      makeRawRow({
        rowKey: 'doc:d2',
        targetType: 'source_document',
        paperId: null,
        sourceDocumentId: 'd2',
        year: 2022,
        paperLifecycleStatus: null,
        isPublished: false,
        isStudentVisible: false,
        expectedQuestionCount: null,
        extractedQuestionCount: 40,
        draftPendingCount: 40,
        draftPromotedCount: 0,
        answerKeyVerifiedCount: 0,
        answerKeyAwaitingCount: 40,
        subjectVerifiedCount: 0,
        topicVerifiedCount: 0,
        unresolvedClassificationCount: 40,
        linkedQuestionCount: 0,
        linkedQuestionsPublishedCount: 0,
        mockEligibleQuestionCount: 0,
        mockExcludedFlagCount: 0,
      }),
    ]);

    const service = new AdminCoverageService(repo, () => '2026-12-14T10:00:00.000Z');
    await expect(service.getCoverageMatrix(STUDENT_PRINCIPAL)).rejects.toBeInstanceOf(
      AdminForbiddenError
    );

    const matrix = await service.getCoverageMatrix(REVIEWER_PRINCIPAL, {
      yearFrom: 2022,
      yearTo: 2024,
      readinessStatus: 'READY',
    });

    // Overview preserves total archive view while items filter cleanly to READY
    expect(matrix.overview.readiness.papersEligibleForHistoricalPlayback).toBe(1);
    expect(matrix.overview.readiness.unlinkedIngestedDocuments).toBe(1);
    expect(matrix.yearGaps.yearsWithNoPapers).toEqual([2023]);
    expect(matrix.items).toHaveLength(1);
    expect(matrix.items[0]?.historicalPlayback.status).toBe('READY');
    expect(matrix.items[0]?.mockGeneration.status).toBe('ELIGIBLE_PARTIAL');
  });

  it('throws AdminNotFoundError when readiness detail target is missing and validates expected-question / classification RBAC', async () => {
    const repo = createMockRepo([]);
    const service = new AdminCoverageService(repo, () => '2026-12-14T10:00:00.000Z');

    await expect(
      service.getPaperReadinessDetail(ADMIN_PRINCIPAL, 'test_paper', 'missing-id')
    ).rejects.toBeInstanceOf(AdminNotFoundError);

    // Reviewers cannot overwrite source document ingestion expected counts (manage_ingestion required)
    await expect(
      service.setDocumentExpectedQuestionCount(REVIEWER_PRINCIPAL, 'doc-1', 125)
    ).rejects.toBeInstanceOf(AdminForbiddenError);

    await expect(
      service.setDocumentExpectedQuestionCount(ADMIN_PRINCIPAL, 'doc-1', 0, true)
    ).rejects.toBeInstanceOf(InvalidAdminInputError);

    // Numeric expected count MUST reject missing source-PDF comparison attestation
    await expect(
      service.setDocumentExpectedQuestionCount(ADMIN_PRINCIPAL, 'doc-1', 125, false)
    ).rejects.toBeInstanceOf(InvalidAdminInputError);

    const updated = await service.setDocumentExpectedQuestionCount(ADMIN_PRINCIPAL, 'doc-1', 125, true);
    expect(updated.expectedQuestionCount).toBe(125);
    expect(updated.sourcePdfCompared).toBe(true);
    expect(updated.attestedBy).toBe(ADMIN_PRINCIPAL.id);

    // Clearing verification to null resets attestation without requiring sourcePdfCompared=true
    const cleared = await service.setDocumentExpectedQuestionCount(ADMIN_PRINCIPAL, 'doc-1', null, false);
    expect(cleared.expectedQuestionCount).toBeNull();
    expect(cleared.sourcePdfCompared).toBe(false);
    expect(cleared.attestedBy).toBeNull();

    const verified = await service.verifyDraftClassification(REVIEWER_PRINCIPAL, {
      draftId: 'draft-1',
      subjectId: 'subj-1',
      sectionId: 'sec-1',
      topicLabel: 'Fractions',
    });
    expect(verified.classificationVerifiedAt).toBeTruthy();
  });
});
