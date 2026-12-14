import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

import {
  AdminAuthRequiredError,
  AdminForbiddenError,
  AdminNotFoundError,
  FourEyesViolationError,
  type AdminPrincipal,
} from '@/src/domain/admin';
import { assertSafeCoverageReportPayload } from '@/src/application/dto/serverAssertions';

const mockState: {
  principal: AdminPrincipal | null;
  forbiddenError: Error | null;
} = {
  principal: null,
  forbiddenError: null,
};

const mockCoverageService = {
  getCoverageMatrix: vi.fn(),
  exportCoverageCsv: vi.fn(),
  getPaperReadinessDetail: vi.fn(),
  setDocumentExpectedQuestionCount: vi.fn(),
  verifyDraftClassification: vi.fn(),
};

vi.mock('@/lib/adminAuthServer', async () => {
  const actual = await vi.importActual<typeof import('@/lib/adminAuthServer')>(
    '@/lib/adminAuthServer'
  );
  return {
    ...actual,
    authenticateAdminRequest: vi.fn(async () => {
      if (!mockState.principal) throw new AdminAuthRequiredError();
      if (mockState.forbiddenError) throw mockState.forbiddenError;
      return mockState.principal;
    }),
  };
});

vi.mock('@/src/infrastructure/supabase/adminRepository', () => ({
  createAdminCoverageService: () => mockCoverageService,
}));

const ADMIN: AdminPrincipal = {
  id: 'admin-1',
  accountType: 'staff',
  accountStatus: 'active',
  displayName: 'Lead Admin',
  email: 'admin@example.org',
  roles: ['admin'],
};

