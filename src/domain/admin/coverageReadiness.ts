import {
  InvalidAdminInputError,
  type OriginProvenanceType,
  type PaperLifecycleStatus,
  type PaperOrigin,
  type QuestionBankPagination,
} from '@/src/domain/admin';
import type { IngestionJobStatus, PdfKind } from '@/src/domain/admin/ingestion';

export type MetricMeasurementState = 'MEASURED' | 'UNMEASURED' | 'PENDING_REVIEW' | 'BLOCKED';

export interface CoverageMetric<T = number> {
  readonly state: MetricMeasurementState;
  readonly value: T | null;
  readonly reason?: string | null;
}

export type CoverageTargetType = 'test_paper' | 'source_document';
export type CoverageIngestionState = IngestionJobStatus | 'NOT_INGESTED';

export type GateEvaluationStatus = 'PASSED' | 'PENDING_REVIEW' | 'BLOCKED' | 'UNMEASURED';

export type HistoricalPlaybackStatus =
  | 'READY'
  | 'PENDING_FIRST_REVIEW'
  | 'PENDING_SECOND_REVIEW'
  | 'PENDING_REVIEW'
  | 'BLOCKED'
  | 'UNMEASURED';

export type MockGenerationEligibilityStatus =
  | 'ELIGIBLE_ALL'
  | 'ELIGIBLE_PARTIAL'
  | 'NOT_ELIGIBLE'
  | 'PENDING_REVIEW'
  | 'UNMEASURED';

export type CoverageMatrixSortBy =
  | 'year_desc'
  | 'year_asc'
  | 'title_asc'
  | 'readiness_asc';

export type CoverageReadinessFilterStatus =
  | 'READY'
  | 'PENDING_FIRST_REVIEW'
  | 'PENDING_SECOND_REVIEW'
  | 'PENDING_REVIEW'
  | 'BLOCKED'
  | 'UNMEASURED';

export interface CoverageMatrixInputRow {
  readonly rowKey: string;
  readonly targetType: CoverageTargetType;
  readonly paperId: string | null;
  readonly sourceDocumentId: string | null;
  readonly batchId: string | null;
  readonly examId: string;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly targetClass: 6 | 9;
  readonly year: number;
  readonly sessionLabel: string | null;
  readonly paperSetCode: string | null;
  readonly title: string;
  readonly paperOrigin: PaperOrigin | null;
  readonly originProvenanceType: OriginProvenanceType | null;
  readonly officialSource: string | null;
  readonly paperLifecycleStatus: PaperLifecycleStatus | null;
  readonly isPublished: boolean;
  readonly isStudentVisible: boolean;
  readonly paperPreparedBy: string | null;
  readonly paperReviewedBy: string | null;
  readonly paperApprovedBy: string | null;
  readonly paperPublishedBy: string | null;
  readonly linkedSourceDocumentsCount: number;
  readonly pdfKind: PdfKind | null;
  readonly sourceFilename: string | null;
  readonly sha256Checksum: string | null;
  readonly ingestionStatus: CoverageIngestionState;
  readonly copyrightVerified: boolean | null;
  readonly expectedQuestionCount: number | null;
  readonly expectedQuestionCountPdfCompared?: boolean;
  readonly expectedQuestionCountUnattested?: boolean;
  readonly extractedQuestionCount: number;
  readonly draftPendingCount: number;
  readonly draftInReviewCount: number;
  readonly draftApprovedCount: number;
  readonly draftRejectedCount: number;
  readonly draftPromotedCount: number;
  readonly draftBlockingErrorCount: number;
  readonly unresolvedExtractionIssueCount: number;
  readonly answerKeyVerifiedCount: number;
  readonly answerKeyAwaitingCount: number;
  readonly answerKeyDiscrepancyCount: number;
  readonly subjectVerifiedCount: number;
  readonly topicVerifiedCount: number;
  readonly unresolvedClassificationCount: number;
  readonly nearDuplicateCandidateCount: number;
  readonly linkedQuestionCount: number;
  readonly linkedQuestionsPublishedCount: number;
  readonly linkedQuestionsMissingCurrentKeyCount: number;
  readonly linkedQuestionsMissingFourEyesCount: number;
  readonly mockEligibleQuestionCount: number;
  readonly mockExcludedFlagCount: number;
  readonly updatedAt: string;
}

export interface ReadinessGateDetail {
  readonly status: GateEvaluationStatus;
  readonly reason: string | null;
  readonly message: string;
}

export interface ReadinessBlocker {
  readonly code: string;
  readonly severity: 'error' | 'warning';
  readonly gate: string;
  readonly message: string;
}

export interface EvaluatedCoverageMatrixItem {
  readonly rowKey: string;
  readonly targetType: CoverageTargetType;
  readonly paperId: string | null;
  readonly sourceDocumentId: string | null;
  readonly batchId: string | null;
  readonly examId: string;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly targetClass: 6 | 9;
  readonly year: number;
  readonly sessionLabel: string | null;
  readonly paperSetCode: string | null;
  readonly title: string;
  readonly paperOrigin: PaperOrigin | null;
  readonly originProvenanceType: OriginProvenanceType | null;
  readonly officialSource: string | null;
  readonly paperLifecycleStatus: PaperLifecycleStatus | null;
  readonly isPublished: boolean;
  readonly isStudentVisible: boolean;
  readonly linkedSourceDocumentsCount: number;
  readonly pdfKind: PdfKind | null;
  readonly sourceFilename: string | null;
  readonly sha256Checksum: string | null;
  readonly ingestionStatus: CoverageIngestionState;
  readonly copyrightVerified: boolean | null;
  readonly updatedAt: string;
  readonly metrics: {
    readonly expectedQuestions: CoverageMetric<number>;
    readonly extractedQuestions: number;
    readonly missingQuestions: CoverageMetric<number>;
    readonly linkedQuestions: number;
    readonly approvedOrPromotedQuestions: number;
    readonly awaitingReviewQuestions: number;
    readonly rejectedQuestions: number;
    readonly unresolvedExtractionIssues: number;
    readonly answerKeysVerified: number;
    readonly answerKeysAwaiting: number;
    readonly answerKeyDiscrepancies: number;
    readonly subjectVerifiedCount: number;
    readonly topicVerifiedCount: number;
    readonly unresolvedClassificationIssues: number;
    readonly nearDuplicateCandidates: number;
    readonly confirmedDuplicates: CoverageMetric<number>;
  };
  readonly gates: {
    readonly sourceDocumentValidation: ReadinessGateDetail;
    readonly extractionCompleteness: ReadinessGateDetail;
    readonly extractionValidationIssues: ReadinessGateDetail;
    readonly answerKeyVerification: ReadinessGateDetail;
    readonly classificationVerification: ReadinessGateDetail;
    readonly humanReview: ReadinessGateDetail;
    readonly independentSecondReview: ReadinessGateDetail;
    readonly copyrightClearance: ReadinessGateDetail;
    readonly publicationLifecycle: ReadinessGateDetail;
  };
  readonly historicalPlayback: {
    readonly status: HistoricalPlaybackStatus;
    readonly isReady: boolean;
    readonly blockerCodes: readonly string[];
    readonly blockers: readonly ReadinessBlocker[];
  };
  readonly mockGeneration: {
    readonly status: MockGenerationEligibilityStatus;
    readonly eligibleCount: number;
    readonly ineligibleCount: number;
    readonly reasons: readonly string[];
  };
}

