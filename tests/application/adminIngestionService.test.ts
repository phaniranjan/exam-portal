import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  AdminConflictError,
  AdminForbiddenError,
  FourEyesViolationError,
  InvalidAdminInputError,
  type AdminExamSectionSummary,
  type AdminExamSummary,
  type AdminPrincipal,
  type AdminSubjectSummary,
  type QuestionVersionRecord,
} from '@/src/domain/admin';
import type {
  ExtractedQuestionDraftRecord,
  IngestionBatchRecord,
  IngestionJobRecord,
  SourceDocumentRecord,
} from '@/src/domain/admin/ingestion';

function makePrincipal(overrides: Partial<AdminPrincipal> = {}): AdminPrincipal {
  return {
    id: 'staff-cm-1',
    accountType: 'staff',
    accountStatus: 'active',
    displayName: 'Content Manager',
    email: 'cm@example.org',
    roles: ['content_manager'],
    ...overrides,
  };
}

describe('Phase 3.0 AdminIngestionService (TDD)', () => {
  const aisseeExam: AdminExamSummary = {
    id: 'exam-aissee',
    slug: 'aissee',
    name: 'AISSEE',
    targetClasses: [6],
    createdAt: '2026-12-01T00:00:00.000Z',
  };
  const mathSubject: AdminSubjectSummary = {
    id: 'subj-math',
    examId: aisseeExam.id,
    targetClass: 6,
    slug: 'mathematics',
    name: 'Mathematics',
    displayOrder: 1,
    isActive: true,
    createdAt: '2026-12-01T00:00:00.000Z',
  };
  const mathSection: AdminExamSectionSummary = {
    id: 'sec-math',
    examId: aisseeExam.id,
    targetClass: 6,
    subjectId: mathSubject.id,
    slug: 'mathematics',
    name: 'Mathematics',
    displayOrder: 1,
    defaultQuestionCount: 25,
    defaultMarksPerQuestion: 3,
    isActive: true,
    createdAt: '2026-12-01T00:00:00.000Z',
  };

  it('stores private PDF bytes, detects SHA-256 duplicates, queues async job, and enforces four-eyes + copyright before draft promotion', async () => {
    const { AdminIngestionService } = await import(
      '@/src/application/services/adminIngestionService'
    );

    const docs: SourceDocumentRecord[] = [];
    const batches: IngestionBatchRecord[] = [];
    const jobs: IngestionJobRecord[] = [];
    const drafts: ExtractedQuestionDraftRecord[] = [];
    const uploadedBlobs: Array<{ bucket: string; path: string; size: number }> = [];

    const service = new AdminIngestionService(
      {
        findExamById: async (id) => (id === aisseeExam.id ? aisseeExam : null),
        findSubjectById: async (id) => (id === mathSubject.id ? mathSubject : null),
        findExamSectionById: async (id) => (id === mathSection.id ? mathSection : null),
        findSourceDocumentsByChecksum: async (sha) =>
          docs.filter((d) => d.sha256Checksum === sha),
        listIngestionBatches: async () => [...batches],
        findIngestionBatchDetail: async (batchId) => {
          const batch = batches.find((b) => b.id === batchId) ?? null;
          if (!batch) return null;
          return {
            batch,
            documents: docs.filter((d) => d.batchId === batchId),
            jobs: jobs.filter((j) => j.batchId === batchId),
          };
        },
        createBatchDocumentAndJob: async (input) => {
          const batch: IngestionBatchRecord = batches.find((b) => b.id === input.batchId) ?? {
            id: input.batchId,
            name: input.batchName,
            description: null,
            totalDocuments: input.totalDocuments,
            status: 'QUEUED',
            createdBy: input.actorUserId,
            cancelledBy: null,
            cancelledAt: null,
            createdAt: '2026-12-13T06:00:00.000Z',
            updatedAt: '2026-12-13T06:00:00.000Z',
            completedAt: null,
          };
          if (!batches.some((b) => b.id === batch.id)) batches.push(batch);
          const doc: SourceDocumentRecord = {
            id: `doc-${docs.length + 1}`,
            batchId: batch.id,
            examId: input.examId,
            examSlug: 'aissee',
            examName: 'AISSEE',
            targetClass: input.targetClass,
            year: input.year,
            languageCode: input.languageCode,
            historicalPaperId: input.historicalPaperId,
            originalFilename: input.originalFilename,
            storageBucket: input.storageBucket,
            storageObjectPath: input.storageObjectPath,
            mimeType: 'application/pdf',
            fileSizeBytes: input.fileSizeBytes,
            sha256Checksum: input.sha256Checksum,
            reprocessRevision: input.reprocessRevision,
            pageCount: null,
            pdfKind: input.pdfKind,
            officialSource: input.officialSource,
            officialSourceUrl: input.officialSourceUrl,
            copyrightVerified: input.copyrightVerified,
            rightsNotes: input.rightsNotes,
            duplicateResolution: input.duplicateResolution,
            uploadedBy: input.actorUserId,
            createdAt: '2026-12-13T06:00:00.000Z',
            updatedAt: '2026-12-13T06:00:00.000Z',
          };
          docs.push(doc);
          const job: IngestionJobRecord | null = input.enqueueJob
            ? {
                id: `job-${jobs.length + 1}`,
                batchId: batch.id,
                sourceDocumentId: doc.id,
                status: 'QUEUED',
                attemptCount: 0,
                maxAttempts: 3,
                nextRetryAt: '2026-12-13T06:00:00.000Z',
                workerId: null,
                leaseExpiresAt: null,
                lastHeartbeatAt: null,
                errorCode: null,
                errorMessage: null,
                extractionSummary: {},
                startedAt: null,
                completedAt: null,
                createdAt: '2026-12-13T06:00:00.000Z',
                updatedAt: '2026-12-13T06:00:00.000Z',
              }
            : null;
          if (job) jobs.push(job);
          return { batch, sourceDocument: doc, job };
        },
        controlIngestionJob: async (input) => {
          const idx = jobs.findIndex((j) => j.id === input.jobId);
          const updated: IngestionJobRecord = {
            ...jobs[idx]!,
            status: input.action === 'cancel' ? 'CANCELLED' : 'QUEUED',
          };
          jobs[idx] = updated;
          return { batch: batches[0]!, job: updated };
        },
        listExtractedDrafts: async () => [...drafts],
        findExtractedDraftById: async (id) => drafts.find((d) => d.id === id) ?? null,
        findSourceDocumentById: async (id) => docs.find((d) => d.id === id) ?? null,
        reviewExtractedDraft: async (input) => {
          const idx = drafts.findIndex((d) => d.id === input.draftId);
          const curr = drafts[idx]!;
          const next: ExtractedQuestionDraftRecord = {
            ...curr,
            reviewStatus: input.nextStatus,
            reviewedBy: input.reviewedBy,
            approvedBy: input.approvedBy,
            approvedAt: input.approvedAt,
            preparedBy: input.preparedBy,
            reviewNotes: input.reviewNotes,
          };
          drafts[idx] = next;
          return next;
        },
        promoteApprovedDraftToBank: async (input): Promise<QuestionVersionRecord> => ({
          id: 'qv-promoted-1',
          questionId: 'q-promoted-1',
          versionNumber: 1,
          examId: aisseeExam.id,
          examSlug: 'aissee',
          examName: 'AISSEE',
          targetClass: 6,
          subjectId: input.subjectId,
          subjectName: 'Mathematics',
          sectionId: input.sectionId,
          sectionName: 'Mathematics',
          topicLabel: input.topicLabel ?? null,
          difficulty: input.difficulty ?? 'medium',
          questionType: 'single_choice',
          originSource: 'AI_EXTRACTED',
          aiConfidenceScore: 0.91,
          lifecycleStatus: 'draft',
          questionText: 'Stem',
          options: { A: '1', B: '2', C: '3', D: '4' },
          diagramUrl: null,
          originYear: 2023,
          preparedBy: 'staff-cm-1',
          reviewedBy: input.actorUserId,
          approvedBy: null,
          publishedBy: null,
          reviewNotes: null,
          submittedForReviewAt: null,
          approvedAt: null,
          publishedAt: null,
          retiredAt: null,
          createdAt: '2026-12-13T06:00:00.000Z',
          updatedAt: '2026-12-13T06:00:00.000Z',
        }),
      },
      {
        uploadPrivatePdf: async (input) => {
          uploadedBlobs.push({
            bucket: input.bucket,
            path: input.objectPath,
            size: input.bytes.byteLength,
          });
        },
        createSignedReadUrl: async (bucket, path) =>
          `https://storage.local/signed/${bucket}/${path}?token=short-lived`,
      }
    );

    const cm = makePrincipal({ id: 'staff-cm-1', roles: ['content_manager'] });
    const reviewer = makePrincipal({ id: 'staff-rev-1', roles: ['reviewer'] });
    const pdfBytes = new TextEncoder().encode('%PDF-1.7\n%AISSEE 2023 mock bytes\n%%EOF');

    await expect(
      service.registerPdfUploadBatch(reviewer, {
        batchName: 'Unauthorized Batch',
        documents: [
          {
            examId: aisseeExam.id,
            targetClass: 6,
            year: 2023,
            languageCode: 'en',
            originalFilename: 'aissee_2023.pdf',
            mimeType: 'application/pdf',
            bytes: pdfBytes,
            officialSource: 'NTA',
            copyrightVerified: false,
          },
        ],
      })
    ).rejects.toThrow(AdminForbiddenError);

    const registered = await service.registerPdfUploadBatch(cm, {
      batchName: 'AISSEE 2023 Upload',
      documents: [
        {
          examId: aisseeExam.id,
          targetClass: 6,
          year: 2023,
          languageCode: 'en',
          originalFilename: 'aissee_2023.pdf',
          mimeType: 'application/pdf',
          bytes: pdfBytes,
          officialSource: 'NTA Official',
          copyrightVerified: false,
        },
      ],
    });
    expect(registered.jobs).toHaveLength(1);
    expect(registered.jobs[0]?.status).toBe('QUEUED');
    expect(uploadedBlobs).toHaveLength(1);
    expect(uploadedBlobs[0]?.bucket).toBe('exam-source-pdfs');
    expect(() => assertSafeStudentPayload(registered)).not.toThrow();

    // Re-uploading identical binary without explicitDuplicateAction -> AdminConflictError
    await expect(
      service.registerPdfUploadBatch(cm, {
        batchName: 'Duplicate Upload',
        documents: [
          {
            examId: aisseeExam.id,
            targetClass: 6,
            year: 2023,
            languageCode: 'en',
            originalFilename: 'aissee_2023_copy.pdf',
            mimeType: 'application/pdf',
            bytes: pdfBytes,
            officialSource: 'NTA Official',
            copyrightVerified: false,
          },
        ],
      })
    ).rejects.toThrow(AdminConflictError);

    // Explicit reprocess allowed
    const reprocessed = await service.registerPdfUploadBatch(cm, {
      batchName: 'Reprocess Revision 2',
      documents: [
        {
          examId: aisseeExam.id,
          targetClass: 6,
          year: 2023,
          languageCode: 'en',
          originalFilename: 'aissee_2023.pdf',
          mimeType: 'application/pdf',
          bytes: pdfBytes,
          officialSource: 'NTA Official',
          copyrightVerified: false,
          duplicateAction: 'EXPLICIT_REPROCESS',
        },
      ],
    });
    expect(reprocessed.documents[0]?.reprocessRevision).toBe(2);

    // Worker simulated completion adds PENDING draft -> self-approve rejected -> copyright_verified required on promote
    drafts.push({
      id: 'draft-1',
      batchId: registered.batch.id,
      sourceDocumentId: registered.documents[0]!.id,
      ingestionJobId: registered.jobs[0]!.id,
      extractionOrigin: 'AUTO_EXTRACTED',
      sourcePage: 1,
      questionNumber: 1,
      pageImagePath: 'artifacts/doc-1/p1.png',
      bbox: null,
      croppedDiagramPath: null,
      rawExtractionJson: { q: 1 },
      questionText: 'What is $1+1$?',
      options: { A: '1', B: '2', C: '3', D: '4' },
      suggestedCorrectOption: 'B',
      suggestedMarks: 3,
      suggestedNegativeMarks: 0,
      suggestedExplanation: '1+1=2',
      passageText: null,
      languageCode: 'en',
      suggestedSubjectId: mathSubject.id,
      suggestedSectionId: mathSection.id,
      suggestedTopicLabel: 'Arithmetic',
      suggestedDifficulty: 'easy',
      confidenceScore: 0.94,
      textFingerprint: 'fp-1',
      nearDuplicateCandidateIds: [],
      extractionFlags: [],
      validationErrors: [],
      reviewStatus: 'PENDING',
      preparedBy: cm.id,
      reviewedBy: null,
      approvedBy: null,
      reviewNotes: null,
      reviewedAt: null,
      approvedAt: null,
      promotedQuestionId: null,
      promotedQuestionVersionId: null,
      createdAt: '2026-12-13T06:00:00.000Z',
      updatedAt: '2026-12-13T06:00:00.000Z',
    });

    await expect(
      service.reviewDraft(
        makePrincipal({ id: cm.id, roles: ['admin', 'content_manager'] }),
        { draftId: 'draft-1', action: 'approve', reviewNotes: 'Self approve' }
      )
    ).rejects.toThrow(FourEyesViolationError);

    const approved = await service.reviewDraft(reviewer, {
      draftId: 'draft-1',
      action: 'approve',
      reviewNotes: 'Verified against scan',
    });
    expect(approved.reviewStatus).toBe('APPROVED');

    // copyrightVerified = false on doc-1 blocks promotion!
    await expect(
      service.promoteApprovedDraft(reviewer, {
        draftId: 'draft-1',
        subjectId: mathSubject.id,
        sectionId: mathSection.id,
        topicLabel: 'Arithmetic',
        difficulty: 'easy',
      })
    ).rejects.toThrow(InvalidAdminInputError);

    // Flip doc-1 copyrightVerified -> promotes ONLY to 'draft' Question Bank version
    docs[0] = { ...docs[0]!, copyrightVerified: true };
    const promoted = await service.promoteApprovedDraft(reviewer, {
      draftId: 'draft-1',
      subjectId: mathSubject.id,
      sectionId: mathSection.id,
      topicLabel: 'Arithmetic',
      difficulty: 'easy',
    });
    expect(promoted.lifecycleStatus).toBe('draft');
    expect(promoted.originSource).toBe('AI_EXTRACTED');
  });

  it('rejects oversized individual PDFs and aggregate batch bytes upfront before uploading any storage object', async () => {
    const { AdminIngestionService } = await import(
      '@/src/application/services/adminIngestionService'
    );
    const { AdminPayloadTooLargeError } = await import('@/src/domain/admin');
    const { INGESTION_MAX_BATCH_PDF_BYTES, INGESTION_MAX_PDF_BYTES } = await import(
      '@/src/domain/admin/ingestion'
    );

    const uploadSpy = vi.fn(async () => undefined);
    const service = new AdminIngestionService(
      {
        findExamById: async (id) => (id === aisseeExam.id ? aisseeExam : null),
        findSubjectById: async () => mathSubject,
        findExamSectionById: async () => mathSection,
        findSourceDocumentsByChecksum: async () => [],
        findSourceDocumentById: async () => null,
        listIngestionBatches: async () => [],
        findIngestionBatchDetail: async () => null,
        createBatchDocumentAndJob: async () => {
          throw new Error('Should not persist when batch size exceeds limit');
        },
        controlIngestionJob: async () => {
          throw new Error('Unused');
        },
        listExtractedDrafts: async () => [],
        findExtractedDraftById: async () => null,
        reviewExtractedDraft: async () => {
          throw new Error('Unused');
        },
        promoteApprovedDraftToBank: async () => {
          throw new Error('Unused');
        },
      },
      {
        uploadPrivatePdf: uploadSpy,
        createSignedReadUrl: async () => null,
      }
    );

    const cm = makePrincipal({ id: 'staff-cm-1', roles: ['content_manager'] });
    const smallValid = new TextEncoder().encode('%PDF-1.7\n%small\n%%EOF');
    const overIndividual = new Uint8Array(INGESTION_MAX_PDF_BYTES + 1);
    overIndividual.set(smallValid.subarray(0, 8));

    await expect(
      service.registerPdfUploadBatch(cm, {
        batchName: 'Single Huge File Batch',
        documents: [
          {
            examId: aisseeExam.id,
            targetClass: 6,
            year: 2024,
            languageCode: 'en',
            originalFilename: 'valid-first.pdf',
            mimeType: 'application/pdf',
            bytes: smallValid,
            officialSource: 'NTA Official',
            copyrightVerified: false,
          },
          {
            examId: aisseeExam.id,
            targetClass: 6,
            year: 2023,
            languageCode: 'en',
            originalFilename: 'too-big.pdf',
            mimeType: 'application/pdf',
            bytes: overIndividual,
            officialSource: 'NTA Official',
            copyrightVerified: false,
          },
        ],
      })
    ).rejects.toThrow(AdminPayloadTooLargeError);
    // Upfront validation prevents uploading the earlier valid document
    expect(uploadSpy).not.toHaveBeenCalled();

    const chunkDoc = new Uint8Array(Math.floor(INGESTION_MAX_BATCH_PDF_BYTES / 2) + 1);
    chunkDoc.set(smallValid.subarray(0, 8));
    await expect(
      service.registerPdfUploadBatch(cm, {
        batchName: 'Oversized Aggregate Batch',
        documents: [
          {
            examId: aisseeExam.id,
            targetClass: 6,
            year: 2024,
            languageCode: 'en',
            originalFilename: 'part1.pdf',
            mimeType: 'application/pdf',
            bytes: chunkDoc,
            officialSource: 'NTA Official',
            copyrightVerified: false,
          },
          {
            examId: aisseeExam.id,
            targetClass: 6,
            year: 2023,
            languageCode: 'en',
            originalFilename: 'part2.pdf',
            mimeType: 'application/pdf',
            bytes: chunkDoc,
            officialSource: 'NTA Official',
            copyrightVerified: false,
          },
        ],
      })
    ).rejects.toThrow(AdminPayloadTooLargeError);
    expect(uploadSpy).not.toHaveBeenCalled();
  });

  it('reconciles validationErrors and extractionFlags before repository persistence and strips client overrides', async () => {
    const { AdminIngestionService } = await import(
      '@/src/application/services/adminIngestionService'
    );

    const persistedDrafts: ExtractedQuestionDraftRecord[] = [
      {
        id: 'draft-reconcile-1',
        batchId: 'batch-1',
        sourceDocumentId: 'doc-1',
        ingestionJobId: 'job-1',
        extractionOrigin: 'AUTO_EXTRACTED',
        sourcePage: 1,
        questionNumber: 5,
        pageImagePath: 'artifacts/doc-1/p1.png',
        bbox: null,
        croppedDiagramPath: null,
        rawExtractionJson: { q: 5 },
        questionText: 'Compute $\\frac{1}{2$',
        options: { A: '1/2', B: '1/3', C: '1/4', D: '1/5' },
        suggestedCorrectOption: 'A',
        suggestedMarks: 3,
        suggestedNegativeMarks: 0,
        suggestedExplanation: 'Half',
        passageText: null,
        languageCode: 'en',
        suggestedSubjectId: mathSubject.id,
        suggestedSectionId: mathSection.id,
        suggestedTopicLabel: 'Fractions',
        suggestedDifficulty: 'easy',
        confidenceScore: 0.9,
        textFingerprint: 'fp-reconcile-1',
        nearDuplicateCandidateIds: [],
        extractionFlags: ['INVALID_LATEX'],
        validationErrors: [
          { code: 'UNBALANCED_LATEX_BRACES', message: 'Unbalanced braces in question text' },
        ],
        reviewStatus: 'PENDING',
        preparedBy: 'staff-cm-1',
        reviewedBy: null,
        approvedBy: null,
        reviewNotes: null,
        reviewedAt: null,
        approvedAt: null,
        promotedQuestionId: null,
        promotedQuestionVersionId: null,
        createdAt: '2026-12-13T06:00:00.000Z',
        updatedAt: '2026-12-13T06:00:00.000Z',
      },
    ];

    const reviewSpy = vi.fn(async (input: {
      readonly draftId: string;
      readonly nextStatus: ExtractedQuestionDraftRecord['reviewStatus'];
      readonly preparedBy: string;
      readonly reviewedBy: string | null;
      readonly approvedBy: string | null;
      readonly approvedAt: string | null;
      readonly reviewNotes: string | null;
      readonly edits?: Record<string, unknown> | null;
      readonly extractionFlags?: readonly string[];
      readonly validationErrors?: readonly unknown[];
    }) => {
      const idx = persistedDrafts.findIndex((d) => d.id === input.draftId);
      const curr = persistedDrafts[idx]!;
      const next: ExtractedQuestionDraftRecord = {
        ...curr,
        questionText:
          typeof input.edits?.questionText === 'string' && input.edits.questionText.trim()
            ? input.edits.questionText.trim()
            : curr.questionText,
        extractionFlags: input.extractionFlags ? [...input.extractionFlags] : curr.extractionFlags,
        validationErrors: input.validationErrors
          ? (input.validationErrors as ExtractedQuestionDraftRecord['validationErrors'])
          : curr.validationErrors,
        reviewStatus: input.nextStatus,
        preparedBy: input.preparedBy,
        reviewedBy: input.reviewedBy,
        approvedBy: input.approvedBy,
        approvedAt: input.approvedAt,
        reviewNotes: input.reviewNotes,
      };
      persistedDrafts[idx] = next;
      return next;
    });

    const service = new AdminIngestionService(
      {
        findExamById: async () => aisseeExam,
        findSubjectById: async () => mathSubject,
        findExamSectionById: async () => mathSection,
        findSourceDocumentsByChecksum: async () => [],
        findSourceDocumentById: async () => null,
        listIngestionBatches: async () => [],
        findIngestionBatchDetail: async () => null,
        createBatchDocumentAndJob: async () => {
          throw new Error('Unused');
        },
        controlIngestionJob: async () => {
          throw new Error('Unused');
        },
        listExtractedDrafts: async () => [...persistedDrafts],
        findExtractedDraftById: async (id) => persistedDrafts.find((d) => d.id === id) ?? null,
        reviewExtractedDraft: reviewSpy,
        promoteApprovedDraftToBank: async () => {
          throw new Error('Unused');
        },
      },
      {
        uploadPrivatePdf: async () => undefined,
        createSignedReadUrl: async () => null,
      }
    );

    const editor = makePrincipal({ id: 'staff-cm-2', roles: ['content_manager'] });

    // Forged client validationErrors/extractionFlags must be stripped and cannot clear real errors
    await service.reviewDraft(editor, {
      draftId: 'draft-reconcile-1',
      action: 'edit',
      reviewNotes: 'Forged metadata attempt',
      edits: {
        suggestedExplanation: 'Updated note only',
        validationErrors: [],
        extractionFlags: [],
      },
    });
    expect(reviewSpy).toHaveBeenCalledTimes(1);
    const firstRepoInput = reviewSpy.mock.calls[0]?.[0];
    expect(firstRepoInput?.edits).not.toHaveProperty('validationErrors');
    expect(firstRepoInput?.edits).not.toHaveProperty('extractionFlags');
    expect(firstRepoInput?.validationErrors).toHaveLength(1);
    expect(persistedDrafts[0]?.validationErrors).toHaveLength(1);

    // Fixing malformed math resolves validationErrors & updates persisted repository record atomically
    await service.reviewDraft(editor, {
      draftId: 'draft-reconcile-1',
      action: 'edit',
      reviewNotes: 'Fixed LaTeX closing brace',
      edits: {
        questionText: 'Compute $\\frac{1}{2}$',
      },
    });
    expect(reviewSpy).toHaveBeenCalledTimes(2);
    const secondRepoInput = reviewSpy.mock.calls[1]?.[0];
    expect(secondRepoInput?.validationErrors).toEqual([]);
    expect(secondRepoInput?.extractionFlags).toEqual([]);
    expect(persistedDrafts[0]?.validationErrors).toEqual([]);
    expect(persistedDrafts[0]?.extractionFlags).toEqual([]);
  });

  it('Safeguard #3, #4, #5: rejects stale expectedUpdatedAt edits, clears answerKeyVerified on text/options/answer change, and prevents duplicate audit timeline events', async () => {
    const { AdminIngestionService } = await import(
      '@/src/application/services/adminIngestionService'
    );
    const { AdminConflictError } = await import('@/src/domain/admin');

    const persistedDrafts: ExtractedQuestionDraftRecord[] = [
      {
        id: 'draft-guard-1',
        batchId: 'batch-1',
        sourceDocumentId: 'doc-1',
        ingestionJobId: 'job-1',
        extractionOrigin: 'AUTO_EXTRACTED',
        sourcePage: 1,
        questionNumber: 2,
        pageImagePath: 'artifacts/doc-1/p1.png',
        bbox: null,
        croppedDiagramPath: null,
        rawExtractionJson: { q: 2, suggested_correct_option: 'B' },
        questionText: 'What is $2+2$?',
        options: { A: '3', B: '4', C: '5', D: '6' },
        suggestedCorrectOption: 'B',
        suggestedMarks: 3,
        suggestedNegativeMarks: 0,
        suggestedExplanation: '2+2=4',
        passageText: null,
        languageCode: 'en',
        suggestedSubjectId: mathSubject.id,
        suggestedSectionId: mathSection.id,
        suggestedTopicLabel: 'Arithmetic',
        suggestedDifficulty: 'easy',
        confidenceScore: 0.95,
        textFingerprint: 'fp-guard-1',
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
        createdAt: '2026-12-13T06:00:00.000Z',
        updatedAt: '2026-12-14T06:00:00.000Z',
      },
    ];

    const service = new AdminIngestionService(
      {
        findExamById: async () => aisseeExam,
        findSubjectById: async () => mathSubject,
        findExamSectionById: async () => mathSection,
        findSourceDocumentsByChecksum: async () => [],
        findSourceDocumentById: async () => null,
        listIngestionBatches: async () => [],
        findIngestionBatchDetail: async () => null,
        createBatchDocumentAndJob: async () => {
          throw new Error('Unused');
        },
        controlIngestionJob: async () => {
          throw new Error('Unused');
        },
        listExtractedDrafts: async () => [...persistedDrafts],
        findExtractedDraftById: async (id) => persistedDrafts.find((d) => d.id === id) ?? null,
        reviewExtractedDraft: async (input) => {
          const curr = persistedDrafts[0]!;
          if (input.expectedUpdatedAt && input.expectedUpdatedAt !== curr.updatedAt) {
            throw new AdminConflictError('Stale draft revision');
          }
          const edits = input.edits ?? {};
          const nextQuestionText =
            typeof edits.questionText === 'string' && edits.questionText.trim()
              ? edits.questionText.trim()
              : curr.questionText;
          const nextCorrectOption =
            edits.suggestedCorrectOption !== undefined
              ? edits.suggestedCorrectOption
                ? String(edits.suggestedCorrectOption).trim().toUpperCase()
                : null
              : curr.suggestedCorrectOption;
          const contentOrAnswerChanged =
            input.action === 'edit' &&
            (nextQuestionText !== curr.questionText ||
              nextCorrectOption !== curr.suggestedCorrectOption);
          const next: ExtractedQuestionDraftRecord = {
            ...curr,
            questionText: nextQuestionText,
            suggestedCorrectOption: nextCorrectOption,
            reviewStatus: input.nextStatus,
            preparedBy: input.preparedBy,
            submittedBy: input.submittedBy ?? curr.submittedBy ?? null,
            submittedAt: input.submittedAt ?? curr.submittedAt ?? null,
            reviewedBy: input.reviewedBy,
            approvedBy: input.approvedBy,
            approvedAt: input.approvedAt,
            answerKeyVerifiedBy: contentOrAnswerChanged
              ? null
              : (input.answerKeyVerifiedBy ?? null),
            answerKeyVerifiedAt: contentOrAnswerChanged
              ? null
              : (input.answerKeyVerifiedAt ?? null),
            validationReconciledAt: input.validationReconciledAt ?? curr.validationReconciledAt ?? null,
            updatedAt: '2026-12-14T06:05:00.000Z',
          };
          persistedDrafts[0] = next;
          return next;
        },
        promoteApprovedDraftToBank: async () => {
          throw new Error('Unused');
        },
        listAuditEvents: async () => [
          {
            eventId: 'crh:ev-1',
            eventSource: 'content_review_history',
            action: 'APPROVED',
            actorUserId: 'staff-rev-1',
            actorRole: 'reviewer',
            actorDisplayName: 'Reviewer',
            targetType: 'extracted_question',
            targetId: 'draft-guard-1',
            batchId: 'batch-1',
            batchName: 'Batch 1',
            sourceDocumentId: 'doc-1',
            documentFilename: 'paper.pdf',
            examId: aisseeExam.id,
            examName: 'AISSEE',
            targetClass: 6,
            questionNumber: 2,
            sourcePage: 1,
            notes: 'Approved',
            metadata: { answerKeyVerified: true },
            createdAt: '2026-12-14T06:05:00.123456Z',
          },
          {
            eventId: 'aal:dup-approved',
            eventSource: 'admin_audit_logs',
            action: 'INGESTION_DRAFT_APPROVED',
            actorUserId: 'staff-rev-1',
            actorRole: 'reviewer',
            actorDisplayName: 'Reviewer',
            targetType: 'extracted_question',
            targetId: 'draft-guard-1',
            batchId: 'batch-1',
            batchName: 'Batch 1',
            sourceDocumentId: 'doc-1',
            documentFilename: 'paper.pdf',
            examId: aisseeExam.id,
            examName: 'AISSEE',
            targetClass: 6,
            questionNumber: 2,
            sourcePage: 1,
            notes: null,
            metadata: {},
            createdAt: '2026-12-14T06:05:00.123456Z',
          },
          {
            eventId: 'crh:ev-2',
            eventSource: 'content_review_history',
            action: 'PROMOTED',
            actorUserId: 'staff-rev-1',
            actorRole: 'reviewer',
            actorDisplayName: 'Reviewer',
            targetType: 'extracted_question',
            targetId: 'draft-guard-1',
            batchId: 'batch-1',
            batchName: 'Batch 1',
            sourceDocumentId: 'doc-1',
            documentFilename: 'paper.pdf',
            examId: aisseeExam.id,
            examName: 'AISSEE',
            targetClass: 6,
            questionNumber: 2,
            sourcePage: 1,
            notes: 'Promoted',
            metadata: {},
            createdAt: '2026-12-14T06:04:00.000000Z',
          },
        ],
      },
      {
        uploadPrivatePdf: async () => undefined,
        createSignedReadUrl: async () => null,
      }
    );

    const cm = makePrincipal({ id: 'staff-cm-1', roles: ['content_manager'] });
    const rev = makePrincipal({ id: 'staff-rev-1', roles: ['reviewer'] });

    // Stale expectedUpdatedAt MUST reject with AdminConflictError
    await expect(
      service.reviewDraft(cm, {
        draftId: 'draft-guard-1',
        action: 'edit',
        expectedUpdatedAt: '2026-12-13T00:00:00.000Z',
        edits: { questionText: 'Stale write attempt' },
      })
    ).rejects.toThrow(AdminConflictError);

    // Matching edit sets validationReconciledAt while answerKeyVerifiedAt stays null
    const edited = await service.reviewDraft(cm, {
      draftId: 'draft-guard-1',
      action: 'edit',
      expectedUpdatedAt: '2026-12-14T06:00:00.000Z',
      edits: { questionText: 'What is $2+2$ exact?' },
    });
    expect(edited.validationReconciledAt).toBeTruthy();
    expect(edited.answerKeyVerifiedBy).toBeNull();
    expect(edited.answerKeyVerifiedAt).toBeNull();

    // Independent approval sets answerKeyVerifiedBy/At
    const approved = await service.reviewDraft(rev, {
      draftId: 'draft-guard-1',
      action: 'approve',
      expectedUpdatedAt: edited.updatedAt,
      reviewNotes: 'Independent answer check passed',
    });
    expect(approved.answerKeyVerifiedBy).toBe('staff-rev-1');
    expect(approved.answerKeyVerifiedAt).toBeTruthy();

    // Subsequent answer/stem edit clears previous answerKeyVerified_*
    const editedAfterApprove = await service.reviewDraft(cm, {
      draftId: 'draft-guard-1',
      action: 'edit',
      expectedUpdatedAt: approved.updatedAt,
      edits: { suggestedCorrectOption: 'A' },
    });
    expect(editedAfterApprove.answerKeyVerifiedBy).toBeNull();
    expect(editedAfterApprove.answerKeyVerifiedAt).toBeNull();

    // Audit timeline deduplicates dual-table APPROVED/PROMOTED events and preserves microsecond cursor precision
    const history = await service.getAuditHistory(rev, { limit: 1 });
    expect(history.items).toHaveLength(1);
    expect(history.items[0]?.eventId).toBe('crh:ev-1');
    expect(history.hasMore).toBe(true);
    expect(history.nextCursor).toBeTruthy();

    const fullHistory = await service.getAuditHistory(rev, { limit: 50 });
    expect(fullHistory.items.map((e) => e.eventId)).toEqual(['crh:ev-1', 'crh:ev-2']);
  });

  it('paginates audit history accurately at limit=100 using limit+1 lookahead and microsecond cursor precision', async () => {
    const { AdminIngestionService } = await import(
      '@/src/application/services/adminIngestionService'
    );

    // 105 events sharing ties and microsecond precision timestamps, sorted createdAt DESC, eventId ASC
    const allEvents = Array.from({ length: 105 }, (_, i) => {
      const idxStr = String(i).padStart(3, '0');
      // Group 0..99 at newer timestamp with microsecond differences, 100..104 at slightly older / tie
      const micros = String(999999 - i).padStart(6, '0');
      const createdAt =
        i < 103
          ? `2026-12-14T07:00:00.${micros}Z`
          : `2026-12-14T06:59:59.123456Z`;
      return {
        eventId: `crh:00000000-0000-0000-0000-000000000${idxStr}`,
        eventSource: 'content_review_history' as const,
        action: 'EDITED',
        actorUserId: 'staff-cm-1',
        actorRole: 'content_manager',
        actorDisplayName: 'CM',
        targetType: 'extracted_question',
        targetId: `draft-${idxStr}`,
        batchId: 'batch-1',
        batchName: 'Batch 1',
        sourceDocumentId: 'doc-1',
        documentFilename: 'paper.pdf',
        examId: aisseeExam.id,
        examName: 'AISSEE',
        targetClass: 6 as const,
        questionNumber: i + 1,
        sourcePage: 1,
        notes: `Edit ${idxStr}`,
        metadata: {},
        createdAt,
      };
    }).sort((a, b) =>
      a.createdAt !== b.createdAt
        ? a.createdAt > b.createdAt
          ? -1
          : 1
        : a.eventId < b.eventId
          ? -1
          : 1
    );

    const observedRepoLimits: number[] = [];
    const service = new AdminIngestionService(
      {
        findExamById: async () => aisseeExam,
        findSubjectById: async () => mathSubject,
        findExamSectionById: async () => mathSection,
        findSourceDocumentsByChecksum: async () => [],
        findSourceDocumentById: async () => null,
        listIngestionBatches: async () => [],
        findIngestionBatchDetail: async () => null,
        createBatchDocumentAndJob: async () => {
          throw new Error('Unused');
        },
        controlIngestionJob: async () => {
          throw new Error('Unused');
        },
        listExtractedDrafts: async () => [],
        findExtractedDraftById: async () => null,
        reviewExtractedDraft: async () => {
          throw new Error('Unused');
        },
        promoteApprovedDraftToBank: async () => {
          throw new Error('Unused');
        },
        listAuditEvents: async (filter) => {
          observedRepoLimits.push(filter.limit);
          const filtered = allEvents.filter((ev) => {
            if (!filter.cursorCreatedAt || !filter.cursorId) return true;
            if (ev.createdAt < filter.cursorCreatedAt) return true;
            if (ev.createdAt === filter.cursorCreatedAt && ev.eventId > filter.cursorId) return true;
            return false;
          });
          return filtered.slice(0, filter.limit);
        },
      },
      {
        uploadPrivatePdf: async () => undefined,
        createSignedReadUrl: async () => null,
      }
    );

    const rev = makePrincipal({ id: 'staff-rev-1', roles: ['reviewer'] });
    const page1 = await service.getAuditHistory(rev, { limit: 100 });
    expect(observedRepoLimits[0]).toBe(101);
    expect(page1.items).toHaveLength(100);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    // Cursor MUST point to the 100th returned record (index 99), not lookahead index 100
    const decoded = JSON.parse(Buffer.from(page1.nextCursor!, 'base64url').toString('utf8')) as {
      c: string;
      id: string;
    };
    expect(decoded).toEqual({
      c: allEvents[99]!.createdAt,
      id: allEvents[99]!.eventId,
    });

    const page2 = await service.getAuditHistory(rev, { limit: 100, cursor: page1.nextCursor! });
    expect(page2.items).toHaveLength(5);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();

    const combinedIds = [...page1.items, ...page2.items].map((e) => e.eventId);
    expect(combinedIds).toEqual(allEvents.map((e) => e.eventId));
  });
});