describe('Phase 4.2 Admin Coverage & Readiness API Routes (Red -> Green TDD)', () => {
  const origAppOrigin = process.env.APP_ORIGIN;

  beforeEach(() => {
    vi.clearAllMocks();
    mockState.principal = ADMIN;
    mockState.forbiddenError = null;
    process.env.APP_ORIGIN = 'http://localhost:3000';
  });

  afterEach(() => {
    if (origAppOrigin === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = origAppOrigin;
  });

  it('enforces auth, RBAC, filter validation, no-store headers, and zero answer-key leakage on GET /api/admin/coverage', async () => {
    const { GET } = await import('@/app/api/admin/coverage/route');

    mockState.principal = null;
    const unauthRes = await GET(new NextRequest('http://localhost:3000/api/admin/coverage'));
    expect(unauthRes.status).toBe(401);

    mockState.principal = ADMIN;
    mockState.forbiddenError = new AdminForbiddenError('Forbidden');
    const forbiddenRes = await GET(new NextRequest('http://localhost:3000/api/admin/coverage'));
    expect(forbiddenRes.status).toBe(403);

    mockState.forbiddenError = null;
    const badFilterRes = await GET(
      new NextRequest('http://localhost:3000/api/admin/coverage?targetClass=8')
    );
    expect(badFilterRes.status).toBe(400);

    const payload = {
      principal: {
        id: ADMIN.id,
        displayName: ADMIN.displayName,
        email: ADMIN.email,
        accountType: 'staff',
        accountStatus: 'active',
        roles: ['admin'],
      },
      filters: {
        examId: null,
        targetClass: 6,
        year: null,
        yearFrom: 2020,
        yearTo: 2024,
        pdfKind: 'SCANNED',
        ingestionStatus: null,
        readinessStatus: 'BLOCKED',
        searchQuery: null,
        sortBy: 'readiness_asc',
      },
      overview: {
        documents: {
          totalSourceDocuments: 0,
          ingestedDocuments: 0,
          failedDocuments: 0,
          documentsAwaitingReview: 0,
          documentsWithValidationFailures: 0,
          pdfKindDistribution: { DIGITAL: 0, SCANNED: 0, MIXED: 0, UNKNOWN: 0 },
        },
        questions: {
          extractedQuestions: 0,
          expectedQuestions: { state: 'UNMEASURED', value: null },
          missingQuestions: { state: 'UNMEASURED', value: null },
          nearDuplicateCandidates: 0,
          confirmedDuplicates: { state: 'UNMEASURED', value: null },
          unresolvedExtractionIssues: 0,
          questionsAwaitingReview: 0,
          approvedQuestions: 0,
          rejectedQuestions: 0,
        },
        verification: {
          answerKeysVerified: 0,
          answerKeysAwaitingVerification: 0,
          answerKeyDiscrepancies: 0,
          subjectClassificationVerified: 0,
          topicClassificationVerified: 0,
          unresolvedClassificationIssues: 0,
        },
        readiness: {
          totalTrackedPapers: 0,
          papersNotIngested: 0,
          unlinkedIngestedDocuments: 0,
          papersAwaitingFirstReview: 0,
          papersAwaitingSecondReview: 0,
          papersApproved: 0,
          papersRejected: 0,
          papersBlocked: 0,
          papersEligibleForHistoricalPlayback: 0,
          questionsEligibleForMockGeneration: 0,
        },
      },
      yearGaps: { inspectedRange: { yearFrom: 2020, yearTo: 2024 }, yearsWithNoPapers: [2020], byYear: [] },
      items: [],
      pagination: { page: 1, pageSize: 25, totalItems: 0, totalPages: 1, hasNextPage: false, hasPreviousPage: false },
      generatedAt: '2026-12-14T10:00:00.000Z',
    };
    mockCoverageService.getCoverageMatrix.mockResolvedValueOnce(payload);

    const okRes = await GET(
      new NextRequest(
        'http://localhost:3000/api/admin/coverage?targetClass=6&yearFrom=2020&yearTo=2024&pdfKind=SCANNED&readinessStatus=BLOCKED&sortBy=readiness_asc'
      )
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('cache-control')).toBe('no-store');
    const body = await okRes.json();
    expect(() => assertSafeCoverageReportPayload(body)).not.toThrow();
    expect(mockCoverageService.getCoverageMatrix).toHaveBeenCalledWith(
      ADMIN,
      expect.objectContaining({
        targetClass: 6,
        yearFrom: 2020,
        yearTo: 2024,
        pdfKind: 'SCANNED',
        readinessStatus: 'BLOCKED',
        sortBy: 'readiness_asc',
      })
    );
  });

  it('exports formula-safe CSV on GET /api/admin/coverage/export with strict security headers', async () => {
    const { GET } = await import('@/app/api/admin/coverage/export/route');
    mockCoverageService.exportCoverageCsv.mockResolvedValueOnce({
      filename: 'content-coverage-readiness-2026-12-14.csv',
      csv: 'row_key,title\r\npaper:1,AISSEE 2024\r\n',
    });

    const res = await GET(new NextRequest('http://localhost:3000/api/admin/coverage/export?targetClass=6'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toContain('AISSEE 2024');
  });

  it('handles GET /api/admin/coverage/papers/[paperId] including 404 not found', async () => {
    const { GET } = await import('@/app/api/admin/coverage/papers/[paperId]/route');
    mockCoverageService.getPaperReadinessDetail.mockRejectedValueOnce(new AdminNotFoundError());

    const notFoundRes = await GET(
      new NextRequest('http://localhost:3000/api/admin/coverage/papers/missing-id'),
      { params: Promise.resolve({ paperId: 'missing-id' }) }
    );
    expect(notFoundRes.status).toBe(404);
  });

  it('enforces CSRF, RBAC, and four-eyes errors on expected-questions and verify-classification mutations', async () => {
    const { PATCH } = await import(
      '@/app/api/admin/ingestion/documents/[documentId]/expected-questions/route'
    );
    const { POST } = await import(
      '@/app/api/admin/ingestion/drafts/[draftId]/verify-classification/route'
    );

    const crossOriginPatch = await PATCH(
      new NextRequest('http://localhost:3000/api/admin/ingestion/documents/doc-1/expected-questions', {
        method: 'PATCH',
        headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
        body: JSON.stringify({ expectedQuestionCount: 125 }),
      }),
      { params: Promise.resolve({ documentId: 'doc-1' }) }
    );
    expect(crossOriginPatch.status).toBe(403);

    mockCoverageService.setDocumentExpectedQuestionCount.mockResolvedValueOnce({
      sourceDocumentId: 'doc-1',
      expectedQuestionCount: 125,
      sourcePdfCompared: true,
      attestedBy: ADMIN.id,
      attestedAt: '2026-12-14T10:00:00.000Z',
      verifiedAt: '2026-12-14T10:00:00.000Z',
    });
    const missingAttestPatch = await PATCH(
      new NextRequest('http://localhost:3000/api/admin/ingestion/documents/doc-1/expected-questions', {
        method: 'PATCH',
        headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
        body: JSON.stringify({ expectedQuestionCount: 125 }),
      }),
      { params: Promise.resolve({ documentId: 'doc-1' }) }
    );
    expect(missingAttestPatch.status).toBe(400);

    const okPatch = await PATCH(
      new NextRequest('http://localhost:3000/api/admin/ingestion/documents/doc-1/expected-questions', {
        method: 'PATCH',
        headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
        body: JSON.stringify({ expectedQuestionCount: 125, sourcePdfCompared: true }),
      }),
      { params: Promise.resolve({ documentId: 'doc-1' }) }
    );
    expect(okPatch.status).toBe(200);

    mockCoverageService.verifyDraftClassification.mockRejectedValueOnce(new FourEyesViolationError());
    const fourEyesRes = await POST(
      new NextRequest(
        'http://localhost:3000/api/admin/ingestion/drafts/draft-1/verify-classification',
        {
          method: 'POST',
          headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
          body: JSON.stringify({
            subjectId: 'subj-1',
            sectionId: 'sec-1',
            topicLabel: 'Fractions',
          }),
        }
      ),
      { params: Promise.resolve({ draftId: 'draft-1' }) }
    );
    expect(fourEyesRes.status).toBe(403);
  });
});