export interface CoverageOverviewMetrics {
  readonly documents: {
    readonly totalSourceDocuments: number;
    readonly ingestedDocuments: number;
    readonly failedDocuments: number;
    readonly documentsAwaitingReview: number;
    readonly documentsWithValidationFailures: number;
    readonly pdfKindDistribution: Readonly<Record<PdfKind, number>>;
  };
  readonly questions: {
    readonly extractedQuestions: number;
    readonly expectedQuestions: CoverageMetric<number>;
    readonly missingQuestions: CoverageMetric<number>;
    readonly nearDuplicateCandidates: number;
    readonly confirmedDuplicates: CoverageMetric<number>;
    readonly unresolvedExtractionIssues: number;
    readonly questionsAwaitingReview: number;
    readonly approvedQuestions: number;
    readonly rejectedQuestions: number;
  };
  readonly verification: {
    readonly answerKeysVerified: number;
    readonly answerKeysAwaitingVerification: number;
    readonly answerKeyDiscrepancies: number;
    readonly subjectClassificationVerified: number;
    readonly topicClassificationVerified: number;
    readonly unresolvedClassificationIssues: number;
  };
  readonly readiness: {
    readonly totalTrackedPapers: number;
    readonly papersNotIngested: number;
    readonly unlinkedIngestedDocuments: number;
    readonly papersAwaitingFirstReview: number;
    readonly papersAwaitingSecondReview: number;
    readonly papersApproved: number;
    readonly papersRejected: number;
    readonly papersBlocked: number;
    readonly papersEligibleForHistoricalPlayback: number;
    readonly questionsEligibleForMockGeneration: number;
  };
}

export interface YearCoverageGapRow {
  readonly year: number;
  readonly paperCount: number;
  readonly ingestedCount: number;
  readonly readyHistoricalCount: number;
  readonly blockedCount: number;
  readonly pendingReviewCount: number;
  readonly mockEligibleQuestions: number;
  readonly status: 'READY' | 'PENDING_REVIEW' | 'BLOCKED' | 'NOT_INGESTED' | 'NO_PAPER';
}

export interface YearCoverageGapSummary {
  readonly inspectedRange: {
    readonly yearFrom: number | null;
    readonly yearTo: number | null;
  };
  readonly yearsWithNoPapers: readonly number[];
  readonly byYear: readonly YearCoverageGapRow[];
}

