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
});
