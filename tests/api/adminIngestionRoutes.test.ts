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
import type {
  AdminExamSectionSummary,
  AdminExamSummary,
  AdminSubjectSummary,
  QuestionVersionRecord,
} from '@/src/domain/admin';
import type {
  ExtractedQuestionDraftRecord,
  IngestionBatchRecord,
  IngestionJobRecord,
  SourceDocumentRecord,
} from '@/src/domain/admin/ingestion';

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
      drafts[idx] = {
        ...drafts[idx]!,
        reviewStatus: input.nextStatus,
        preparedBy: input.preparedBy,
        reviewedBy: input.reviewedBy,
        approvedBy: input.approvedBy,
        approvedAt: input.approvedAt,
        reviewNotes: input.reviewNotes,
      };
      return drafts[idx]!;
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
});
