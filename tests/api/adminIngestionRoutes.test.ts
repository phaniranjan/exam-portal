import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { NextRequest } from 'next/server';
import { GUARDIAN_ACCESS_COOKIE } from '@/lib/guardianAuthServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { AdminAuthService, type AdminAuthRepository } from '@/src/application/services/adminAuthService';
import {
  AdminIngestionService,
  type AdminIngestionRepository,
  type IngestionStoragePort,
} from '@/src/application/services/adminIngestionService';
import {
  AdminConflictError,
  type AdminExamSectionSummary,
  type AdminExamSummary,
  type AdminSubjectSummary,
  type QuestionVersionRecord,
} from '@/src/domain/admin';
import {
  type ExtractedQuestionDraftRecord,
  type IngestionAuditEventRecord,
  type IngestionBatchRecord,
  type IngestionJobRecord,
  type SourceDocumentRecord,
} from '@/src/domain/admin/ingestion';
import { computeDetailedIngestionQualityMetrics } from '@/src/domain/admin/ingestionReporting';

const CM_ID = '88888888-8888-8888-8888-888888880231';
const REV_ID = '88888888-8888-8888-8888-888888880232';

function createIngestionWorld() {
  const exam: AdminExamSummary = {
    id: 'a0000000-0000-0000-0000-000000000001',
    slug: 'aissee',
    name: 'AISSEE',
    targetClasses: [6, 9],
    createdAt: '2026-12-10T00:00:00.000Z',
  };
  const subject: AdminSubjectSummary = {
    id: 'subj-1',
    examId: exam.id,
    targetClass: 6,
    slug: 'mathematics',
    name: 'Mathematics',
    displayOrder: 1,
    isActive: true,
    createdAt: '2026-12-10T00:00:00.000Z',
  };
  const section: AdminExamSectionSummary = {
    id: 'sec-1',
    examId: exam.id,
    targetClass: 6,
    subjectId: subject.id,
    slug: 'mathematics',
    name: 'Mathematics',
    displayOrder: 1,
    defaultQuestionCount: 25,
    defaultMarksPerQuestion: 3,
    isActive: true,
    createdAt: '2026-12-10T00:00:00.000Z',
  };

  const batches: IngestionBatchRecord[] = [];
  const docs: SourceDocumentRecord[] = [];
  const jobs: IngestionJobRecord[] = [];
  const drafts: ExtractedQuestionDraftRecord[] = [];

  const authRepo: AdminAuthRepository = {
    async findStaffAccountByExternalSubject(sub) {
      if (sub === 'auth-cm') {
        return {
          id: CM_ID,
          accountType: 'staff',
          accountStatus: 'active',
          displayName: 'Content Manager',
          roles: ['content_manager'],
        };
      }
      if (sub === 'auth-rev') {
        return {
          id: REV_ID,
          accountType: 'staff',
          accountStatus: 'active',
          displayName: 'Reviewer',
          roles: ['reviewer'],
        };
      }
      return null;
    },
  };

  const repo: AdminIngestionRepository = {
    findExamById: async (id) => (id === exam.id ? exam : null),
    findSubjectById: async (id) => (id === subject.id ? subject : null),
    findExamSectionById: async (id) => (id === section.id ? section : null),
    findSourceDocumentsByChecksum: async (sha) => docs.filter((d) => d.sha256Checksum === sha),
    findSourceDocumentById: async (id) => docs.find((d) => d.id === id) ?? null,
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
      const job: IngestionJobRecord = {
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
      };
      jobs.push(job);
      return { batch, sourceDocument: doc, job };
    },
    controlIngestionJob: async (input) => {
      const idx = jobs.findIndex((j) => j.id === input.jobId);
      jobs[idx] = {
        ...jobs[idx]!,
        status: input.action === 'cancel' ? 'CANCELLED' : 'QUEUED',
      };
      return { batch: batches[0]!, job: jobs[idx]! };
    },
    listExtractedDrafts: async () => [...drafts],
    findExtractedDraftById: async (id) => drafts.find((d) => d.id === id) ?? null,
    reviewExtractedDraft: async (input) => {
      const idx = drafts.findIndex((d) => d.id === input.draftId);
      const curr = drafts[idx]!;
      if (input.expectedUpdatedAt && input.expectedUpdatedAt !== curr.updatedAt) {
        throw new AdminConflictError('Stale draft revision conflict');
      }
      const edits = input.edits ?? {};
      drafts[idx] = {
        ...curr,
        questionText:
          typeof edits.questionText === 'string' && edits.questionText.trim()
            ? edits.questionText.trim()
            : curr.questionText,
        options:
          edits.options && typeof edits.options === 'object' && !Array.isArray(edits.options)
            ? (edits.options as Record<string, string>)
            : curr.options,
        suggestedTopicLabel:
          typeof edits.suggestedTopicLabel === 'string'
            ? edits.suggestedTopicLabel.trim() || null
            : edits.suggestedTopicLabel === null
              ? null
              : curr.suggestedTopicLabel,
        reviewStatus: input.nextStatus,
        preparedBy: input.preparedBy,
        submittedBy: input.submittedBy ?? curr.submittedBy ?? null,
        submittedAt: input.submittedAt ?? curr.submittedAt ?? null,
        reviewedBy: input.reviewedBy,
        approvedBy: input.approvedBy,
        approvedAt: input.approvedAt,
        answerKeyVerifiedBy: input.answerKeyVerifiedBy ?? null,
        answerKeyVerifiedAt: input.answerKeyVerifiedAt ?? null,
        validationReconciledAt: input.validationReconciledAt ?? curr.validationReconciledAt ?? null,
        reviewNotes: input.reviewNotes,
        extractionFlags: input.extractionFlags ?? curr.extractionFlags,
        validationErrors: input.validationErrors ?? curr.validationErrors,
      };
      return drafts[idx]!;
    },
    getQualityReport: async (filter) => {
      const filteredDocs = docs.filter((d) => {
        if (filter.batchId && d.batchId !== filter.batchId) return false;
        if (filter.sourceDocumentId && d.id !== filter.sourceDocumentId) return false;
        if (filter.examId && d.examId !== filter.examId) return false;
        if (filter.targetClass && d.targetClass !== filter.targetClass) return false;
        return true;
      });
      const filteredDocIds = new Set(filteredDocs.map((d) => d.id));
      const summary = computeDetailedIngestionQualityMetrics({
        documents: filteredDocs,
        jobs: jobs as unknown as ReadonlyArray<Record<string, unknown>>,
        drafts: drafts.filter((d) => filteredDocIds.has(d.sourceDocumentId)),
        scopedToSingleDocument: Boolean(filter.sourceDocumentId),
      });
      return {
        summary,
        breakdowns: filteredDocs.map((d) => ({
          scopeKey: filter.scope === 'document' ? d.id : d.batchId,
          label: filter.scope === 'document' ? d.originalFilename : (batches[0]?.name ?? 'Batch'),
          batchId: d.batchId,
          sourceDocumentId: filter.scope === 'document' ? d.id : null,
          examId: d.examId,
          examName: d.examName,
          targetClass: d.targetClass,
          reprocessRevision: filter.scope === 'document' ? d.reprocessRevision : null,
          documentCount: 1,
          totalPagesProcessed: d.pageCount ?? 0,
          totalExtractedQuestions: drafts.filter((q) => q.sourceDocumentId === d.id).length,
          draftsWithBlockingErrorsCount: 0,
          humanVerifiedAnswerKeyCount: drafts.filter(
            (q) => q.sourceDocumentId === d.id && Boolean(q.answerKeyVerifiedAt)
          ).length,
          approvedOrPromotedCount: drafts.filter(
            (q) => q.sourceDocumentId === d.id && (q.reviewStatus === 'APPROVED' || q.reviewStatus === 'PROMOTED')
          ).length,
          rejectedCount: drafts.filter(
            (q) => q.sourceDocumentId === d.id && q.reviewStatus === 'REJECTED'
          ).length,
        })),
      };
    },
    listAuditEvents: async (filter) => {
      const baseEvents: IngestionAuditEventRecord[] = [
        {
          eventId: 'crh:audit-1',
          eventSource: 'content_review_history',
          action: 'APPROVED',
          actorUserId: REV_ID,
          actorRole: 'reviewer',
          actorDisplayName: 'Reviewer',
          targetType: 'extracted_question',
          targetId: drafts[0]?.id ?? 'draft-1',
          batchId: batches[0]?.id ?? 'batch-1',
          batchName: batches[0]?.name ?? 'Batch 1',
          sourceDocumentId: docs[0]?.id ?? 'doc-1',
          documentFilename: docs[0]?.originalFilename ?? 'paper.pdf',
          examId: exam.id,
          examName: exam.name,
          targetClass: 6,
          questionNumber: 1,
          sourcePage: 1,
          notes: 'Approved via 4-eyes',
          metadata: { answerKeyVerified: true },
          createdAt: '2026-12-14T06:00:00.000Z',
        },
        {
          eventId: 'aal:dup-audit-1',
          eventSource: 'admin_audit_logs',
          action: 'INGESTION_DRAFT_APPROVED',
          actorUserId: REV_ID,
          actorRole: 'reviewer',
          actorDisplayName: 'Reviewer',
          targetType: 'extracted_question',
          targetId: drafts[0]?.id ?? 'draft-1',
          batchId: batches[0]?.id ?? 'batch-1',
          batchName: batches[0]?.name ?? 'Batch 1',
          sourceDocumentId: docs[0]?.id ?? 'doc-1',
          documentFilename: docs[0]?.originalFilename ?? 'paper.pdf',
          examId: exam.id,
          examName: exam.name,
          targetClass: 6,
          questionNumber: 1,
          sourcePage: 1,
          notes: null,
          metadata: {},
          createdAt: '2026-12-14T06:00:00.000Z',
        },
      ];
      return baseEvents.slice(0, filter.limit);
    },
    promoteApprovedDraftToBank: async (input): Promise<QuestionVersionRecord> => ({
      id: 'qv-1',
      questionId: 'q-1',
      versionNumber: 1,
      examId: exam.id,
      examSlug: 'aissee',
      examName: 'AISSEE',
      targetClass: 6,
      subjectId: input.subjectId,
      subjectName: 'Mathematics',
      sectionId: input.sectionId,
      sectionName: 'Mathematics',
      topicLabel: null,
      difficulty: 'medium',
      questionType: 'single_choice',
      originSource: 'AI_EXTRACTED',
      aiConfidenceScore: 0.9,
      lifecycleStatus: 'draft',
      questionText: 'Prompt',
      options: { A: '1', B: '2', C: '3', D: '4' },
      diagramUrl: null,
      originYear: 2023,
      preparedBy: CM_ID,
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
  };

  const storage: IngestionStoragePort = {
    uploadPrivatePdf: vi.fn(async () => undefined),
    createSignedReadUrl: async (b, p) => `https://signed.local/${b}/${p}`,
  };

  return {
    exam,
    drafts,
    docs,
    repo,
    adminAuthService: new AdminAuthService(authRepo),
    adminIngestionService: new AdminIngestionService(repo, storage),
  };
}

let world = createIngestionWorld();

const userByToken = new Map<string, { id: string; email: string; email_confirmed_at: string }>([
  ['jwt-cm', { id: 'auth-cm', email: 'cm@example.org', email_confirmed_at: '2026-12-10T00:00:00.000Z' }],
  ['jwt-rev', { id: 'auth-rev', email: 'rev@example.org', email_confirmed_at: '2026-12-10T00:00:00.000Z' }],
]);

vi.mock('@/lib/supabaseServer', () => ({
  isSupabaseServerConfigured: () => true,
  isServiceRoleConfigured: () => true,
  createPublicServerSupabaseClient: vi.fn(),
  createPrivilegedServiceRoleClient: vi.fn(),
  createUserScopedSupabaseClient: (token: string) => ({
    auth: {
      getUser: async () => {
        const u = userByToken.get(token);
        if (!u) return { data: { user: null }, error: { message: 'Invalid JWT' } };
        return { data: { user: u }, error: null };
      },
    },
  }),
  extractBearerToken: (h: string | null | undefined) =>
    h?.startsWith('Bearer ') ? h.slice(7).trim() || null : null,
}));

vi.mock('@/src/infrastructure/supabase/adminRepository', () => ({
  createAdminAuthService: () => world.adminAuthService,
  createAdminIngestionService: () => world.adminIngestionService,
}));

describe('Phase 3.0 Admin Ingestion API Routes (TDD)', () => {
  beforeEach(() => {
    world = createIngestionWorld();
  });

  it('enforces auth, CSRF, RBAC, PDF header validation, async job queueing, and four-eyes draft review', async () => {
    const { GET: listBatches, POST: createBatch } = await import(
      '@/app/api/admin/ingestion/batches/route'
    );
    const { POST: controlJob } = await import(
      '@/app/api/admin/ingestion/jobs/[jobId]/route'
    );
    const { POST: reviewDraft } = await import(
      '@/app/api/admin/ingestion/drafts/[draftId]/review/route'
    );

    const unauth = await listBatches(
      new NextRequest('http://localhost:3000/api/admin/ingestion/batches')
    );
    expect(unauth.status).toBe(401);

    const base64Pdf = Buffer.from('%PDF-1.7\n%Valid sample PDF\n%%EOF').toString('base64');
    const bodyPayload = {
      batchName: 'AISSEE 2023 Batch',
      documents: [
        {
          examId: world.exam.id,
          targetClass: 6,
          year: 2023,
          languageCode: 'en',
          originalFilename: 'aissee_2023.pdf',
          mimeType: 'application/pdf',
          contentBase64: base64Pdf,
          officialSource: 'NTA Portal',
          copyrightVerified: true,
        },
      ],
    };

    const csrfRes = await createBatch(
      new NextRequest('http://localhost:3000/api/admin/ingestion/batches', {
        method: 'POST',
        headers: {
          origin: 'https://evil.example',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(bodyPayload),
      })
    );
    expect(csrfRes.status).toBe(403);

    const revRes = await createBatch(
      new NextRequest('http://localhost:3000/api/admin/ingestion/batches', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(bodyPayload),
      })
    );
    expect(revRes.status).toBe(403);

    const okRes = await createBatch(
      new NextRequest('http://localhost:3000/api/admin/ingestion/batches', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(bodyPayload),
      })
    );
    expect(okRes.status).toBe(201);
    const created = await okRes.json();
    expect(created.jobs[0].status).toBe('QUEUED');
    expect(() => assertSafeStudentPayload(created)).not.toThrow();

    const cancelRes = await controlJob(
      new NextRequest(`http://localhost:3000/api/admin/ingestion/jobs/${created.jobs[0].id}`, {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action: 'cancel' }),
      }),
      { params: Promise.resolve({ jobId: created.jobs[0].id }) }
    );
    expect(cancelRes.status).toBe(200);
    expect((await cancelRes.json()).job.status).toBe('CANCELLED');

    world.drafts.push({
      id: 'draft-1',
      batchId: created.batch.id,
      sourceDocumentId: created.documents[0].id,
      ingestionJobId: created.jobs[0].id,
      extractionOrigin: 'AUTO_EXTRACTED',
      sourcePage: 1,
      questionNumber: 1,
      pageImagePath: 'artifacts/doc-1/p1.png',
      bbox: null,
      croppedDiagramPath: null,
      rawExtractionJson: { q: 1 },
      questionText: 'Question 1',
      options: { A: '1', B: '2', C: '3', D: '4' },
      suggestedCorrectOption: 'A',
      suggestedMarks: 3,
      suggestedNegativeMarks: 0,
      suggestedExplanation: 'A is right',
      passageText: null,
      languageCode: 'en',
      suggestedSubjectId: 'subj-1',
      suggestedSectionId: 'sec-1',
      suggestedTopicLabel: 'Numbers',
      suggestedDifficulty: 'easy',
      confidenceScore: 0.9,
      textFingerprint: 'fp-1',
      nearDuplicateCandidateIds: [],
      extractionFlags: [],
      validationErrors: [],
      reviewStatus: 'PENDING',
      preparedBy: CM_ID,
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

    const revApproveRes = await reviewDraft(
      new NextRequest('http://localhost:3000/api/admin/ingestion/drafts/draft-1/review', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          action: 'approve',
          reviewNotes: 'Looks accurate against PDF page',
        }),
      }),
      { params: Promise.resolve({ draftId: 'draft-1' }) }
    );
    expect(revApproveRes.status).toBe(200);
    expect((await revApproveRes.json()).draft.reviewStatus).toBe('APPROVED');
  });

  it('rejects oversized individual files, aggregate batches, and chunked/forged streams with HTTP 413', async () => {
    const { POST: createBatch } = await import('@/app/api/admin/ingestion/batches/route');
    const { AdminPayloadTooLargeError } = await import('@/src/domain/admin');
    const { INGESTION_MAX_PDF_BYTES, INGESTION_MAX_BATCH_PDF_BYTES } = await import(
      '@/src/domain/admin/ingestion'
    );

    expect(new AdminPayloadTooLargeError('too large').name).toBe('AdminPayloadTooLargeError');
    expect(INGESTION_MAX_BATCH_PDF_BYTES).toBeLessThanOrEqual(100 * 1024 * 1024);

    // 1. Pre-parse Content-Length header exceeding aggregate limit -> immediate 413 without pulling body
    let bodyReadCalled = false;
    const hugeStream = new ReadableStream<Uint8Array>(
      {
        pull() {
          bodyReadCalled = true;
          return Promise.resolve();
        },
      },
      new CountQueuingStrategy({ highWaterMark: 0 })
    );
    const contentLengthRes = await createBatch(
      new NextRequest('http://localhost:3000/api/admin/ingestion/batches', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'multipart/form-data; boundary=----testbound',
          'content-length': String(INGESTION_MAX_BATCH_PDF_BYTES + 10 * 1024 * 1024),
        },
        body: hugeStream,
        duplex: 'half',
      } as unknown as ConstructorParameters<typeof NextRequest>[1])
    );
    expect(contentLengthRes.status).toBe(413);
    expect(bodyReadCalled).toBe(false);

    // 2. Chunked stream without Content-Length exceeding aggregate multipart limit -> aborts before full buffer
    let emittedChunks = 0;
    const chunkSize = 2 * 1024 * 1024;
    const chunkedExceedingStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        emittedChunks += 1;
        if (emittedChunks > 80) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(chunkSize));
      },
    });
    const chunkedRes = await createBatch(
      new NextRequest('http://localhost:3000/api/admin/ingestion/batches', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'multipart/form-data; boundary=----chunkbound',
        },
        body: chunkedExceedingStream,
        duplex: 'half',
      } as unknown as ConstructorParameters<typeof NextRequest>[1])
    );
    expect(chunkedRes.status).toBe(413);
    // Aborted promptly once limit crossed rather than reading all 80 chunks (160 MiB)
    expect(emittedChunks).toBeLessThan(65);

    // 3. Individual file > INGESTION_MAX_PDF_BYTES via base64 JSON -> 413 (even though < batch limit)
    const oversizedBuf = Buffer.alloc(INGESTION_MAX_PDF_BYTES + 1, 0x41);
    oversizedBuf.write('%PDF-1.7\n', 0, 'ascii');
    const oversizedJsonRes = await createBatch(
      new NextRequest('http://localhost:3000/api/admin/ingestion/batches', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          batchName: 'Oversized Single JSON PDF',
          documents: [
            {
              examId: world.exam.id,
              targetClass: 6,
              year: 2023,
              languageCode: 'en',
              originalFilename: 'huge.pdf',
              mimeType: 'application/pdf',
              contentBase64: oversizedBuf.toString('base64'),
              officialSource: 'NTA Portal',
              copyrightVerified: true,
            },
          ],
        }),
      })
    );
    expect(oversizedJsonRes.status).toBe(413);

    // 4. Multiple files each <= 50 MiB whose aggregate exceeds 100 MiB via multipart -> 413
    const form = new FormData();
    form.set('batchName', 'Oversized Aggregate Multipart');
    const eachPdf = Buffer.alloc(36 * 1024 * 1024, 0x41);
    eachPdf.write('%PDF-1.7\n', 0, 'ascii');
    const manifest = [1, 2, 3].map((idx) => ({
      examId: world.exam.id,
      targetClass: 6,
      year: 2020 + idx,
      languageCode: 'en',
      originalFilename: `doc-${idx}.pdf`,
      officialSource: 'NTA Portal',
      copyrightVerified: true,
    }));
    form.set('manifest', JSON.stringify(manifest));
    for (let i = 1; i <= 3; i += 1) {
      form.append('files', new File([eachPdf], `doc-${i}.pdf`, { type: 'application/pdf' }));
    }
    const multipartAggregateRes = await createBatch(
      new NextRequest('http://localhost:3000/api/admin/ingestion/batches', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
        },
        body: form,
      })
    );
    expect(multipartAggregateRes.status).toBe(413);
    expect(world.docs).toHaveLength(0);

    // 5. Multipart single file > INGESTION_MAX_PDF_BYTES (even though < batch limit) -> 413
    const singleBigMultipartForm = new FormData();
    singleBigMultipartForm.set('batchName', 'Oversized Single Multipart PDF');
    singleBigMultipartForm.set(
      'manifest',
      JSON.stringify([
        {
          examId: world.exam.id,
          targetClass: 6,
          year: 2024,
          languageCode: 'en',
          originalFilename: 'huge-single.pdf',
          officialSource: 'NTA Portal',
          copyrightVerified: true,
        },
      ])
    );
    singleBigMultipartForm.append(
      'files',
      new File([oversizedBuf], 'huge-single.pdf', { type: 'application/pdf' })
    );
    const singleMultipartRes = await createBatch(
      new NextRequest('http://localhost:3000/api/admin/ingestion/batches', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
        },
        body: singleBigMultipartForm,
      })
    );
    expect(singleMultipartRes.status).toBe(413);

    // 6. Forged small Content-Length header on oversized stream cannot bypass streaming limit -> 413
    let forgedChunks = 0;
    const forgedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        forgedChunks += 1;
        if (forgedChunks > 80) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(chunkSize));
      },
    });
    const forgedHeaderRes = await createBatch(
      new NextRequest('http://localhost:3000/api/admin/ingestion/batches', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'multipart/form-data; boundary=----forgedbound',
          'content-length': '128',
        },
        body: forgedStream,
        duplex: 'half',
      } as unknown as ConstructorParameters<typeof NextRequest>[1])
    );
    expect(forgedHeaderRes.status).toBe(413);
    expect(forgedChunks).toBeLessThan(65);
    expect(world.docs).toHaveLength(0);
  }, 15_000);

  it('keeps extracted drafts with blocking validation errors visible in human review queue while rejecting approval and promotion until fixed', async () => {
    const { GET: listDrafts } = await import('@/app/api/admin/ingestion/drafts/route');
    const { PATCH: patchDraft } = await import(
      '@/app/api/admin/ingestion/drafts/[draftId]/route'
    );
    const { POST: reviewDraft } = await import(
      '@/app/api/admin/ingestion/drafts/[draftId]/review/route'
    );
    const { InvalidAdminInputError } = await import('@/src/domain/admin');

    world.docs.push({
      id: 'doc-blocked',
      batchId: 'batch-1',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE',
      targetClass: 6,
      year: 2024,
      languageCode: 'en',
      historicalPaperId: null,
      originalFilename: 'blocked.pdf',
      storageBucket: 'exam-source-pdfs',
      storageObjectPath: 'doc-blocked/blocked.pdf',
      mimeType: 'application/pdf',
      fileSizeBytes: 120,
      sha256Checksum: 'a'.repeat(64),
      reprocessRevision: 1,
      pageCount: 1,
      pdfKind: 'MIXED',
      officialSource: 'NTA',
      officialSourceUrl: null,
      copyrightVerified: true,
      rightsNotes: null,
      duplicateResolution: 'UNIQUE',
      uploadedBy: CM_ID,
      createdAt: '2026-12-14T05:00:00.000Z',
      updatedAt: '2026-12-14T05:00:00.000Z',
    });

    world.drafts.push({
      id: 'draft-blocked-1',
      batchId: 'batch-1',
      sourceDocumentId: 'doc-blocked',
      ingestionJobId: 'job-1',
      extractionOrigin: 'AUTO_EXTRACTED',
      sourcePage: 1,
      questionNumber: 1,
      pageImagePath: 'doc-blocked/pages/page-1.png',
      bbox: null,
      croppedDiagramPath: null,
      rawExtractionJson: { q: 1 },
      questionText: 'Compute $\\frac{1}{2$',
      options: { A: '1', B: '2', C: '3', D: '4' },
      suggestedCorrectOption: 'A',
      suggestedMarks: 3,
      suggestedNegativeMarks: 0,
      suggestedExplanation: null,
      passageText: null,
      languageCode: 'en',
      suggestedSubjectId: null,
      suggestedSectionId: null,
      suggestedTopicLabel: null,
      suggestedDifficulty: 'medium',
      confidenceScore: 0.75,
      textFingerprint: 'fp-blocked',
      nearDuplicateCandidateIds: [],
      extractionFlags: ['INVALID_LATEX'],
      validationErrors: [
        {
          code: 'UNBALANCED_LATEX_BRACES',
          severity: 'error',
          field: 'question_text',
          message: 'Unbalanced braces inside math expression.',
        },
      ],
      reviewStatus: 'PENDING',
      preparedBy: CM_ID,
      reviewedBy: null,
      approvedBy: null,
      reviewNotes: null,
      reviewedAt: null,
      approvedAt: null,
      promotedQuestionId: null,
      promotedQuestionVersionId: null,
      createdAt: '2026-12-14T05:00:00.000Z',
      updatedAt: '2026-12-14T05:00:00.000Z',
    });

    // Remains visible in the human review queue
    const queueRes = await listDrafts(
      new NextRequest('http://localhost:3000/api/admin/ingestion/drafts', {
        headers: { cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev` },
      })
    );
    expect(queueRes.status).toBe(200);
    const queueBody = await queueRes.json();
    expect(queueBody.items.some((entry: { draft: { id: string } }) => entry.draft.id === 'draft-blocked-1')).toBe(
      true
    );

    // Reviewer cannot approve while blocking validation errors remain
    const approveRes = await reviewDraft(
      new NextRequest('http://localhost:3000/api/admin/ingestion/drafts/draft-blocked-1/review', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          action: 'approve',
          reviewNotes: 'Trying to approve broken math',
        }),
      }),
      { params: Promise.resolve({ draftId: 'draft-blocked-1' }) }
    );
    expect(approveRes.status).toBe(400);

    // Service promoteApprovedDraft also rejects promotion cleanly even if pre-approved in DB
    world.drafts[0] = {
      ...world.drafts[0]!,
      reviewStatus: 'APPROVED',
      approvedBy: REV_ID,
      approvedAt: '2026-12-14T05:05:00.000Z',
    };
    await expect(
      world.adminIngestionService.promoteApprovedDraft(
        {
          id: REV_ID,
          accountType: 'staff',
          email: 'reviewer@example.com',
          displayName: 'Reviewer',
          accountStatus: 'active',
          roles: ['reviewer'],
        },
        {
          draftId: 'draft-blocked-1',
          subjectId: 'subj-1',
          sectionId: 'sec-1',
        }
      )
    ).rejects.toThrow(InvalidAdminInputError);

    // Unrelated edit to topic does NOT clear broken math or allow approval
    world.drafts[0] = {
      ...world.drafts[0]!,
      reviewStatus: 'PENDING',
      approvedBy: null,
      approvedAt: null,
    };
    const unrelatedEditRes = await patchDraft(
      new NextRequest('http://localhost:3000/api/admin/ingestion/drafts/draft-blocked-1', {
        method: 'PATCH',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          suggestedTopicLabel: 'Fractions',
          reviewNotes: 'Added topic tag only',
        }),
      }),
      { params: Promise.resolve({ draftId: 'draft-blocked-1' }) }
    );
    expect(unrelatedEditRes.status).toBe(200);
    expect((await unrelatedEditRes.json()).draft.reviewStatus).toBe('EDITED');

    const approveAfterUnrelatedRes = await reviewDraft(
      new NextRequest('http://localhost:3000/api/admin/ingestion/drafts/draft-blocked-1/review', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action: 'approve', reviewNotes: 'Approve after topic change' }),
      }),
      { params: Promise.resolve({ draftId: 'draft-blocked-1' }) }
    );
    expect(approveAfterUnrelatedRes.status).toBe(400);

    // Fixing the actual malformed math refreshes validation and allows approval
    const fixMathRes = await patchDraft(
      new NextRequest('http://localhost:3000/api/admin/ingestion/drafts/draft-blocked-1', {
        method: 'PATCH',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          questionText: 'Compute $\\frac{1}{2}$ + $\\left(\\frac{1}{4}\\right)$',
          reviewNotes: 'Fixed LaTeX brace',
        }),
      }),
      { params: Promise.resolve({ draftId: 'draft-blocked-1' }) }
    );
    expect(fixMathRes.status).toBe(200);
    const fixedBody = await fixMathRes.json();
    expect(fixedBody.draft.validationErrors).toEqual([]);

    // Reading the draft directly from the repository confirms persisted validation state was updated
    const persistedAfterFix = world.drafts.find((d) => d.id === 'draft-blocked-1');
    expect(persistedAfterFix?.validationErrors).toEqual([]);
    expect(persistedAfterFix?.extractionFlags).toEqual([]);

    // Client-supplied validation metadata cannot bypass server recomputation
    world.drafts[0] = {
      ...world.drafts[0]!,
      reviewStatus: 'PENDING',
      questionText: 'Broken $\\frac{1}{2$',
      extractionFlags: ['INVALID_LATEX'],
      validationErrors: [
        { code: 'UNBALANCED_LATEX_BRACES', severity: 'error', message: 'Broken brace' },
      ],
    };
    await world.adminIngestionService.reviewDraft(
      {
        id: CM_ID,
        accountType: 'staff',
        email: 'cm@example.com',
        displayName: 'CM',
        accountStatus: 'active',
        roles: ['content_manager'],
      },
      {
        draftId: 'draft-blocked-1',
        action: 'edit',
        edits: {
          suggestedTopicLabel: 'Algebra',
          validationErrors: [],
          extractionFlags: [],
        },
        reviewNotes: 'Forged validation override attempt',
      }
    );
    const persistedAfterForgery = world.drafts.find((d) => d.id === 'draft-blocked-1');
    expect(persistedAfterForgery?.extractionFlags).toContain('INVALID_LATEX');
    expect(
      persistedAfterForgery?.validationErrors.some(
        (e) => (e as { severity?: string }).severity === 'error'
      )
    ).toBe(true);

    // Fix malformed math again cleanly before final four-eyes approval assertion
    await patchDraft(
      new NextRequest('http://localhost:3000/api/admin/ingestion/drafts/draft-blocked-1', {
        method: 'PATCH',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          questionText: 'Compute $\\frac{1}{2}$ + $\\left(\\frac{1}{4}\\right)$',
          reviewNotes: 'Restored valid LaTeX',
        }),
      }),
      { params: Promise.resolve({ draftId: 'draft-blocked-1' }) }
    );

    const approveAfterFixRes = await reviewDraft(
      new NextRequest('http://localhost:3000/api/admin/ingestion/drafts/draft-blocked-1/review', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action: 'approve', reviewNotes: 'Verified fixed LaTeX' }),
      }),
      { params: Promise.resolve({ draftId: 'draft-blocked-1' }) }
    );
    expect(approveAfterFixRes.status).toBe(200);
    expect((await approveAfterFixRes.json()).draft.reviewStatus).toBe('APPROVED');

    // Safeguard #4: stale expectedUpdatedAt on PATCH returns HTTP 409 Conflict without mutating draft
    const stalePatchRes = await patchDraft(
      new NextRequest('http://localhost:3000/api/admin/ingestion/drafts/draft-blocked-1', {
        method: 'PATCH',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          expectedUpdatedAt: '1999-01-01T00:00:00.000Z',
          questionText: 'Should be rejected due to stale updatedAt',
          reviewNotes: 'Stale conflict test',
        }),
      }),
      { params: Promise.resolve({ draftId: 'draft-blocked-1' }) }
    );
    expect(stalePatchRes.status).toBe(409);
  });

  it('serves Phase 4.1.2 quality report, CSV export, and audit timeline with no-store, validation, and leak protection', async () => {
    const { GET: getQualityReport } = await import(
      '@/app/api/admin/ingestion/quality-report/route'
    );
    const { GET: exportQualityCsv } = await import(
      '@/app/api/admin/ingestion/quality-report/export/route'
    );
    const { GET: getAuditHistory } = await import(
      '@/app/api/admin/ingestion/audit-history/route'
    );
    const { assertSafeIngestionReportPayload } = await import(
      '@/src/application/dto/serverAssertions'
    );

    // Unauthenticated rejected (401)
    const anonReport = await getQualityReport(
      new NextRequest('http://localhost:3000/api/admin/ingestion/quality-report')
    );
    expect(anonReport.status).toBe(401);

    const anonCsv = await exportQualityCsv(
      new NextRequest('http://localhost:3000/api/admin/ingestion/quality-report/export')
    );
    expect(anonCsv.status).toBe(401);

    // Invalid query filter rejected (400)
    const badScope = await getQualityReport(
      new NextRequest('http://localhost:3000/api/admin/ingestion/quality-report?scope=invalid', {
        headers: { cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev` },
      })
    );
    expect(badScope.status).toBe(400);

    // Valid quality report returns summary + no-store + passes leak check
    const reportRes = await getQualityReport(
      new NextRequest('http://localhost:3000/api/admin/ingestion/quality-report?scope=exam&targetClass=6', {
        headers: { cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev` },
      })
    );
    expect(reportRes.status).toBe(200);
    expect(reportRes.headers.get('cache-control')).toBe('no-store');
    const reportBody = await reportRes.json();
    expect(reportBody.summary.duplicateMetricsStatus).toBe('CANDIDATES_ONLY');
    expect(() => assertSafeIngestionReportPayload(reportBody)).not.toThrow();

    // CSV export serves safe attachment headers & formula-neutralized CSV
    const csvRes = await exportQualityCsv(
      new NextRequest('http://localhost:3000/api/admin/ingestion/quality-report/export?scope=batch', {
        headers: { cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm` },
      })
    );
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('cache-control')).toBe('no-store');
    expect(csvRes.headers.get('content-type')).toContain('text/csv');
    expect(csvRes.headers.get('content-disposition')).toContain('ingestion-quality-batch-');
    const csvText = await csvRes.text();
    expect(csvText).toContain('human_verified_answer_keys');
    expect(csvText).not.toContain('signedPageImageUrl');

    // Audit timeline deduplicates dual-table APPROVED event & enforces no-store
    const auditRes = await getAuditHistory(
      new NextRequest('http://localhost:3000/api/admin/ingestion/audit-history?limit=10', {
        headers: { cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev` },
      })
    );
    expect(auditRes.status).toBe(200);
    expect(auditRes.headers.get('cache-control')).toBe('no-store');
    const auditBody = await auditRes.json();
    expect(auditBody.items).toHaveLength(1);
    expect(auditBody.items[0].eventId).toBe('crh:audit-1');
    expect(() => assertSafeIngestionReportPayload(auditBody)).not.toThrow();

    // Audit pagination rejects limit > 100 from public API (400), while limit=100 paginates cleanly across 105 events
    const overLimitAudit = await getAuditHistory(
      new NextRequest('http://localhost:3000/api/admin/ingestion/audit-history?limit=101', {
        headers: { cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev` },
      })
    );
    expect(overLimitAudit.status).toBe(400);

    const pagedDataset = Array.from({ length: 105 }, (_, i) => ({
      eventId: `crh:00000000-0000-0000-0000-000000001${String(i).padStart(3, '0')}`,
      eventSource: 'content_review_history' as const,
      action: 'EDITED',
      actorUserId: CM_ID,
      actorRole: 'content_manager',
      actorDisplayName: 'CM',
      targetType: 'extracted_question',
      targetId: 'draft-1',
      batchId: 'batch-1',
      batchName: 'Batch 1',
      sourceDocumentId: 'doc-1',
      documentFilename: 'paper.pdf',
      examId: world.exam.id,
      examName: 'AISSEE',
      targetClass: 6 as const,
      questionNumber: 1,
      sourcePage: 1,
      notes: `Event ${i}`,
      metadata: {},
      createdAt: `2026-12-14T08:00:00.${String(999999 - i).padStart(6, '0')}Z`,
    }));
    world.repo.listAuditEvents = async (filter) => {
      const slice = pagedDataset.filter((ev) => {
        if (!filter.cursorCreatedAt || !filter.cursorId) return true;
        return (
          ev.createdAt < filter.cursorCreatedAt ||
          (ev.createdAt === filter.cursorCreatedAt && ev.eventId > filter.cursorId)
        );
      });
      return slice.slice(0, filter.limit);
    };

    const p1Res = await getAuditHistory(
      new NextRequest('http://localhost:3000/api/admin/ingestion/audit-history?limit=100', {
        headers: { cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev` },
      })
    );
    expect(p1Res.status).toBe(200);
    const p1Body = await p1Res.json();
    expect(p1Body.items).toHaveLength(100);
    expect(p1Body.hasMore).toBe(true);
    expect(p1Body.nextCursor).toBeTruthy();

    const p2Res = await getAuditHistory(
      new NextRequest(
        `http://localhost:3000/api/admin/ingestion/audit-history?limit=100&cursor=${encodeURIComponent(p1Body.nextCursor)}`,
        { headers: { cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev` } }
      )
    );
    expect(p2Res.status).toBe(200);
    const p2Body = await p2Res.json();
    expect(p2Body.items).toHaveLength(5);
    expect(p2Body.hasMore).toBe(false);
    expect(p2Body.nextCursor).toBeNull();
  });
});
