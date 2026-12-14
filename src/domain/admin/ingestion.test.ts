import { describe, expect, it } from 'vitest';
import {
  AdminForbiddenError,
  assertStaffCapability,
  FourEyesViolationError,
  InvalidAdminInputError,
  InvalidLifecycleTransitionError,
  type AdminPrincipal,
} from '@/src/domain/admin';
import {
  classifySourceDocumentDuplicate,
  isLowConfidenceDraft,
  summarizeExtractionQuality,
  validateAndNormalizeIngestionUploadInput,
  validateExtractedDraftReviewTransition,
  validateLatexDelimiters,
  validatePdfBinaryHeader,
  type ExtractedQuestionDraftRecord,
  type SourceDocumentRecord,
} from '@/src/domain/admin/ingestion';

function makeStaff(roles: AdminPrincipal['roles'], id = 'staff-1'): AdminPrincipal {
  return {
    id,
    accountType: 'staff',
    accountStatus: 'active',
    displayName: 'Staff User',
    email: 'staff@example.org',
    roles,
  };
}

function makeSourceDoc(overrides: Partial<SourceDocumentRecord> = {}): SourceDocumentRecord {
  return {
    id: 'doc-1',
    batchId: 'batch-1',
    examId: 'exam-aissee',
    examSlug: 'aissee',
    examName: 'AISSEE',
    targetClass: 6,
    year: 2023,
    languageCode: 'en',
    historicalPaperId: null,
    originalFilename: 'aissee_2023.pdf',
    storageBucket: 'exam-source-pdfs',
    storageObjectPath: 'aissee/6/2023/doc-1.pdf',
    mimeType: 'application/pdf',
    fileSizeBytes: 204800,
    sha256Checksum: 'a'.repeat(64),
    reprocessRevision: 1,
    pageCount: 12,
    pdfKind: 'SCANNED',
    officialSource: 'NTA Official Portal',
    officialSourceUrl: 'https://exams.nta.ac.in/AISSEE/',
    copyrightVerified: true,
    rightsNotes: 'Verified public archive',
    duplicateResolution: 'UNIQUE',
    uploadedBy: 'staff-cm-1',
    createdAt: '2026-12-13T05:00:00.000Z',
    updatedAt: '2026-12-13T05:00:00.000Z',
    ...overrides,
  };
}

function makeDraft(
  overrides: Partial<ExtractedQuestionDraftRecord> = {}
): ExtractedQuestionDraftRecord {
  return {
    id: 'draft-1',
    batchId: 'batch-1',
    sourceDocumentId: 'doc-1',
    ingestionJobId: 'job-1',
    extractionOrigin: 'AUTO_EXTRACTED',
    sourcePage: 1,
    questionNumber: 1,
    pageImagePath: 'artifacts/doc-1/page-1.png',
    bbox: { ymin: 100, xmin: 50, ymax: 300, xmax: 450 },
    croppedDiagramPath: null,
    rawExtractionJson: { questionNumber: 1 },
    questionText: 'What is $1/2 + 1/4$?',
    options: { A: '3/4', B: '1/2', C: '1', D: '5/4' },
    suggestedCorrectOption: 'A',
    suggestedMarks: 3,
    suggestedNegativeMarks: 0,
    suggestedExplanation: 'Common denominator is 4.',
    passageText: null,
    languageCode: 'en',
    suggestedSubjectId: 'subj-math',
    suggestedSectionId: 'sec-math',
    suggestedTopicLabel: 'Fractions',
    suggestedDifficulty: 'easy',
    confidenceScore: 0.92,
    textFingerprint: 'fp-1',
    nearDuplicateCandidateIds: [],
    extractionFlags: [],
    validationErrors: [],
    reviewStatus: 'PENDING',
    preparedBy: 'staff-cm-1',
    reviewedBy: null,
    approvedBy: null,
    reviewNotes: null,
    reviewedAt: null,
    approvedAt: null,
    promotedQuestionId: null,
    promotedQuestionVersionId: null,
    createdAt: '2026-12-13T05:10:00.000Z',
    updatedAt: '2026-12-13T05:10:00.000Z',
    ...overrides,
  };
}

