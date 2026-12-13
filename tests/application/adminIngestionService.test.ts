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
});