export interface CoverageMatrixFilter {
  readonly examId?: string;
  readonly targetClass?: 6 | 9;
  readonly year?: number;
  readonly yearFrom?: number;
  readonly yearTo?: number;
  readonly pdfKind?: PdfKind;
  readonly ingestionStatus?: CoverageIngestionState;
  readonly readinessStatus?: CoverageReadinessFilterStatus;
  readonly searchQuery?: string;
  readonly sortBy?: CoverageMatrixSortBy;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface NormalizedCoverageMatrixFilter {
  readonly examId?: string;
  readonly targetClass?: 6 | 9;
  readonly year?: number;
  readonly yearFrom?: number;
  readonly yearTo?: number;
  readonly pdfKind?: PdfKind;
  readonly ingestionStatus?: CoverageIngestionState;
  readonly readinessStatus?: CoverageReadinessFilterStatus;
  readonly searchQuery?: string;
  readonly sortBy: CoverageMatrixSortBy;
  readonly page: number;
  readonly pageSize: number;
}

const MAX_PAGE_SIZE = 100;

export function normalizeCoverageMatrixFilter(
  filter: CoverageMatrixFilter = {}
): NormalizedCoverageMatrixFilter {
  const page = filter.page ?? 1;
  const pageSize = filter.pageSize ?? 25;
  if (!Number.isInteger(page) || page < 1) {
    throw new InvalidAdminInputError('page must be a positive integer.');
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    throw new InvalidAdminInputError(`pageSize must be an integer between 1 and ${MAX_PAGE_SIZE}.`);
  }
  for (const [label, yr] of [
    ['year', filter.year],
    ['yearFrom', filter.yearFrom],
    ['yearTo', filter.yearTo],
  ] as const) {
    if (yr !== undefined && (!Number.isInteger(yr) || yr < 1990 || yr > 2100)) {
      throw new InvalidAdminInputError(`${label} must be an integer between 1990 and 2100.`);
    }
  }
  if (
    filter.yearFrom !== undefined &&
    filter.yearTo !== undefined &&
    filter.yearFrom > filter.yearTo
  ) {
    throw new InvalidAdminInputError('yearFrom cannot exceed yearTo.');
  }
  const sortBy = filter.sortBy ?? 'year_desc';
  if (!['year_desc', 'year_asc', 'title_asc', 'readiness_asc'].includes(sortBy)) {
    throw new InvalidAdminInputError(
      'sortBy must be one of: year_desc, year_asc, title_asc, readiness_asc.'
    );
  }

  return {
    examId: filter.examId?.trim() || undefined,
    targetClass: filter.targetClass,
    year: filter.year,
    yearFrom: filter.yearFrom,
    yearTo: filter.yearTo,
    pdfKind: filter.pdfKind,
    ingestionStatus: filter.ingestionStatus,
    readinessStatus: filter.readinessStatus,
    searchQuery: filter.searchQuery?.trim() || undefined,
    sortBy,
    page,
    pageSize,
  };
}

export function evaluateCoverageItemReadiness(
  row: CoverageMatrixInputRow
): EvaluatedCoverageMatrixItem {
  const blockers: ReadinessBlocker[] = [];
  const hasSourceDoc = row.linkedSourceDocumentsCount > 0 || row.sourceDocumentId !== null;
  const activeDraftCount = row.draftPendingCount + row.draftInReviewCount + row.draftApprovedCount;
  const awaitingReviewQuestions =
    row.draftPendingCount + row.draftInReviewCount + row.answerKeyAwaitingCount;

  const hasAttestedExpectedCount =
    row.expectedQuestionCount !== null &&
    row.expectedQuestionCountPdfCompared === true &&
    row.expectedQuestionCountUnattested !== true;
  const expectedUnmeasuredReason =
    row.expectedQuestionCountUnattested || row.expectedQuestionCount !== null
      ? 'EXPECTED_QUESTION_COUNT_UNATTESTED'
      : 'EXPECTED_QUESTION_COUNT_UNVERIFIED';

  const expectedQuestions: CoverageMetric<number> = hasAttestedExpectedCount
    ? { state: 'MEASURED', value: row.expectedQuestionCount! }
    : {
        state: 'UNMEASURED',
        value: null,
        reason: expectedUnmeasuredReason,
      };

  const missingQuestions: CoverageMetric<number> = hasAttestedExpectedCount
    ? {
        state: 'MEASURED',
        value: Math.max(0, row.expectedQuestionCount! - row.extractedQuestionCount),
      }
    : {
        state: 'UNMEASURED',
        value: null,
        reason: expectedUnmeasuredReason,
      };

  const confirmedDuplicates: CoverageMetric<number> = {
    state: 'UNMEASURED',
    value: null,
    reason: 'CANDIDATES_ONLY_UNRESOLVED',
  };

  // Gate 1: Source Document Validation
  let sourceDocumentValidation: ReadinessGateDetail;
  if (!hasSourceDoc) {
    sourceDocumentValidation = {
      status: 'UNMEASURED',
      reason: 'NO_SOURCE_DOCUMENT_LINKED',
      message: 'No PDF source document is linked to this paper yet.',
    };
  } else if (row.ingestionStatus === 'FAILED' || row.ingestionStatus === 'DEAD_LETTER') {
    sourceDocumentValidation = {
      status: 'BLOCKED',
      reason: 'INGESTION_JOB_FAILED',
      message: `Source document ingestion ended in ${row.ingestionStatus}.`,
    };
    blockers.push({
      code: 'INGESTION_JOB_FAILED',
      severity: 'error',
      gate: 'sourceDocumentValidation',
      message: sourceDocumentValidation.message,
    });
  } else if (row.ingestionStatus === 'QUEUED' || row.ingestionStatus === 'PROCESSING') {
    sourceDocumentValidation = {
      status: 'PENDING_REVIEW',
      reason: 'INGESTION_IN_PROGRESS',
      message: `Source document ingestion is currently ${row.ingestionStatus}.`,
    };
    blockers.push({
      code: 'INGESTION_IN_PROGRESS',
      severity: 'warning',
      gate: 'sourceDocumentValidation',
      message: sourceDocumentValidation.message,
    });
  } else if (row.ingestionStatus === 'CANCELLED') {
    sourceDocumentValidation = {
      status: 'BLOCKED',
      reason: 'INGESTION_CANCELLED',
      message: 'Source document ingestion job was cancelled.',
    };
    blockers.push({
      code: 'INGESTION_CANCELLED',
      severity: 'error',
      gate: 'sourceDocumentValidation',
      message: sourceDocumentValidation.message,
    });
  } else {
    sourceDocumentValidation = {
      status: 'PASSED',
      reason: null,
      message: 'Source PDF processed cleanly by ingestion worker.',
    };
  }

  // Gate 2: Extraction Completeness
  let extractionCompleteness: ReadinessGateDetail;
  if (hasAttestedExpectedCount) {
    const missing = Math.max(0, row.expectedQuestionCount! - row.extractedQuestionCount);
    if (missing > 0) {
      extractionCompleteness = {
        status: 'BLOCKED',
        reason: 'MISSING_EXTRACTED_QUESTIONS',
        message: `Expected ${row.expectedQuestionCount} questions from source verification; ${missing} still missing.`,
      };
      blockers.push({
        code: 'MISSING_EXTRACTED_QUESTIONS',
        severity: 'error',
        gate: 'extractionCompleteness',
        message: extractionCompleteness.message,
      });
    } else {
      extractionCompleteness = {
        status: 'PASSED',
        reason: null,
        message: `Extracted count (${row.extractedQuestionCount}) meets attested expectation (${row.expectedQuestionCount}).`,
      };
    }
  } else {
    extractionCompleteness = {
      status: 'UNMEASURED',
      reason: expectedUnmeasuredReason,
      message:
        expectedUnmeasuredReason === 'EXPECTED_QUESTION_COUNT_UNATTESTED'
          ? 'Expected question count lacks explicit source-PDF comparison attestation.'
          : 'Verified expected question count has not been recorded for completeness comparison.',
    };
  }

  // Gate 3: Unresolved Extraction Validation Issues
  let extractionValidationIssues: ReadinessGateDetail;
  if (row.draftBlockingErrorCount > 0 || row.unresolvedExtractionIssueCount > 0) {
    extractionValidationIssues = {
      status: 'BLOCKED',
      reason: 'UNRESOLVED_EXTRACTION_ERRORS',
      message: `${Math.max(row.draftBlockingErrorCount, row.unresolvedExtractionIssueCount)} extraction validation issue(s) remain unresolved.`,
    };
    blockers.push({
      code: 'UNRESOLVED_EXTRACTION_ERRORS',
      severity: 'error',
      gate: 'extractionValidationIssues',
      message: extractionValidationIssues.message,
    });
  } else if (!hasSourceDoc) {
    extractionValidationIssues = {
      status: 'UNMEASURED',
      reason: 'NO_SOURCE_DOCUMENT_LINKED',
      message: 'No linked extraction drafts exist.',
    };
  } else {
    extractionValidationIssues = {
      status: 'PASSED',
      reason: null,
      message: 'Zero unresolved extraction errors.',
    };
  }

  // Gate 4: Answer-Key Verification
  let answerKeyVerification: ReadinessGateDetail;
  if (row.linkedQuestionsMissingCurrentKeyCount > 0) {
    answerKeyVerification = {
      status: 'BLOCKED',
      reason: 'MISSING_CURRENT_ANSWER_KEYS',
      message: `${row.linkedQuestionsMissingCurrentKeyCount} linked question(s) lack a current bound answer key.`,
    };
    blockers.push({
      code: 'MISSING_CURRENT_ANSWER_KEYS',
      severity: 'error',
      gate: 'answerKeyVerification',
      message: answerKeyVerification.message,
    });
  }
  if (row.answerKeyDiscrepancyCount > 0) {
    blockers.push({
      code: 'ANSWER_KEY_DISCREPANCY',
      severity: 'error',
      gate: 'answerKeyVerification',
      message: `${row.answerKeyDiscrepancyCount} answer key discrepancy/discrepancies flagged between AI suggestion and human review.`,
    });
  }
  if (row.answerKeyAwaitingCount > 0) {
    blockers.push({
      code: 'UNVERIFIED_ANSWER_KEYS',
      severity: 'warning',
      gate: 'answerKeyVerification',
      message: `${row.answerKeyAwaitingCount} extracted draft answer key(s) await independent verification.`,
    });
  }
  if (
    row.linkedQuestionsMissingCurrentKeyCount > 0 ||
    row.answerKeyDiscrepancyCount > 0
  ) {
    answerKeyVerification = {
      status: 'BLOCKED',
      reason:
        row.linkedQuestionsMissingCurrentKeyCount > 0
          ? 'MISSING_CURRENT_ANSWER_KEYS'
          : 'ANSWER_KEY_DISCREPANCY',
      message: 'Answer-key verification or current key binding failed.',
    };
  } else if (row.answerKeyAwaitingCount > 0) {
    answerKeyVerification = {
      status: 'PENDING_REVIEW',
      reason: 'UNVERIFIED_ANSWER_KEYS',
      message: `${row.answerKeyAwaitingCount} answer key(s) awaiting human verification.`,
    };
  } else if (hasSourceDoc && row.extractedQuestionCount === 0) {
    answerKeyVerification = {
      status: 'UNMEASURED',
      reason: 'NO_EXTRACTED_DRAFTS',
      message: 'No extracted drafts to verify answer keys.',
    };
  } else {
    answerKeyVerification = {
      status: 'PASSED',
      reason: null,
      message: 'All active answer keys are verified and bound.',
    };
  }

  // Gate 5: Subject & Topic Classification Verification
  let classificationVerification: ReadinessGateDetail;
  if (row.unresolvedClassificationCount > 0) {
    classificationVerification = {
      status: 'PENDING_REVIEW',
      reason: 'UNVERIFIED_CLASSIFICATIONS',
      message: `${row.unresolvedClassificationCount} extracted question(s) lack verified subject, section, or topic classification.`,
    };
    blockers.push({
      code: 'UNVERIFIED_CLASSIFICATIONS',
      severity: 'warning',
      gate: 'classificationVerification',
      message: classificationVerification.message,
    });
  } else if (hasSourceDoc && row.extractedQuestionCount === 0) {
    classificationVerification = {
      status: 'UNMEASURED',
      reason: 'NO_EXTRACTED_DRAFTS',
      message: 'No extracted drafts available for taxonomy verification.',
    };
  } else {
    classificationVerification = {
      status: 'PASSED',
      reason: null,
      message: 'Subject and topic classifications verified.',
    };
  }

  // Gate 6: Required Human Review
  let humanReview: ReadinessGateDetail;
  if (row.targetType === 'source_document') {
    humanReview = {
      status: 'PENDING_REVIEW',
      reason: 'INGESTION_ONLY_NOT_REVIEWED',
      message: 'Ingested document has not yet been reviewed, promoted, and linked to a historical paper.',
    };
    blockers.push({
      code: 'INGESTION_ONLY_NOT_REVIEWED',
      severity: 'warning',
      gate: 'humanReview',
      message: humanReview.message,
    });
  } else if (row.paperLifecycleStatus === 'rejected') {
    humanReview = {
      status: 'BLOCKED',
      reason: 'PAPER_REJECTED',
      message: 'Historical paper was rejected during review and requires revision.',
    };
    blockers.push({
      code: 'PAPER_REJECTED',
      severity: 'error',
      gate: 'humanReview',
      message: humanReview.message,
    });
  } else if (activeDraftCount > 0) {
    humanReview = {
      status: 'PENDING_REVIEW',
      reason: 'DRAFTS_PENDING_PROMOTION',
      message: `${activeDraftCount} extracted draft(s) still await review or promotion.`,
    };
    blockers.push({
      code: 'DRAFTS_PENDING_PROMOTION',
      severity: 'warning',
      gate: 'humanReview',
      message: humanReview.message,
    });
  } else if (row.linkedQuestionCount === 0) {
    humanReview = {
      status: 'BLOCKED',
      reason: 'NO_LINKED_QUESTIONS',
      message: 'Historical paper has zero linked bank questions.',
    };
    blockers.push({
      code: 'NO_LINKED_QUESTIONS',
      severity: 'error',
      gate: 'humanReview',
      message: humanReview.message,
    });
  } else {
    humanReview = {
      status: 'PASSED',
      reason: null,
      message: 'Human review completed for linked content.',
    };
  }

  // Gate 7: Independent Second Review (Four-Eyes)
  let independentSecondReview: ReadinessGateDetail;
  const isSeedImport = row.originProvenanceType === 'SEED_IMPORT';
  const paperSelfApproved = Boolean(
    !isSeedImport &&
      row.paperPreparedBy &&
      row.paperApprovedBy &&
      row.paperPreparedBy === row.paperApprovedBy
  );
  if (paperSelfApproved || row.linkedQuestionsMissingFourEyesCount > 0) {
    independentSecondReview = {
      status: 'BLOCKED',
      reason: 'FOUR_EYES_VIOLATION',
      message: 'Preparer and approver must be distinct reviewers across paper and linked questions.',
    };
    blockers.push({
      code: 'FOUR_EYES_VIOLATION',
      severity: 'error',
      gate: 'independentSecondReview',
      message: independentSecondReview.message,
    });
  } else if (row.targetType === 'source_document' || row.paperLifecycleStatus === 'draft') {
    independentSecondReview = {
      status: 'PENDING_REVIEW',
      reason: 'AWAITING_FIRST_REVIEW',
      message: 'Paper has not been submitted for first review.',
    };
  } else if (row.paperLifecycleStatus === 'in_review') {
    independentSecondReview = {
      status: 'PENDING_REVIEW',
      reason: 'AWAITING_SECOND_REVIEW',
      message: 'Paper is submitted and awaiting independent second-reviewer approval.',
    };
  } else if (
    (row.paperLifecycleStatus === 'approved' || row.paperLifecycleStatus === 'published') &&
    (isSeedImport || row.paperApprovedBy !== null)
  ) {
    independentSecondReview = {
      status: 'PASSED',
      reason: null,
      message: isSeedImport
        ? 'Legacy system seed archive baseline.'
        : 'Independent second-reviewer approval recorded.',
    };
  } else {
    independentSecondReview = {
      status: 'PENDING_REVIEW',
      reason: 'AWAITING_INDEPENDENT_APPROVAL',
      message: 'Independent approval is incomplete.',
    };
  }

  // Gate 8: Copyright / Source Clearance (Never invent unknown clearance)
  let copyrightClearance: ReadinessGateDetail;
  if (hasSourceDoc) {
    if (row.copyrightVerified === true) {
      copyrightClearance = {
        status: 'PASSED',
        reason: null,
        message: 'Copyright/source verification recorded on active source document(s).',
      };
    } else if (row.copyrightVerified === false) {
      copyrightClearance = {
        status: 'BLOCKED',
        reason: 'COPYRIGHT_UNVERIFIED',
        message: 'Source document copyright clearance is marked unverified.',
      };
      blockers.push({
        code: 'COPYRIGHT_UNVERIFIED',
        severity: 'error',
        gate: 'copyrightClearance',
        message: copyrightClearance.message,
      });
    } else {
      copyrightClearance = {
        status: 'UNMEASURED',
        reason: 'COPYRIGHT_CLEARANCE_UNKNOWN',
        message: 'Copyright verification state is unknown.',
      };
    }
  } else if (isSeedImport) {
    copyrightClearance = {
      status: 'PASSED',
      reason: 'SEED_ARCHIVE_LEGACY',
      message: 'Legacy seed archive source attribution recorded.',
    };
  } else {
    copyrightClearance = {
      status: 'UNMEASURED',
      reason: 'COPYRIGHT_CLEARANCE_UNKNOWN',
      message: 'Copyright clearance is unknown because no verified source PDF is linked.',
    };
  }

  // Gate 9: Publication Lifecycle
  let publicationLifecycle: ReadinessGateDetail;
  if (row.targetType === 'source_document') {
    publicationLifecycle = {
      status: 'PENDING_REVIEW',
      reason: 'NO_HISTORICAL_PAPER_LINKED',
      message: 'Source document is not yet linked to a historical paper record.',
    };
  } else if (row.paperLifecycleStatus === 'archived') {
    publicationLifecycle = {
      status: 'BLOCKED',
      reason: 'PAPER_ARCHIVED',
      message: 'Paper is archived and withdrawn from student playback.',
    };
    blockers.push({
      code: 'PAPER_ARCHIVED',
      severity: 'error',
      gate: 'publicationLifecycle',
      message: publicationLifecycle.message,
    });
  } else if (
    row.paperLifecycleStatus === 'published' &&
    row.isPublished &&
    row.isStudentVisible &&
    row.linkedQuestionCount > 0
  ) {
    publicationLifecycle = {
      status: 'PASSED',
      reason: null,
      message: 'Historical paper is published and student-visible.',
    };
  } else if (row.paperLifecycleStatus === 'published' && !row.isStudentVisible) {
    publicationLifecycle = {
      status: 'BLOCKED',
      reason: 'HIDDEN_FROM_STUDENTS',
      message: 'Paper is published in database but is_student_visible = false.',
    };
    blockers.push({
      code: 'HIDDEN_FROM_STUDENTS',
      severity: 'error',
      gate: 'publicationLifecycle',
      message: publicationLifecycle.message,
    });
  } else {
    publicationLifecycle = {
      status: 'PENDING_REVIEW',
      reason: 'PAPER_NOT_PUBLISHED',
      message: `Paper lifecycle is currently "${row.paperLifecycleStatus ?? 'draft'}".`,
    };
  }

  // Determine Historical Playback Readiness Status
  const hasHardBlocker = blockers.some((b) => b.severity === 'error');
  let historicalStatus: HistoricalPlaybackStatus;
  if (hasHardBlocker) {
    historicalStatus = 'BLOCKED';
  } else if (
    row.targetType === 'test_paper' &&
    publicationLifecycle.status === 'PASSED' &&
    independentSecondReview.status === 'PASSED' &&
    humanReview.status === 'PASSED' &&
    (sourceDocumentValidation.status === 'PASSED' || sourceDocumentValidation.status === 'UNMEASURED') &&
    (copyrightClearance.status === 'PASSED' || copyrightClearance.status === 'UNMEASURED') &&
    (extractionCompleteness.status === 'PASSED' || extractionCompleteness.status === 'UNMEASURED') &&
    extractionValidationIssues.status !== 'BLOCKED' &&
    answerKeyVerification.status === 'PASSED' &&
    classificationVerification.status !== 'BLOCKED'
  ) {
    historicalStatus = 'READY';
  } else if (row.targetType === 'test_paper' && row.paperLifecycleStatus === 'draft') {
    historicalStatus = 'PENDING_FIRST_REVIEW';
  } else if (row.targetType === 'test_paper' && row.paperLifecycleStatus === 'in_review') {
    historicalStatus = 'PENDING_SECOND_REVIEW';
  } else if (
    row.targetType === 'source_document' ||
    blockers.length > 0 ||
    publicationLifecycle.status === 'PENDING_REVIEW'
  ) {
    historicalStatus = 'PENDING_REVIEW';
  } else {
    historicalStatus = 'UNMEASURED';
  }

  // Determine Mock Generation Eligibility SEPARATELY from historical playback
  const mockReasons: string[] = [];
  const eligibleCount = row.mockEligibleQuestionCount;
  const totalBankOrExtracted =
    row.linkedQuestionCount > 0 ? row.linkedQuestionCount : row.extractedQuestionCount;
  const ineligibleCount = Math.max(0, totalBankOrExtracted - eligibleCount);

  if (row.mockExcludedFlagCount > 0) {
    mockReasons.push('QUESTIONS_MARKED_MOCK_INELIGIBLE');
  }
  if (row.linkedQuestionCount > row.linkedQuestionsPublishedCount) {
    mockReasons.push('UNPUBLISHED_QUESTION_VERSIONS');
  }
  if (row.linkedQuestionsMissingCurrentKeyCount > 0) {
    mockReasons.push('MISSING_CURRENT_ANSWER_KEYS');
  }
  if (row.linkedQuestionsMissingFourEyesCount > 0) {
    mockReasons.push('FOUR_EYES_INCOMPLETE');
  }
  if (row.copyrightVerified === false) {
    mockReasons.push('COPYRIGHT_UNVERIFIED');
  }

  let mockStatus: MockGenerationEligibilityStatus;
  if (row.copyrightVerified === false && eligibleCount === 0) {
    mockStatus = 'NOT_ELIGIBLE';
  } else if (row.linkedQuestionCount === 0 && row.extractedQuestionCount === 0) {
    mockStatus = 'UNMEASURED';
    mockReasons.push('NO_QUESTIONS_AVAILABLE');
  } else if (row.linkedQuestionCount === 0 && row.extractedQuestionCount > 0) {
    mockStatus = 'NOT_ELIGIBLE';
    mockReasons.push('NOT_PROMOTED_TO_QUESTION_BANK');
  } else if (eligibleCount === row.linkedQuestionCount && row.linkedQuestionCount > 0) {
    mockStatus = 'ELIGIBLE_ALL';
  } else if (eligibleCount > 0) {
    mockStatus = 'ELIGIBLE_PARTIAL';
  } else if (row.linkedQuestionCount > 0 && row.linkedQuestionsPublishedCount === 0) {
    mockStatus = 'PENDING_REVIEW';
  } else {
    mockStatus = 'NOT_ELIGIBLE';
  }

  return {
    rowKey: row.rowKey,
    targetType: row.targetType,
    paperId: row.paperId,
    sourceDocumentId: row.sourceDocumentId,
    batchId: row.batchId,
    examId: row.examId,
    examSlug: row.examSlug,
    examName: row.examName,
    targetClass: row.targetClass,
    year: row.year,
    sessionLabel: row.sessionLabel,
    paperSetCode: row.paperSetCode,
    title: row.title,
    paperOrigin: row.paperOrigin,
    originProvenanceType: row.originProvenanceType,
    officialSource: row.officialSource,
    paperLifecycleStatus: row.paperLifecycleStatus,
    isPublished: row.isPublished,
    isStudentVisible: row.isStudentVisible,
    linkedSourceDocumentsCount: row.linkedSourceDocumentsCount,
    pdfKind: row.pdfKind,
    sourceFilename: row.sourceFilename,
    sha256Checksum: row.sha256Checksum,
    ingestionStatus: row.ingestionStatus,
    copyrightVerified: row.copyrightVerified,
    updatedAt: row.updatedAt,
    metrics: {
      expectedQuestions,
      extractedQuestions: row.extractedQuestionCount,
      missingQuestions,
      linkedQuestions: row.linkedQuestionCount,
      approvedOrPromotedQuestions: row.draftApprovedCount + row.draftPromotedCount,
      awaitingReviewQuestions,
      rejectedQuestions: row.draftRejectedCount,
      unresolvedExtractionIssues: row.unresolvedExtractionIssueCount,
      answerKeysVerified: row.answerKeyVerifiedCount,
      answerKeysAwaiting: row.answerKeyAwaitingCount,
      answerKeyDiscrepancies: row.answerKeyDiscrepancyCount,
      subjectVerifiedCount: row.subjectVerifiedCount,
      topicVerifiedCount: row.topicVerifiedCount,
      unresolvedClassificationIssues: row.unresolvedClassificationCount,
      nearDuplicateCandidates: row.nearDuplicateCandidateCount,
      confirmedDuplicates,
    },
    gates: {
      sourceDocumentValidation,
      extractionCompleteness,
      extractionValidationIssues,
      answerKeyVerification,
      classificationVerification,
      humanReview,
      independentSecondReview,
      copyrightClearance,
      publicationLifecycle,
    },
    historicalPlayback: {
      status: historicalStatus,
      isReady: historicalStatus === 'READY',
      blockerCodes: Array.from(new Set(blockers.map((b) => b.code))),
      blockers,
    },
    mockGeneration: {
      status: mockStatus,
      eligibleCount,
      ineligibleCount,
      reasons: Array.from(new Set(mockReasons)),
    },
  };
}

export function buildCoverageOverviewMetrics(input: {
  readonly items: readonly EvaluatedCoverageMatrixItem[];
  readonly totalSourceDocuments: number;
  readonly failedDocuments: number;
  readonly digitalDocuments: number;
  readonly scannedDocuments: number;
  readonly mixedDocuments: number;
  readonly unknownDocuments: number;
  readonly documentsWithValidationFailures: number;
}): CoverageOverviewMetrics {
  const { items } = input;
  let extractedQuestions = 0;
  let unresolvedExtractionIssues = 0;
  let questionsAwaitingReview = 0;
  let approvedQuestions = 0;
  let rejectedQuestions = 0;
  let answerKeysVerified = 0;
  let answerKeysAwaitingVerification = 0;
  let answerKeyDiscrepancies = 0;
  let subjectClassificationVerified = 0;
  let topicClassificationVerified = 0;
  let unresolvedClassificationIssues = 0;
  let nearDuplicateCandidates = 0;
  let questionsEligibleForMockGeneration = 0;

  let trackedPapers = 0;
  let papersNotIngested = 0;
  let unlinkedIngestedDocuments = 0;
  let papersAwaitingFirstReview = 0;
  let papersAwaitingSecondReview = 0;
  let papersApproved = 0;
  let papersRejected = 0;
  let papersBlocked = 0;
  let papersEligibleForHistoricalPlayback = 0;
  let documentsAwaitingReview = 0;

  const docItems = items.filter((i) => i.linkedSourceDocumentsCount > 0 || i.targetType === 'source_document');
  const allExpectedMeasured =
    docItems.length > 0 && docItems.every((i) => i.metrics.expectedQuestions.state === 'MEASURED');
  let expectedSum = 0;
  let missingSum = 0;

  for (const item of items) {
    extractedQuestions += item.metrics.extractedQuestions;
    unresolvedExtractionIssues += item.metrics.unresolvedExtractionIssues;
    questionsAwaitingReview += item.metrics.awaitingReviewQuestions;
    approvedQuestions += item.metrics.approvedOrPromotedQuestions;
    rejectedQuestions += item.metrics.rejectedQuestions;
    answerKeysVerified += item.metrics.answerKeysVerified;
    answerKeysAwaitingVerification += item.metrics.answerKeysAwaiting;
    answerKeyDiscrepancies += item.metrics.answerKeyDiscrepancies;
    subjectClassificationVerified += item.metrics.subjectVerifiedCount;
    topicClassificationVerified += item.metrics.topicVerifiedCount;
    unresolvedClassificationIssues += item.metrics.unresolvedClassificationIssues;
    nearDuplicateCandidates += item.metrics.nearDuplicateCandidates;
    questionsEligibleForMockGeneration += item.mockGeneration.eligibleCount;

    if (item.metrics.expectedQuestions.state === 'MEASURED') {
      expectedSum += item.metrics.expectedQuestions.value ?? 0;
    }
    if (item.metrics.missingQuestions.state === 'MEASURED') {
      missingSum += item.metrics.missingQuestions.value ?? 0;
    }

    if (item.targetType === 'source_document') {
      unlinkedIngestedDocuments += 1;
      documentsAwaitingReview += 1;
    } else {
      trackedPapers += 1;
      if (item.linkedSourceDocumentsCount === 0 && item.ingestionStatus === 'NOT_INGESTED') {
        papersNotIngested += 1;
      } else if (item.metrics.awaitingReviewQuestions > 0) {
        documentsAwaitingReview += 1;
      }

      if (item.historicalPlayback.status === 'READY') {
        papersEligibleForHistoricalPlayback += 1;
      } else if (item.historicalPlayback.status === 'BLOCKED') {
        papersBlocked += 1;
      } else if (item.historicalPlayback.status === 'PENDING_FIRST_REVIEW') {
        papersAwaitingFirstReview += 1;
      } else if (item.historicalPlayback.status === 'PENDING_SECOND_REVIEW') {
        papersAwaitingSecondReview += 1;
      }

      if (item.paperLifecycleStatus === 'approved' || item.paperLifecycleStatus === 'published') {
        papersApproved += 1;
      } else if (item.paperLifecycleStatus === 'rejected') {
        papersRejected += 1;
      }
    }
  }

  const expectedQuestionsMetric: CoverageMetric<number> = allExpectedMeasured
    ? { state: 'MEASURED', value: expectedSum }
    : {
        state: 'UNMEASURED',
        value: null,
        reason:
          docItems.length === 0
            ? 'NO_SOURCE_DOCUMENTS'
            : 'PARTIAL_EXPECTED_COUNTS_UNVERIFIED',
      };

  const missingQuestionsMetric: CoverageMetric<number> = allExpectedMeasured
    ? { state: 'MEASURED', value: missingSum }
    : {
        state: 'UNMEASURED',
        value: null,
        reason:
          docItems.length === 0
            ? 'NO_SOURCE_DOCUMENTS'
            : 'PARTIAL_EXPECTED_COUNTS_UNVERIFIED',
      };

  return {
    documents: {
      totalSourceDocuments: input.totalSourceDocuments,
      ingestedDocuments: Math.max(0, input.totalSourceDocuments - input.failedDocuments),
      failedDocuments: input.failedDocuments,
      documentsAwaitingReview,
      documentsWithValidationFailures: input.documentsWithValidationFailures,
      pdfKindDistribution: {
        DIGITAL: input.digitalDocuments,
        SCANNED: input.scannedDocuments,
        MIXED: input.mixedDocuments,
        UNKNOWN: input.unknownDocuments,
      },
    },
    questions: {
      extractedQuestions,
      expectedQuestions: expectedQuestionsMetric,
      missingQuestions: missingQuestionsMetric,
      nearDuplicateCandidates,
      confirmedDuplicates: {
        state: 'UNMEASURED',
        value: null,
        reason: 'CANDIDATES_ONLY_UNRESOLVED',
      },
      unresolvedExtractionIssues,
      questionsAwaitingReview,
      approvedQuestions,
      rejectedQuestions,
    },
    verification: {
      answerKeysVerified,
      answerKeysAwaitingVerification,
      answerKeyDiscrepancies,
      subjectClassificationVerified,
      topicClassificationVerified,
      unresolvedClassificationIssues,
    },
    readiness: {
      totalTrackedPapers: trackedPapers,
      papersNotIngested,
      unlinkedIngestedDocuments,
      papersAwaitingFirstReview,
      papersAwaitingSecondReview,
      papersApproved,
      papersRejected,
      papersBlocked,
      papersEligibleForHistoricalPlayback,
      questionsEligibleForMockGeneration,
    },
  };
}

export function buildYearCoverageGaps(input: {
  readonly items: readonly EvaluatedCoverageMatrixItem[];
  readonly yearFrom?: number;
  readonly yearTo?: number;
}): YearCoverageGapSummary {
  const observedYears = input.items.map((i) => i.year);
  const yearFrom =
    input.yearFrom ?? (observedYears.length > 0 ? Math.min(...observedYears) : null);
  const yearTo =
    input.yearTo ?? (observedYears.length > 0 ? Math.max(...observedYears) : null);

  if (yearFrom === null || yearTo === null || yearFrom > yearTo) {
    return {
      inspectedRange: { yearFrom: null, yearTo: null },
      yearsWithNoPapers: [],
      byYear: [],
    };
  }

  const byYearMap = new Map<number, EvaluatedCoverageMatrixItem[]>();
  for (const item of input.items) {
    const arr = byYearMap.get(item.year) ?? [];
    arr.push(item);
    byYearMap.set(item.year, arr);
  }

  const yearsWithNoPapers: number[] = [];
  const byYear: YearCoverageGapRow[] = [];

  for (let yr = yearTo; yr >= yearFrom; yr -= 1) {
    const rows = byYearMap.get(yr) ?? [];
    if (rows.length === 0) {
      yearsWithNoPapers.push(yr);
      byYear.push({
        year: yr,
        paperCount: 0,
        ingestedCount: 0,
        readyHistoricalCount: 0,
        blockedCount: 0,
        pendingReviewCount: 0,
        mockEligibleQuestions: 0,
        status: 'NO_PAPER',
      });
      continue;
    }

    const ingestedCount = rows.filter(
      (r) => r.linkedSourceDocumentsCount > 0 && r.ingestionStatus === 'EXTRACTED'
    ).length;
    const readyHistoricalCount = rows.filter((r) => r.historicalPlayback.isReady).length;
    const blockedCount = rows.filter((r) => r.historicalPlayback.status === 'BLOCKED').length;
    const pendingReviewCount = rows.filter(
      (r) =>
        r.historicalPlayback.status === 'PENDING_REVIEW' ||
        r.historicalPlayback.status === 'PENDING_FIRST_REVIEW' ||
        r.historicalPlayback.status === 'PENDING_SECOND_REVIEW'
    ).length;
    const mockEligibleQuestions = rows.reduce((sum, r) => sum + r.mockGeneration.eligibleCount, 0);

    let status: YearCoverageGapRow['status'];
    if (readyHistoricalCount > 0) status = 'READY';
    else if (blockedCount > 0) status = 'BLOCKED';
    else if (ingestedCount === 0 && rows.every((r) => r.ingestionStatus === 'NOT_INGESTED')) {
      status = 'NOT_INGESTED';
    } else {
      status = 'PENDING_REVIEW';
    }

    byYear.push({
      year: yr,
      paperCount: rows.length,
      ingestedCount,
      readyHistoricalCount,
      blockedCount,
      pendingReviewCount,
      mockEligibleQuestions,
      status,
    });
  }

  return {
    inspectedRange: { yearFrom, yearTo },
    yearsWithNoPapers,
    byYear,
  };
}

function readinessSortRank(status: HistoricalPlaybackStatus): number {
  switch (status) {
    case 'BLOCKED':
      return 0;
    case 'PENDING_SECOND_REVIEW':
      return 1;
    case 'PENDING_FIRST_REVIEW':
      return 2;
    case 'PENDING_REVIEW':
      return 3;
    case 'UNMEASURED':
      return 4;
    case 'READY':
      return 5;
  }
}

export function filterAndPaginateCoverageMatrix(
  items: readonly EvaluatedCoverageMatrixItem[],
  filter: CoverageMatrixFilter = {}
): {
  readonly filteredAll: readonly EvaluatedCoverageMatrixItem[];
  readonly items: readonly EvaluatedCoverageMatrixItem[];
  readonly pagination: QuestionBankPagination;
} {
  const normalized = normalizeCoverageMatrixFilter(filter);
  const q = normalized.searchQuery?.toLowerCase() ?? '';

  const filtered = items
    .filter((item) => {
      if (normalized.examId && item.examId !== normalized.examId) return false;
      if (normalized.targetClass !== undefined && item.targetClass !== normalized.targetClass) return false;
      if (normalized.year !== undefined && item.year !== normalized.year) return false;
      if (normalized.yearFrom !== undefined && item.year < normalized.yearFrom) return false;
      if (normalized.yearTo !== undefined && item.year > normalized.yearTo) return false;
      if (normalized.pdfKind && item.pdfKind !== normalized.pdfKind) return false;
      if (normalized.ingestionStatus && item.ingestionStatus !== normalized.ingestionStatus) return false;
      if (normalized.readinessStatus) {
        if (normalized.readinessStatus === 'PENDING_REVIEW') {
          if (
            item.historicalPlayback.status !== 'PENDING_REVIEW' &&
            item.historicalPlayback.status !== 'PENDING_FIRST_REVIEW' &&
            item.historicalPlayback.status !== 'PENDING_SECOND_REVIEW'
          ) {
            return false;
          }
        } else if (item.historicalPlayback.status !== normalized.readinessStatus) {
          return false;
        }
      }
      if (q) {
        const hay = `${item.title} ${item.examName ?? ''} ${item.sourceFilename ?? ''} ${item.officialSource ?? ''} ${item.year}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      switch (normalized.sortBy) {
        case 'year_asc':
          return a.year !== b.year ? a.year - b.year : a.title.localeCompare(b.title);
        case 'title_asc':
          return a.title.localeCompare(b.title) || b.year - a.year;
        case 'readiness_asc':
          return (
            readinessSortRank(a.historicalPlayback.status) -
              readinessSortRank(b.historicalPlayback.status) ||
            b.year - a.year ||
            a.title.localeCompare(b.title)
          );
        case 'year_desc':
        default:
          return b.year !== a.year ? b.year - a.year : a.title.localeCompare(b.title);
      }
    });

  const offset = (normalized.page - 1) * normalized.pageSize;
  const totalPages = Math.max(1, Math.ceil(filtered.length / normalized.pageSize));
  return {
    filteredAll: filtered,
    items: filtered.slice(offset, offset + normalized.pageSize),
    pagination: {
      page: normalized.page,
      pageSize: normalized.pageSize,
      totalItems: filtered.length,
      totalPages,
      hasNextPage: normalized.page < totalPages,
      hasPreviousPage: normalized.page > 1,
    },
  };
}
