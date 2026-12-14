import { describe, expect, it } from 'vitest';
import {
  buildCoverageOverviewMetrics,
  buildYearCoverageGaps,
  evaluateCoverageItemReadiness,
  filterAndPaginateCoverageMatrix,
  type CoverageMatrixInputRow,
} from '@/src/domain/admin/coverageReadiness';
import { formatContentCoverageCsv } from '@/src/domain/admin/ingestionReporting';

function makeBaseRow(overrides: Partial<CoverageMatrixInputRow> = {}): CoverageMatrixInputRow {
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
    paperSetCode: 'Set A',
    title: 'AISSEE 2024 Class 6 Official Paper',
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
    sourceFilename: 'aissee-2024-c6.pdf',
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
    mockEligibleQuestionCount: 125,
    mockExcludedFlagCount: 0,
    updatedAt: '2026-12-10T10:00:00.000Z',
    ...overrides,
  };
}

describe('Phase 4.2 Content Coverage & Readiness Domain Rules (Red -> Green TDD)', () => {
  it('marks fully verified, four-eyes approved, copyright-cleared, published paper as READY for both historical playback and mock generation', () => {
    const row = makeBaseRow();
    const evaluated = evaluateCoverageItemReadiness(row);

    expect(evaluated.historicalPlayback.status).toBe('READY');
    expect(evaluated.historicalPlayback.blockers).toEqual([]);
    expect(evaluated.mockGeneration.status).toBe('ELIGIBLE_ALL');
    expect(evaluated.mockGeneration.eligibleCount).toBe(125);
    expect(evaluated.mockGeneration.ineligibleCount).toBe(0);
    expect(evaluated.metrics.expectedQuestions).toEqual({ state: 'MEASURED', value: 125 });
    expect(evaluated.metrics.missingQuestions).toEqual({ state: 'MEASURED', value: 0 });
    expect(evaluated.metrics.confirmedDuplicates).toEqual({
      state: 'UNMEASURED',
      value: null,
      reason: 'CANDIDATES_ONLY_UNRESOLVED',
    });
  });

  it('never treats ingestion completion alone as publishable or mock-eligible', () => {
    const ingestedOnly = makeBaseRow({
      rowKey: 'doc:doc-ingested',
      targetType: 'source_document',
      paperId: null,
      paperOrigin: null,
      originProvenanceType: null,
      paperLifecycleStatus: null,
      isPublished: false,
      isStudentVisible: false,
      paperPreparedBy: null,
      paperReviewedBy: null,
      paperApprovedBy: null,
      paperPublishedBy: null,
      expectedQuestionCount: null,
      extractedQuestionCount: 50,
      draftPendingCount: 50,
      draftPromotedCount: 0,
      answerKeyVerifiedCount: 0,
      answerKeyAwaitingCount: 50,
      subjectVerifiedCount: 0,
      topicVerifiedCount: 0,
      unresolvedClassificationCount: 50,
      linkedQuestionCount: 0,
      linkedQuestionsPublishedCount: 0,
      mockEligibleQuestionCount: 0,
    });

    const evaluated = evaluateCoverageItemReadiness(ingestedOnly);
    expect(evaluated.historicalPlayback.status).not.toBe('READY');
    expect(evaluated.historicalPlayback.status).toBe('PENDING_REVIEW');
    expect(evaluated.historicalPlayback.blockerCodes).toContain('INGESTION_ONLY_NOT_REVIEWED');
    expect(evaluated.historicalPlayback.blockerCodes).toContain('UNVERIFIED_ANSWER_KEYS');
    expect(evaluated.historicalPlayback.blockerCodes).toContain('UNVERIFIED_CLASSIFICATIONS');
    expect(evaluated.mockGeneration.status).toBe('NOT_ELIGIBLE');
    expect(evaluated.metrics.expectedQuestions).toEqual({
      state: 'UNMEASURED',
      value: null,
      reason: 'EXPECTED_QUESTION_COUNT_UNVERIFIED',
    });
    expect(evaluated.metrics.missingQuestions).toEqual({
      state: 'UNMEASURED',
      value: null,
      reason: 'EXPECTED_QUESTION_COUNT_UNVERIFIED',
    });
  });

  it('flags missing questions, blocking validation errors, unverified copyright, and answer-key discrepancies as BLOCKED', () => {
    const broken = makeBaseRow({
      paperLifecycleStatus: 'approved',
      isPublished: false,
      copyrightVerified: false,
      expectedQuestionCount: 125,
      extractedQuestionCount: 118,
      draftBlockingErrorCount: 3,
      unresolvedExtractionIssueCount: 3,
      answerKeyAwaitingCount: 5,
      answerKeyDiscrepancyCount: 2,
      unresolvedClassificationCount: 4,
      linkedQuestionsMissingCurrentKeyCount: 2,
    });

    const evaluated = evaluateCoverageItemReadiness(broken);
    expect(evaluated.historicalPlayback.status).toBe('BLOCKED');
    expect(evaluated.historicalPlayback.blockerCodes).toEqual(
      expect.arrayContaining([
        'COPYRIGHT_UNVERIFIED',
        'MISSING_EXTRACTED_QUESTIONS',
        'UNRESOLVED_EXTRACTION_ERRORS',
        'UNVERIFIED_ANSWER_KEYS',
        'ANSWER_KEY_DISCREPANCY',
        'UNVERIFIED_CLASSIFICATIONS',
        'MISSING_CURRENT_ANSWER_KEYS',
      ])
    );
    expect(evaluated.metrics.missingQuestions).toEqual({ state: 'MEASURED', value: 7 });
  });

  it('distinguishes awaiting first review vs independent second review and blocks self-approval four-eyes violations', () => {
    const awaitingFirst = makeBaseRow({
      paperLifecycleStatus: 'draft',
      isPublished: false,
      paperApprovedBy: null,
      paperReviewedBy: null,
      paperPublishedBy: null,
    });
    expect(evaluateCoverageItemReadiness(awaitingFirst).historicalPlayback.status).toBe(
      'PENDING_FIRST_REVIEW'
    );

    const awaitingSecond = makeBaseRow({
      paperLifecycleStatus: 'in_review',
      isPublished: false,
      paperApprovedBy: null,
      paperPublishedBy: null,
    });
    expect(evaluateCoverageItemReadiness(awaitingSecond).historicalPlayback.status).toBe(
      'PENDING_SECOND_REVIEW'
    );

    const selfApproved = makeBaseRow({
      paperLifecycleStatus: 'published',
      paperPreparedBy: 'staff-1',
      paperApprovedBy: 'staff-1',
      linkedQuestionsMissingFourEyesCount: 1,
    });
    const evaluatedSelf = evaluateCoverageItemReadiness(selfApproved);
    expect(evaluatedSelf.historicalPlayback.status).toBe('BLOCKED');
    expect(evaluatedSelf.historicalPlayback.blockerCodes).toContain('FOUR_EYES_VIOLATION');
  });

  it('evaluates historical playback eligibility and mock-generation eligibility independently', () => {
    // Case A: Paper IS published and ready for historical playback, while 20 questions are excluded from mock pool
    const historicalReadyPartialMock = makeBaseRow({
      linkedQuestionCount: 125,
      linkedQuestionsPublishedCount: 125,
      mockEligibleQuestionCount: 105,
      mockExcludedFlagCount: 20,
    });
    const evalA = evaluateCoverageItemReadiness(historicalReadyPartialMock);
    expect(evalA.historicalPlayback.status).toBe('READY');
    expect(evalA.mockGeneration.status).toBe('ELIGIBLE_PARTIAL');
    expect(evalA.mockGeneration.eligibleCount).toBe(105);
    expect(evalA.mockGeneration.ineligibleCount).toBe(20);
    expect(evalA.mockGeneration.reasons).toContain('QUESTIONS_MARKED_MOCK_INELIGIBLE');

    // Case B: Paper is NOT yet published as historical paper, while 50 promoted questions already are mock-eligible
    const unpublishedPaperMockEligible = makeBaseRow({
      paperLifecycleStatus: 'in_review',
      isPublished: false,
      paperApprovedBy: null,
      paperPublishedBy: null,
      linkedQuestionCount: 50,
      linkedQuestionsPublishedCount: 50,
      mockEligibleQuestionCount: 50,
    });
    const evalB = evaluateCoverageItemReadiness(unpublishedPaperMockEligible);
    expect(evalB.historicalPlayback.status).toBe('PENDING_SECOND_REVIEW');
    expect(evalB.mockGeneration.status).toBe('ELIGIBLE_ALL');
    expect(evalB.mockGeneration.eligibleCount).toBe(50);

    // Case C: Historical paper with zero mock-eligible questions
    const historicalOnlyNoMock = makeBaseRow({
      linkedQuestionCount: 100,
      linkedQuestionsPublishedCount: 100,
      mockEligibleQuestionCount: 0,
      mockExcludedFlagCount: 100,
    });
    const evalC = evaluateCoverageItemReadiness(historicalOnlyNoMock);
    expect(evalC.historicalPlayback.status).toBe('READY');
    expect(evalC.mockGeneration.status).toBe('NOT_ELIGIBLE');
  });

  it('preserves unknown copyright clearance on manual papers without linked source documents instead of inventing clearance', () => {
    const manualPaperNoSourceDoc = makeBaseRow({
      sourceDocumentId: null,
      batchId: null,
      linkedSourceDocumentsCount: 0,
      pdfKind: null,
      sourceFilename: null,
      sha256Checksum: null,
      ingestionStatus: 'NOT_INGESTED',
      copyrightVerified: null,
      expectedQuestionCount: null,
      extractedQuestionCount: 0,
      draftPromotedCount: 0,
      answerKeyVerifiedCount: 0,
      subjectVerifiedCount: 0,
      topicVerifiedCount: 0,
    });

    const evaluated = evaluateCoverageItemReadiness(manualPaperNoSourceDoc);
    expect(evaluated.gates.copyrightClearance.status).toBe('UNMEASURED');
    expect(evaluated.gates.sourceDocumentValidation.status).toBe('UNMEASURED');
    expect(evaluated.gates.copyrightClearance.reason).toBe('COPYRIGHT_CLEARANCE_UNKNOWN');
  });

  it('aggregates overview metrics and year gaps accurately without manufacturing zero values for unverified data', () => {
    const rows = [
      evaluateCoverageItemReadiness(makeBaseRow({ rowKey: 'p1', year: 2024, nearDuplicateCandidateCount: 4 })),
      evaluateCoverageItemReadiness(
        makeBaseRow({
          rowKey: 'p2',
          paperId: 'p-2',
          year: 2022,
          expectedQuestionCount: null,
          extractedQuestionCount: 40,
          draftPromotedCount: 0,
          draftPendingCount: 40,
          answerKeyVerifiedCount: 0,
          answerKeyAwaitingCount: 40,
          subjectVerifiedCount: 0,
          topicVerifiedCount: 0,
          unresolvedClassificationCount: 40,
          paperLifecycleStatus: 'draft',
          isPublished: false,
          paperApprovedBy: null,
          paperPublishedBy: null,
          linkedQuestionCount: 0,
          linkedQuestionsPublishedCount: 0,
          mockEligibleQuestionCount: 0,
          pdfKind: 'SCANNED',
        })
      ),
    ];

    const overview = buildCoverageOverviewMetrics({
      items: rows,
      totalSourceDocuments: 2,
      failedDocuments: 0,
      digitalDocuments: 1,
      scannedDocuments: 1,
      mixedDocuments: 0,
      unknownDocuments: 0,
      documentsWithValidationFailures: 0,
    });

    expect(overview.questions.expectedQuestions).toEqual({
      state: 'UNMEASURED',
      value: null,
      reason: 'PARTIAL_EXPECTED_COUNTS_UNVERIFIED',
    });
    expect(overview.questions.missingQuestions).toEqual({
      state: 'UNMEASURED',
      value: null,
      reason: 'PARTIAL_EXPECTED_COUNTS_UNVERIFIED',
    });
    expect(overview.questions.nearDuplicateCandidates).toBe(4);
    expect(overview.questions.confirmedDuplicates).toEqual({
      state: 'UNMEASURED',
      value: null,
      reason: 'CANDIDATES_ONLY_UNRESOLVED',
    });
    expect(overview.readiness.papersAwaitingFirstReview).toBe(1);
    expect(overview.readiness.papersEligibleForHistoricalPlayback).toBe(1);
    expect(overview.readiness.questionsEligibleForMockGeneration).toBe(125);

    const gaps = buildYearCoverageGaps({
      items: rows,
      yearFrom: 2022,
      yearTo: 2024,
    });
    expect(gaps.yearsWithNoPapers).toEqual([2023]);
    expect(gaps.byYear.map((g) => ({ year: g.year, status: g.status }))).toEqual([
      { year: 2024, status: 'READY' },
      { year: 2023, status: 'NO_PAPER' },
      { year: 2022, status: 'PENDING_REVIEW' },
    ]);
  });

  it('filters, sorts, paginates coverage matrix items and exports formula-safe CSV', () => {
    const items = [
      evaluateCoverageItemReadiness(makeBaseRow({ rowKey: 'p1', year: 2024, title: 'Z Paper 2024' })),
      evaluateCoverageItemReadiness(
        makeBaseRow({
          rowKey: 'p2',
          paperId: 'p-2',
          year: 2023,
          targetClass: 9,
          title: '=cmd|badTitle',
          copyrightVerified: false,
          paperLifecycleStatus: 'in_review',
          isPublished: false,
          paperApprovedBy: null,
        })
      ),
    ];

    const filtered = filterAndPaginateCoverageMatrix(items, {
      targetClass: 9,
      readinessStatus: 'BLOCKED',
      sortBy: 'year_asc',
      page: 1,
      pageSize: 10,
    });
    expect(filtered.items).toHaveLength(1);
    expect(filtered.items[0]?.rowKey).toBe('p2');
    expect(filtered.pagination.totalItems).toBe(1);

    const csv = formatContentCoverageCsv({
      generatedAtIso: '2026-12-14T00:00:00.000Z',
      items: filtered.items,
    });
    expect(csv).toContain('historical_playback_status');
    expect(csv).toContain("'=cmd|badTitle");
  });

  it('prevents zero-extracted-question papers and hidden or unpublished papers from reaching READY', () => {
    const zeroExtractedPaper = makeBaseRow({
      extractedQuestionCount: 0,
      linkedQuestionCount: 0,
      linkedQuestionsPublishedCount: 0,
      draftPromotedCount: 0,
      answerKeyVerifiedCount: 0,
      subjectVerifiedCount: 0,
      topicVerifiedCount: 0,
      mockEligibleQuestionCount: 0,
      expectedQuestionCount: null,
    });
    const evalZero = evaluateCoverageItemReadiness(zeroExtractedPaper);
    expect(evalZero.historicalPlayback.status).toBe('BLOCKED');
    expect(evalZero.historicalPlayback.blockerCodes).toContain('NO_LINKED_QUESTIONS');
    expect(evalZero.metrics.expectedQuestions.state).toBe('UNMEASURED');

    const hiddenPublishedPaper = makeBaseRow({
      paperLifecycleStatus: 'published',
      isPublished: true,
      isStudentVisible: false,
    });
    const evalHidden = evaluateCoverageItemReadiness(hiddenPublishedPaper);
    expect(evalHidden.historicalPlayback.status).toBe('BLOCKED');
    expect(evalHidden.historicalPlayback.blockerCodes).toContain('HIDDEN_FROM_STUDENTS');

    const approvedNotPublishedPaper = makeBaseRow({
      paperLifecycleStatus: 'approved',
      isPublished: false,
      isStudentVisible: false,
    });
    const evalApprovedUnpublished = evaluateCoverageItemReadiness(approvedNotPublishedPaper);
    expect(evalApprovedUnpublished.historicalPlayback.status).toBe('PENDING_REVIEW');
  });

  it('treats numeric expectedQuestionCount without PDF comparison attestation as UNMEASURED, never verified', () => {
    const unattested = makeBaseRow({
      expectedQuestionCount: 125,
      expectedQuestionCountPdfCompared: false,
      extractedQuestionCount: 125,
    });
    const evaluated = evaluateCoverageItemReadiness(unattested);
    expect(evaluated.gates.extractionCompleteness.status).toBe('UNMEASURED');
    expect(evaluated.gates.extractionCompleteness.reason).toBe('EXPECTED_QUESTION_COUNT_UNATTESTED');
    expect(evaluated.metrics.expectedQuestions).toEqual({
      state: 'UNMEASURED',
      value: null,
      reason: 'EXPECTED_QUESTION_COUNT_UNATTESTED',
    });
    expect(evaluated.metrics.missingQuestions).toEqual({
      state: 'UNMEASURED',
      value: null,
      reason: 'EXPECTED_QUESTION_COUNT_UNATTESTED',
    });
  });
});