describe('Phase 3.0 PDF Ingestion Domain (TDD)', () => {
  it('enforces RBAC for ingestion management and extracted draft review', () => {
    const admin = makeStaff(['admin'], 'adm-1');
    const cm = makeStaff(['content_manager'], 'cm-1');
    const reviewer = makeStaff(['reviewer'], 'rev-1');

    expect(() => assertStaffCapability(admin, 'manage_ingestion')).not.toThrow();
    expect(() => assertStaffCapability(cm, 'manage_ingestion')).not.toThrow();
    expect(() => assertStaffCapability(reviewer, 'manage_ingestion')).toThrow(AdminForbiddenError);

    expect(() => assertStaffCapability(reviewer, 'review_extracted_questions')).not.toThrow();
    expect(() => assertStaffCapability(cm, 'review_extracted_questions')).toThrow(
      AdminForbiddenError
    );
  });

  it('validates PDF magic bytes, metadata bounds, and byte-level vs semantic checksum duplicates', () => {
    const validBytes = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');
    expect(() => validatePdfBinaryHeader(validBytes, 'paper.pdf', 'application/pdf')).not.toThrow();

    const badMagic = new TextEncoder().encode('<html>not a pdf</html>');
    expect(() => validatePdfBinaryHeader(badMagic, 'paper.pdf', 'application/pdf')).toThrow(
      InvalidAdminInputError
    );
    expect(() => validatePdfBinaryHeader(validBytes, 'paper.txt', 'application/pdf')).toThrow(
      InvalidAdminInputError
    );

    const normalized = validateAndNormalizeIngestionUploadInput({
      examId: 'exam-aissee',
      targetClass: 6,
      year: 2023,
      languageCode: 'en',
      originalFilename: 'aissee_2023.pdf',
      mimeType: 'application/pdf',
      fileSizeBytes: validBytes.byteLength,
      sha256Checksum: 'A'.repeat(64),
      officialSource: '  NTA Official Portal  ',
      copyrightVerified: false,
    });
    expect(normalized.sha256Checksum).toBe('a'.repeat(64));

    const existing = [makeSourceDoc({ examId: 'exam-aissee', targetClass: 6, year: 2023 })];
    expect(
      classifySourceDocumentDuplicate({
        existingWithSameChecksum: existing,
        examId: 'exam-aissee',
        targetClass: 6,
        year: 2023,
      })
    ).toEqual({
      kind: 'EXACT_PAPER_DUPLICATE',
      nextReprocessRevision: 2,
      matchingDocumentIds: ['doc-1'],
    });

    expect(
      classifySourceDocumentDuplicate({
        existingWithSameChecksum: existing,
        examId: 'exam-aissee',
        targetClass: 6,
        year: 2022,
      })
    ).toEqual({
      kind: 'METADATA_CONFLICT_DUPLICATE',
      nextReprocessRevision: 1,
      matchingDocumentIds: ['doc-1'],
    });
  });

  it('validates KaTeX delimiters, confidence threshold flags, and quality dashboard summaries', () => {
    expect(validateLatexDelimiters('Evaluate $\\frac{1}{2} + \\{1\\}$ now.')).toEqual([]);
    expect(validateLatexDelimiters('Unclosed $\\frac{1}{2')).toContain('UNBALANCED_MATH_DELIMITERS');
    expect(validateLatexDelimiters('Unclosed brace $\\frac{1}{2$')).toContain(
      'UNBALANCED_LATEX_BRACES'
    );

    const low = makeDraft({
      id: 'd-low',
      confidenceScore: 0.72,
      extractionFlags: ['MISSING_OPTIONS', 'INVALID_LATEX'],
    });
    const high = makeDraft({ id: 'd-high', confidenceScore: 0.96, extractionFlags: [] });

    expect(isLowConfidenceDraft(low)).toBe(true);
    expect(isLowConfidenceDraft(high)).toBe(false);

    const summary = summarizeExtractionQuality([low, high]);
    expect(summary.totalDrafts).toBe(2);
    expect(summary.lowConfidenceCount).toBe(1);
    expect(summary.flagCounts.MISSING_OPTIONS).toBe(1);
    expect(summary.flagCounts.INVALID_LATEX).toBe(1);
  });

  it('enforces four-eyes review on AI-extracted drafts regardless of high confidence', () => {
    const cm = makeStaff(['content_manager'], 'staff-cm-1');
    const reviewer = makeStaff(['reviewer'], 'staff-rev-1');
    const draft = makeDraft({ confidenceScore: 0.99, preparedBy: cm.id });

    expect(() =>
      validateExtractedDraftReviewTransition({
        draft,
        action: 'approve',
        actor: makeStaff(['admin', 'content_manager'], cm.id),
      })
    ).toThrow(FourEyesViolationError);

    expect(() =>
      validateExtractedDraftReviewTransition({
        draft: makeDraft({ suggestedCorrectOption: null }),
        action: 'approve',
        actor: reviewer,
      })
    ).toThrow(InvalidAdminInputError);

    expect(() =>
      validateExtractedDraftReviewTransition({
        draft: makeDraft({ reviewStatus: 'PROMOTED' }),
        action: 'reject',
        actor: reviewer,
        reviewNotes: 'Too late',
      })
    ).toThrow(InvalidLifecycleTransitionError);

    const ok = validateExtractedDraftReviewTransition({
      draft,
      action: 'approve',
      actor: reviewer,
      reviewNotes: 'Checked page 1 image',
    });
    expect(ok.nextStatus).toBe('APPROVED');
  });

  it('keeps drafts with blocking validation errors available for human edit/reject while blocking approval and promotion until resolved', async () => {
    const cm = makeStaff(['content_manager'], 'staff-cm-1');
    const reviewer = makeStaff(['reviewer'], 'staff-rev-1');

    const invalidLatexDraft = makeDraft({
      questionText: 'Evaluate $\\frac{1}{2$',
      suggestedCorrectOption: 'A',
      extractionFlags: ['INVALID_LATEX'],
      validationErrors: [
        {
          code: 'UNBALANCED_LATEX_BRACES',
          severity: 'error',
          message: 'Unbalanced braces inside math expression.',
        },
      ],
    });

    // Remains available for content manager edit & reviewer rejection
    const edited = validateExtractedDraftReviewTransition({
      draft: invalidLatexDraft,
      action: 'edit',
      actor: cm,
      reviewNotes: 'Fixing LaTeX brace',
    });
    expect(edited.nextStatus).toBe('EDITED');

    // Cannot be approved by reviewer while blocking error remains unresolved
    expect(() =>
      validateExtractedDraftReviewTransition({
        draft: invalidLatexDraft,
        action: 'approve',
        actor: reviewer,
      })
    ).toThrow(InvalidAdminInputError);

    // Unrelated edit on a draft with persisted non-content or content blocking error MUST still fail approval
    const unrelatedEditedDuplicate = makeDraft({
      reviewStatus: 'EDITED',
      suggestedTopicLabel: 'Number Series',
      validationErrors: [
        {
          code: 'DUPLICATE_QUESTION_NUMBER',
          severity: 'error',
          message: 'Duplicate question number 1 within section mathematics.',
        },
      ],
    });
    expect(() =>
      validateExtractedDraftReviewTransition({
        draft: unrelatedEditedDuplicate,
        action: 'approve',
        actor: reviewer,
      })
    ).toThrow(InvalidAdminInputError);

    // Unsafe or mismatched LaTeX constructs in stem/options/explanation must also fail approval
    const unsafeLatexDraft = makeDraft({
      reviewStatus: 'EDITED',
      questionText: 'Click $\\href{https://evil.example}{link}$ or $$\\begin{matrix} a \\end{pmatrix}$$',
    });
    expect(() =>
      validateExtractedDraftReviewTransition({
        draft: unsafeLatexDraft,
        action: 'approve',
        actor: reviewer,
      })
    ).toThrow(InvalidAdminInputError);

    // Fixing malformed content while preserving any unrelated non-content blocking error
    const { recomputeExtractedDraftValidation } = await import('@/src/domain/admin/ingestion');
    const partiallyFixed = recomputeExtractedDraftValidation(
      makeDraft({
        questionText: 'What is $\\frac{1}{2} + \\frac{1}{4}$?',
        extractionFlags: ['INVALID_LATEX', 'DUPLICATE_QUESTION_NUMBER'],
        validationErrors: [
          { code: 'UNBALANCED_LATEX_BRACES', severity: 'error', message: 'Old broken latex' },
          { code: 'DUPLICATE_QUESTION_NUMBER', severity: 'error', message: 'Duplicate Q1' },
        ],
      })
    );
    expect(partiallyFixed.extractionFlags).not.toContain('INVALID_LATEX');
    expect(partiallyFixed.extractionFlags).toContain('DUPLICATE_QUESTION_NUMBER');
    expect(
      partiallyFixed.validationErrors.some(
        (e) => (e as { code?: string }).code === 'UNBALANCED_LATEX_BRACES'
      )
    ).toBe(false);
    expect(
      partiallyFixed.validationErrors.some(
        (e) => (e as { code?: string }).code === 'DUPLICATE_QUESTION_NUMBER'
      )
    ).toBe(true);

    // Fully resolving malformed math allows approval after validation is refreshed
    const fullyFixed = recomputeExtractedDraftValidation(
      makeDraft({
        questionText: 'Price is \\$50 and $$\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}$$ + $\\left(x\\right)$.',
        extractionFlags: ['INVALID_LATEX', 'UNBALANCED_LATEX_BRACES'],
        validationErrors: [
          { code: 'UNBALANCED_LATEX_BRACES', severity: 'error', message: 'Old broken latex' },
        ],
      })
    );
    expect(fullyFixed.validationErrors).toEqual([]);
    const approvedAfterFix = validateExtractedDraftReviewTransition({
      draft: { ...fullyFixed, reviewStatus: 'EDITED' },
      action: 'approve',
      actor: reviewer,
    });
    expect(approvedAfterFix.nextStatus).toBe('APPROVED');
  });

  it('Safeguard #1 & #5: preserves preparedBy on submit_for_review (recording submittedBy) and tracks independent answerKeyVerified separately from validationReconciledAt', async () => {
    const editorA = makeStaff(['content_manager'], 'staff-a');
    const submitterB = makeStaff(['content_manager'], 'staff-b');
    const reviewerC = makeStaff(['reviewer'], 'staff-c');

    const initial = makeDraft({
      reviewStatus: 'PENDING',
      preparedBy: 'staff-uploader',
    });

    // A edits: preparedBy becomes A, validationReconciledAt can advance, answerKeyVerified MUST stay null
    const editTx = validateExtractedDraftReviewTransition({
      draft: initial,
      action: 'edit',
      actor: editorA,
      reviewNotes: 'Corrected stem and option A',
      nowIso: '2026-12-14T06:00:00.000Z',
    });
    expect(editTx.preparedBy).toBe('staff-a');
    expect((editTx as Record<string, unknown>).answerKeyVerifiedBy).toBeNull();
    expect((editTx as Record<string, unknown>).answerKeyVerifiedAt).toBeNull();

    const afterEdit: ExtractedQuestionDraftRecord = {
      ...initial,
      reviewStatus: editTx.nextStatus,
      preparedBy: editTx.preparedBy,
    };

    // B submits for review: preparedBy MUST remain A, submittedBy records B!
    const submitTx = validateExtractedDraftReviewTransition({
      draft: afterEdit,
      action: 'submit_for_review',
      actor: submitterB,
      reviewNotes: 'Ready for review',
      nowIso: '2026-12-14T06:05:00.000Z',
    });
    expect(submitTx.nextStatus).toBe('IN_REVIEW');
    expect(submitTx.preparedBy).toBe('staff-a');
    expect((submitTx as Record<string, unknown>).submittedBy).toBe('staff-b');
    expect((submitTx as Record<string, unknown>).submittedAt).toBe('2026-12-14T06:05:00.000Z');

    const submittedDraft: ExtractedQuestionDraftRecord = {
      ...afterEdit,
      reviewStatus: submitTx.nextStatus,
      preparedBy: submitTx.preparedBy,
    };

    // A (who also holds reviewer capability) still CANNOT self-approve their own edit after B submitted!
    const editorWithReviewerRole = makeStaff(['content_manager', 'reviewer'], 'staff-a');
    expect(() =>
      validateExtractedDraftReviewTransition({
        draft: submittedDraft,
        action: 'approve',
        actor: editorWithReviewerRole,
      })
    ).toThrow(FourEyesViolationError);

    // Independent reviewer C CAN approve, which verifies answerKeyVerifiedBy / answerKeyVerifiedAt
    const approveTx = validateExtractedDraftReviewTransition({
      draft: submittedDraft,
      action: 'approve',
      actor: reviewerC,
      nowIso: '2026-12-14T06:10:00.000Z',
    });
    expect(approveTx.nextStatus).toBe('APPROVED');
    expect(approveTx.approvedBy).toBe('staff-c');
    expect((approveTx as Record<string, unknown>).answerKeyVerifiedBy).toBe('staff-c');
    expect((approveTx as Record<string, unknown>).answerKeyVerifiedAt).toBe(
      '2026-12-14T06:10:00.000Z'
    );
  });

  it('Safeguard #2 & #5: deduplicates reprocesses via (sha256, exam, class, year) lineage rather than filename and excludes manual fallbacks without AI keys from AI mismatch denominator', async () => {
    const ingestionReportingMod = (await import(
      '@/src/domain/admin/ingestionReporting'
    )) as Record<string, unknown>;
    const computeMetrics = ingestionReportingMod.computeDetailedIngestionQualityMetrics as (input: {
      documents: readonly SourceDocumentRecord[];
      jobs: readonly Record<string, unknown>[];
      drafts: readonly ExtractedQuestionDraftRecord[];
    }) => Record<string, unknown>;

    expect(typeof computeMetrics).toBe('function');

    const rev1 = makeSourceDoc({
      id: 'doc-rev-1',
      sha256Checksum: 'a'.repeat(64),
      originalFilename: 'aissee_2023_scan_initial.pdf',
      reprocessRevision: 1,
      pageCount: 10,
      pdfKind: 'SCANNED',
    });
    const rev2SameBinaryNewName = makeSourceDoc({
      id: 'doc-rev-2',
      sha256Checksum: 'a'.repeat(64),
      originalFilename: 'aissee_2023_renamed.pdf',
      reprocessRevision: 2,
      pageCount: 10,
      pdfKind: 'MIXED',
    });
    const distinctDocSameName = makeSourceDoc({
      id: 'doc-distinct-name',
      sha256Checksum: 'b'.repeat(64),
      originalFilename: 'aissee_2023_renamed.pdf',
      reprocessRevision: 1,
      pageCount: 8,
      pdfKind: 'DIGITAL',
    });

    const metrics = computeMetrics({
      documents: [rev1, rev2SameBinaryNewName, distinctDocSameName],
      jobs: [
        {
          id: 'job-r1',
          sourceDocumentId: 'doc-rev-1',
          status: 'EXTRACTED',
          attemptCount: 1,
          extractionSummary: { pageCount: 10, pagesWithZeroQuestions: [], lowLegibilityPages: [] },
        },
        {
          id: 'job-r2',
          sourceDocumentId: 'doc-rev-2',
          status: 'EXTRACTED',
          attemptCount: 1,
          extractionSummary: { pageCount: 10, pagesWithZeroQuestions: [10], lowLegibilityPages: [1] },
        },
        {
          id: 'job-b1',
          sourceDocumentId: 'doc-distinct-name',
          status: 'EXTRACTED',
          attemptCount: 1,
          extractionSummary: { pageCount: 8, pagesWithZeroQuestions: [], lowLegibilityPages: [] },
        },
      ],
      drafts: [
        makeDraft({
          id: 'd-superseded',
          sourceDocumentId: 'doc-rev-1',
          ingestionJobId: 'job-r1',
          rawExtractionJson: { suggested_correct_option: 'A' },
          suggestedCorrectOption: 'A',
        }),
        makeDraft({
          id: 'd-active-ai-mismatch',
          sourceDocumentId: 'doc-rev-2',
          ingestionJobId: 'job-r2',
          rawExtractionJson: { suggested_correct_option: 'A' },
          suggestedCorrectOption: 'B',
          reviewStatus: 'APPROVED',
          preparedBy: 'staff-cm-1',
          approvedBy: 'staff-rev-1',
          approvedAt: '2026-12-14T06:00:00.000Z',
        }),
        makeDraft({
          id: 'd-manual-fallback',
          sourceDocumentId: 'doc-distinct-name',
          ingestionJobId: null,
          extractionOrigin: 'MANUAL_FALLBACK',
          rawExtractionJson: null,
          suggestedCorrectOption: 'C',
          reviewStatus: 'APPROVED',
          preparedBy: 'staff-cm-1',
          approvedBy: 'staff-rev-1',
          approvedAt: '2026-12-14T06:00:00.000Z',
        }),
      ],
    });

    expect(metrics.totalSourceDocuments).toBe(3);
    expect(metrics.deduplicatedDocumentCount).toBe(2);
    expect(metrics.supersededReprocessCount).toBe(1);
    expect(metrics.totalPagesProcessed).toBe(18);
    expect(metrics.totalExtractedQuestions).toBe(2);
    expect(metrics.aiSuggestedAnswerEligibleCount).toBe(1);
    expect(metrics.answerKeyMismatchCount).toBe(1);
    expect(metrics.duplicateMetricsStatus).toBe('CANDIDATES_ONLY');

    // CSV formatting applies formula-injection neutralization and omits sensitive columns
    const { formatIngestionQualityReportCsv, deduplicateCombinedIngestionAuditEvents } = await import(
      '@/src/domain/admin/ingestionReporting'
    );
    const csv = formatIngestionQualityReportCsv({
      scope: 'batch',
      generatedAtIso: '2026-12-14T06:30:00.000Z',
      summary: metrics as never,
      breakdowns: [
        {
          scopeKey: 'batch-1',
          label: '=SUM(1,2) Malicious Formula',
          batchId: 'batch-1',
          sourceDocumentId: null,
          examId: 'exam-aissee',
          examName: 'AISSEE',
          targetClass: 6,
          reprocessRevision: null,
          documentCount: 2,
          totalPagesProcessed: 18,
          totalExtractedQuestions: 2,
          draftsWithBlockingErrorsCount: 0,
          humanVerifiedAnswerKeyCount: 2,
          approvedOrPromotedCount: 2,
          rejectedCount: 0,
        },
      ],
    });
    expect(csv).toContain("'=SUM(1,2) Malicious Formula");
    expect(csv).not.toContain('raw_extraction_json');
    expect(csv).not.toContain('correct_option');
    expect(csv).not.toContain('signedPageImageUrl');

    // Audit deduplication excludes INGESTION_DRAFT_* duplicates from admin_audit_logs
    const combined = deduplicateCombinedIngestionAuditEvents([
      {
        eventId: 'aal:op-1',
        eventSource: 'admin_audit_logs',
        action: 'INGESTION_DOCUMENT_REGISTERED',
        actorUserId: 'cm-1',
        actorRole: 'content_manager',
        actorDisplayName: 'CM',
        targetType: 'source_document',
        targetId: 'doc-rev-2',
        batchId: 'batch-1',
        batchName: 'Batch 1',
        sourceDocumentId: 'doc-rev-2',
        documentFilename: 'paper.pdf',
        examId: 'exam-aissee',
        examName: 'AISSEE',
        targetClass: 6,
        questionNumber: null,
        sourcePage: null,
        notes: null,
        metadata: {},
        createdAt: '2026-12-14T06:00:00.000Z',
      },
      {
        eventId: 'crh:ev-app',
        eventSource: 'content_review_history',
        action: 'APPROVED',
        actorUserId: 'rev-1',
        actorRole: 'reviewer',
        actorDisplayName: 'Reviewer',
        targetType: 'extracted_question',
        targetId: 'draft-1',
        batchId: 'batch-1',
        batchName: 'Batch 1',
        sourceDocumentId: 'doc-rev-2',
        documentFilename: 'paper.pdf',
        examId: 'exam-aissee',
        examName: 'AISSEE',
        targetClass: 6,
        questionNumber: 1,
        sourcePage: 1,
        notes: 'Approved',
        metadata: { answerKeyVerified: true },
        createdAt: '2026-12-14T06:05:00.000Z',
      },
      {
        eventId: 'aal:dup-app',
        eventSource: 'admin_audit_logs',
        action: 'INGESTION_DRAFT_APPROVED',
        actorUserId: 'rev-1',
        actorRole: 'reviewer',
        actorDisplayName: 'Reviewer',
        targetType: 'extracted_question',
        targetId: 'draft-1',
        batchId: 'batch-1',
        batchName: 'Batch 1',
        sourceDocumentId: 'doc-rev-2',
        documentFilename: 'paper.pdf',
        examId: 'exam-aissee',
        examName: 'AISSEE',
        targetClass: 6,
        questionNumber: 1,
        sourcePage: 1,
        notes: null,
        metadata: {},
        createdAt: '2026-12-14T06:05:00.001Z',
      },
    ]);
    expect(combined.map((e) => e.eventId)).toEqual(['crh:ev-app', 'aal:op-1']);
  });

  it('hardens CSV formula-injection neutralization against leading whitespace and control characters while preserving negative numbers and quoting', async () => {
    const reporting = await import('@/src/domain/admin/ingestionReporting');
    const escapeCell = (reporting as Record<string, unknown>).escapeCsvCell as (
      v: unknown
    ) => string;
    expect(typeof escapeCell).toBe('function');

    // Direct formula prefixes
    expect(escapeCell('=SUM(1,2)')).toBe('"\'=SUM(1,2)"');
    expect(escapeCell("+cmd|'/C calc'!A0")).toBe("'+cmd|'/C calc'!A0");
    expect(escapeCell('-2+3')).toBe("'-2+3");
    expect(escapeCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");

    // Whitespace & control-character bypass vectors
    expect(escapeCell('   =SUM(1,2)')).toBe('"\'   =SUM(1,2)"');
    expect(escapeCell(' +1+1')).toBe("' +1+1");
    expect(escapeCell(' -cmd')).toBe("' -cmd");
    expect(escapeCell('  @cmd')).toBe("'  @cmd");
    expect(escapeCell('\t=HYPERLINK("http://evil")')).toBe('"\'\t=HYPERLINK(""http://evil"")"');
    expect(escapeCell('\r=1+1')).toBe('"\'\r=1+1"');
    expect(escapeCell('\n=1+1')).toBe('"\'\n=1+1"');
    expect(escapeCell('\r\n-cmd')).toBe('"\'\r\n-cmd"');
    expect(escapeCell('\u0000=1+1')).toBe("'\u0000=1+1");
    expect(escapeCell('\u00a0=1+1')).toBe("'\u00a0=1+1");

    // Legitimate negative numbers preserved verbatim without leading apostrophe
    expect(escapeCell(-42)).toBe('-42');
    expect(escapeCell(-3.14)).toBe('-3.14');
    expect(escapeCell('-42')).toBe('-42');
    expect(escapeCell('-0.75')).toBe('-0.75');

    // RFC 4180 quoting and embedded newlines preserved cleanly
    expect(escapeCell('Math, "Part A"\nLine 2')).toBe('"Math, ""Part A""\nLine 2"');

    // User-controlled batch labels and filenames in full CSV output are neutralized
    const csv = reporting.formatIngestionQualityReportCsv({
      scope: 'document',
      generatedAtIso: '2026-12-14T06:30:00.000Z',
      summary: {
        lineageStrategy: 'CHECKSUM_EXAM_CLASS_YEAR',
        lineageLimitationNote: 'note',
        totalSourceDocuments: 1,
        deduplicatedDocumentCount: 1,
        supersededReprocessCount: 0,
        totalPagesProcessed: 1,
        totalExtractedQuestions: 1,
        questionsPerPage: 1,
        pagesWithZeroQuestionsCount: 0,
        blockingErrorCount: 0,
        draftsWithBlockingErrorsCount: 0,
        advisoryWarningCount: 0,
        flagCounts: {},
        validationCodeCounts: {},
        pdfKindDistribution: { DIGITAL: 1, SCANNED: 0, MIXED: 0, UNKNOWN: 0 },
        lowLegibilityPageCount: 0,
        lowLegibilityQuestionCount: 0,
        diagramReviewRequiredCount: 0,
        unknownTaxonomyCount: 0,
        withSuggestedAnswerCount: 1,
        missingAnswerKeyCount: 0,
        humanVerifiedAnswerKeyCount: 0,
        aiSuggestedAnswerEligibleCount: 1,
        answerKeyMismatchCount: 0,
        unresolvedAnswerKeyReviewCount: 1,
        duplicateMetricsStatus: 'CANDIDATES_ONLY',
        duplicateMetricsLimitationNote: 'note',
        nearDuplicateCandidateCount: 0,
        confirmedDuplicateCount: null,
        falsePositiveDuplicateCount: null,
        duplicateRate: null,
        pendingCount: 1,
        editedCount: 0,
        inReviewCount: 0,
        approvedCount: 0,
        rejectedCount: 0,
        promotedCount: 0,
        fourEyesApprovedCount: 0,
        fourEyesCompletionRate: 0,
        draftsBlockedByValidationCount: 0,
        awaitingSecondReviewerCount: 1,
        averageReviewTurnaroundSeconds: null,
        medianReviewTurnaroundSeconds: null,
      },
      breakdowns: [
        {
          scopeKey: '  =evil_scope',
          label: '  =evil_paper.pdf\n\t+formula',
          batchId: 'b1',
          sourceDocumentId: 'd1',
          examId: 'e1',
          examName: '\t@AISSEE',
          targetClass: 6,
          reprocessRevision: 1,
          documentCount: 1,
          totalPagesProcessed: 1,
          totalExtractedQuestions: 1,
          draftsWithBlockingErrorsCount: 0,
          humanVerifiedAnswerKeyCount: 0,
          approvedOrPromotedCount: 0,
          rejectedCount: 0,
        },
      ],
    });
    expect(csv).toContain("'  =evil_scope");
    expect(csv).toContain('"\'  =evil_paper.pdf\n\t+formula"');
    expect(csv).toContain('"\'\t@AISSEE"');
  });
});
