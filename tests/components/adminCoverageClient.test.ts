import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  AdminContentCoverageMatrixDto,
  AdminPaperReadinessDetailDto,
  AdminPrincipalDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children: React.ReactNode;
  }) => React.createElement('a', { href, ...props }, children),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
  }),
}));

const staffPrincipal: AdminPrincipalDto = {
  id: 'admin-1',
  displayName: 'Lead Admin',
  email: 'admin@example.org',
  accountType: 'staff',
  accountStatus: 'active',
  roles: ['admin'],
};

const taxonomy: AdminTaxonomyOverviewDto = {
  principal: staffPrincipal,
  exams: [
    {
      id: 'exam-aissee',
      slug: 'aissee',
      name: 'AISSEE',
      targetClasses: [6, 9],
      createdAt: '2026-12-10T00:00:00.000Z',
    },
  ],
  subjects: [],
  sections: [],
};

function makeSampleCoverage(): AdminContentCoverageMatrixDto {
  return {
    principal: staffPrincipal,
    filters: {
      examId: null,
      targetClass: null,
      year: null,
      yearFrom: 2022,
      yearTo: 2024,
      pdfKind: null,
      ingestionStatus: null,
      readinessStatus: null,
      searchQuery: null,
      sortBy: 'year_desc',
    },
    overview: {
      documents: {
        totalSourceDocuments: 2,
        ingestedDocuments: 2,
        failedDocuments: 0,
        documentsAwaitingReview: 1,
        documentsWithValidationFailures: 1,
        pdfKindDistribution: { DIGITAL: 1, SCANNED: 1, MIXED: 0, UNKNOWN: 0 },
      },
      questions: {
        extractedQuestions: 165,
        expectedQuestions: { state: 'UNMEASURED', value: null, reason: 'PARTIAL_EXPECTED_COUNTS_UNVERIFIED' },
        missingQuestions: { state: 'UNMEASURED', value: null, reason: 'PARTIAL_EXPECTED_COUNTS_UNVERIFIED' },
        nearDuplicateCandidates: 4,
        confirmedDuplicates: { state: 'UNMEASURED', value: null, reason: 'CANDIDATES_ONLY_UNRESOLVED' },
        unresolvedExtractionIssues: 3,
        questionsAwaitingReview: 40,
        approvedQuestions: 125,
        rejectedQuestions: 0,
      },
      verification: {
        answerKeysVerified: 125,
        answerKeysAwaitingVerification: 40,
        answerKeyDiscrepancies: 1,
        subjectClassificationVerified: 125,
        topicClassificationVerified: 125,
        unresolvedClassificationIssues: 40,
      },
      readiness: {
        totalTrackedPapers: 2,
        papersNotIngested: 0,
        unlinkedIngestedDocuments: 1,
        papersAwaitingFirstReview: 0,
        papersAwaitingSecondReview: 1,
        papersApproved: 1,
        papersRejected: 0,
        papersBlocked: 1,
        papersEligibleForHistoricalPlayback: 1,
        questionsEligibleForMockGeneration: 100,
      },
    },
    yearGaps: {
      inspectedRange: { yearFrom: 2022, yearTo: 2024 },
      yearsWithNoPapers: [2023],
      byYear: [
        {
          year: 2024,
          paperCount: 1,
          ingestedCount: 1,
          readyHistoricalCount: 1,
          blockedCount: 0,
          pendingReviewCount: 0,
          mockEligibleQuestions: 100,
          status: 'READY',
        },
        {
          year: 2023,
          paperCount: 0,
          ingestedCount: 0,
          readyHistoricalCount: 0,
          blockedCount: 0,
          pendingReviewCount: 0,
          mockEligibleQuestions: 0,
          status: 'NO_PAPER',
        },
        {
          year: 2022,
          paperCount: 1,
          ingestedCount: 1,
          readyHistoricalCount: 0,
          blockedCount: 1,
          pendingReviewCount: 0,
          mockEligibleQuestions: 0,
          status: 'BLOCKED',
        },
      ],
    },
    items: [
      {
        rowKey: 'paper:p-1',
        targetType: 'test_paper',
        paperId: 'p-1',
        sourceDocumentId: 'doc-1',
        batchId: 'b-1',
        examId: 'exam-aissee',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        year: 2024,
        sessionLabel: 'Main',
        paperSetCode: 'A',
        title: 'AISSEE 2024 Class 6 Official Paper',
        paperOrigin: 'HISTORICAL_OFFICIAL',
        originProvenanceType: 'OFFICIAL_ARCHIVE',
        officialSource: 'NTA',
        paperLifecycleStatus: 'published',
        isPublished: true,
        isStudentVisible: true,
        linkedSourceDocumentsCount: 1,
        pdfKind: 'DIGITAL',
        sourceFilename: 'aissee-2024.pdf',
        sha256Checksum: 'a'.repeat(64),
        ingestionStatus: 'EXTRACTED',
        copyrightVerified: true,
        updatedAt: '2026-12-10T00:00:00.000Z',
        metrics: {
          expectedQuestions: { state: 'MEASURED', value: 125 },
          extractedQuestions: 125,
          missingQuestions: { state: 'MEASURED', value: 0 },
          linkedQuestions: 125,
          approvedOrPromotedQuestions: 125,
          awaitingReviewQuestions: 0,
          rejectedQuestions: 0,
          unresolvedExtractionIssues: 0,
          answerKeysVerified: 125,
          answerKeysAwaiting: 0,
          answerKeyDiscrepancies: 0,
          subjectVerifiedCount: 125,
          topicVerifiedCount: 125,
          unresolvedClassificationIssues: 0,
          nearDuplicateCandidates: 0,
          confirmedDuplicates: { state: 'UNMEASURED', value: null, reason: 'CANDIDATES_ONLY_UNRESOLVED' },
        },
        gates: {
          sourceDocumentValidation: { status: 'PASSED', reason: null, message: 'OK' },
          extractionCompleteness: { status: 'PASSED', reason: null, message: 'OK' },
          extractionValidationIssues: { status: 'PASSED', reason: null, message: 'OK' },
          answerKeyVerification: { status: 'PASSED', reason: null, message: 'OK' },
          classificationVerification: { status: 'PASSED', reason: null, message: 'OK' },
          humanReview: { status: 'PASSED', reason: null, message: 'OK' },
          independentSecondReview: { status: 'PASSED', reason: null, message: 'OK' },
          copyrightClearance: { status: 'PASSED', reason: null, message: 'OK' },
          publicationLifecycle: { status: 'PASSED', reason: null, message: 'OK' },
        },
        historicalPlayback: {
          status: 'READY',
          isReady: true,
          blockerCodes: [],
          blockers: [],
        },
        mockGeneration: {
          status: 'ELIGIBLE_PARTIAL',
          eligibleCount: 100,
          ineligibleCount: 25,
          reasons: ['QUESTIONS_MARKED_MOCK_INELIGIBLE'],
        },
      },
    ],
    pagination: {
      page: 1,
      pageSize: 25,
      totalItems: 1,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    },
    generatedAt: '2026-12-14T10:00:00.000Z',
  };
}

describe('Phase 4.2 AdminCoverageClient UI (Red -> Green TDD)', () => {
  it('renders coverage overview, UNMEASURED markers, year gaps, matrix rows, and drill-down without answer keys', async () => {
    const { default: AdminCoverageClient } = await import(
      '@/components/admin/AdminCoverageClient'
    );
    const coverage = makeSampleCoverage();
    const detail: AdminPaperReadinessDetailDto = {
      principal: staffPrincipal,
      targetType: 'test_paper',
      readiness: coverage.items[0]!,
      sourceDocuments: [
        {
          id: 'doc-1',
          batchId: 'b-1',
          originalFilename: 'aissee-2024.pdf',
          pdfKind: 'DIGITAL',
          pageCount: 24,
          expectedQuestionCount: 125,
          expectedQuestionCountVerifiedAt: '2026-12-10T00:00:00.000Z',
          expectedQuestionCountPdfCompared: true,
          expectedQuestionCountAttestedBy: 'admin-1',
          expectedQuestionCountAttestedAt: '2026-12-10T00:00:00.000Z',
          sha256Checksum: 'a'.repeat(64),
          reprocessRevision: 1,
          copyrightVerified: true,
          officialSource: 'NTA',
          ingestionStatus: 'EXTRACTED',
          createdAt: '2026-12-10T00:00:00.000Z',
        },
      ],
      questions: [
        {
          questionId: 'q-1',
          questionNumber: 1,
          questionVersionId: 'qv-1',
          versionNumber: 1,
          sectionName: 'Mathematics',
          subjectId: 's-1',
          topicLabel: 'Fractions',
          lifecycleStatus: 'published',
          isMockEligible: true,
          hasCurrentAnswerKey: true,
          fourEyesSatisfied: true,
        },
      ],
      reviewHistory: [],
      generatedAt: '2026-12-14T10:00:00.000Z',
    };

    const html = renderToStaticMarkup(
      React.createElement(AdminCoverageClient, {
        initialCoverage: coverage,
        initialDetail: detail,
        taxonomy,
      })
    );

    expect(html).toContain('Content Coverage &amp; Readiness');
    expect(html).toContain('UNMEASURED');
    expect(html).toContain('PDF Attested');
    expect(html).toContain('Compared with source PDF');
    expect(html).toContain('AISSEE 2024 Class 6 Official Paper');
    expect(html).toContain('2023');
    expect(html).toContain('NO_PAPER');
    expect(html).toContain('100');
    expect(html).toContain('ELIGIBLE_PARTIAL');
    expect(html).toContain('/api/admin/coverage/export');
    expect(html).not.toContain('correct_option');
    expect(html).not.toContain('correctOption');
  });

  it('renders error and empty states cleanly', async () => {
    const { default: AdminCoverageClient } = await import(
      '@/components/admin/AdminCoverageClient'
    );

    const errHtml = renderToStaticMarkup(
      React.createElement(AdminCoverageClient, {
        initialCoverage: null,
        taxonomy: null,
        errorMessage: 'Staff authentication required.',
      })
    );
    expect(errHtml).toContain('Staff authentication required.');

    const emptyCov = {
      ...makeSampleCoverage(),
      items: [],
      pagination: {
        page: 1,
        pageSize: 25,
        totalItems: 0,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    };
    const emptyHtml = renderToStaticMarkup(
      React.createElement(AdminCoverageClient, {
        initialCoverage: emptyCov,
        taxonomy,
      })
    );
    expect(emptyHtml).toContain('No papers or ingested documents match the current filters.');
  });
});
