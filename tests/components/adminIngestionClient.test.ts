import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  AdminExtractionDraftQueueDto,
  AdminIngestionAuditHistoryDto,
  AdminIngestionOverviewDto,
  AdminIngestionQualityReportDto,
  AdminPrincipalDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';
import {
  DUPLICATE_METRICS_LIMITATION_NOTE,
  LINEAGE_LIMITATION_NOTE,
} from '@/src/domain/admin/ingestion';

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
  id: 'staff-adm-1',
  displayName: 'Chief Admin',
  email: 'admin@example.org',
  accountType: 'staff',
  accountStatus: 'active',
  roles: ['admin'],
};

describe('Phase 3.0 AdminIngestionClient UI (TDD)', () => {
  it('renders batch upload, queue overview, quality dashboard, and human review queue safely without answer-key table leaks', async () => {
    const { default: AdminIngestionClient } = await import(
      '@/components/admin/AdminIngestionClient'
    );

    const taxonomy: AdminTaxonomyOverviewDto = {
      principal: staffPrincipal,
      exams: [
        {
          id: 'exam-1',
          slug: 'aissee',
          name: 'AISSEE',
          targetClasses: [6, 9],
          createdAt: '2026-12-10T00:00:00.000Z',
        },
      ],
      subjects: [
        {
          id: 'subj-1',
          examId: 'exam-1',
          targetClass: 6,
          slug: 'mathematics',
          name: 'Mathematics',
          displayOrder: 1,
          isActive: true,
          createdAt: '2026-12-10T00:00:00.000Z',
        },
      ],
      sections: [
        {
          id: 'sec-1',
          examId: 'exam-1',
          targetClass: 6,
          subjectId: 'subj-1',
          slug: 'mathematics',
          name: 'Mathematics',
          displayOrder: 1,
          defaultQuestionCount: 25,
          defaultMarksPerQuestion: 3,
          isActive: true,
          createdAt: '2026-12-10T00:00:00.000Z',
        },
      ],
    };

    const overview: AdminIngestionOverviewDto = {
      principal: staffPrincipal,
      batches: [
        {
          id: 'batch-1',
          name: 'AISSEE 2022–2023 Scans',
          description: null,
          totalDocuments: 2,
          status: 'COMPLETED_WITH_FAILURES',
          createdBy: 'staff-cm-1',
          cancelledBy: null,
          cancelledAt: null,
          createdAt: '2026-12-13T05:00:00.000Z',
          updatedAt: '2026-12-13T05:30:00.000Z',
          completedAt: '2026-12-13T05:30:00.000Z',
        },
      ],
      qualitySummary: {
        totalDrafts: 1,
        pendingCount: 1,
        approvedCount: 0,
        promotedCount: 0,
        lowConfidenceCount: 1,
        flagCounts: { INVALID_LATEX: 1 },
      },
    };

    const draftQueue: AdminExtractionDraftQueueDto = {
      principal: staffPrincipal,
      qualitySummary: overview.qualitySummary,
      items: [
        {
          lowConfidence: true,
          signedPageImageUrl: 'https://signed.local/artifacts/doc-1/p1.png',
          signedDiagramUrl: null,
          draft: {
            id: 'draft-1',
            batchId: 'batch-1',
            sourceDocumentId: 'doc-1',
            ingestionJobId: 'job-1',
            extractionOrigin: 'AUTO_EXTRACTED',
            sourcePage: 1,
            questionNumber: 1,
            pageImagePath: 'artifacts/doc-1/p1.png',
            bbox: null,
            croppedDiagramPath: null,
            rawExtractionJson: { q: 1 },
            questionText: 'Evaluate $\\frac{1}{2} + \\frac{1}{4}$.',
            options: { A: '3/4', B: '1/2', C: '1', D: '5/4' },
            suggestedCorrectOption: 'A',
            suggestedMarks: 3,
            suggestedNegativeMarks: 0,
            suggestedExplanation: 'Common denominator is 4.',
            passageText: null,
            languageCode: 'en',
            suggestedSubjectId: 'subj-1',
            suggestedSectionId: 'sec-1',
            suggestedTopicLabel: 'Fractions',
            suggestedDifficulty: 'easy',
            confidenceScore: 0.78,
            textFingerprint: 'fp-1',
            nearDuplicateCandidateIds: [],
            extractionFlags: ['INVALID_LATEX'],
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
            createdAt: '2026-12-13T05:20:00.000Z',
            updatedAt: '2026-12-13T05:20:00.000Z',
          },
        },
      ],
    };

    const qualityReport: AdminIngestionQualityReportDto = {
      principal: staffPrincipal,
      scope: 'batch',
      filters: {
        batchId: null,
        sourceDocumentId: null,
        examId: null,
        targetClass: null,
        from: null,
        to: null,
      },
      generatedAt: '2026-12-14T06:00:00.000Z',
      summary: {
        lineageStrategy: 'CHECKSUM_EXAM_CLASS_YEAR',
        lineageLimitationNote: LINEAGE_LIMITATION_NOTE,
        totalSourceDocuments: 2,
        deduplicatedDocumentCount: 2,
        supersededReprocessCount: 0,
        totalPagesProcessed: 12,
        totalExtractedQuestions: 1,
        questionsPerPage: 0.08,
        pagesWithZeroQuestionsCount: 1,
        blockingErrorCount: 1,
        draftsWithBlockingErrorsCount: 1,
        advisoryWarningCount: 0,
        flagCounts: { INVALID_LATEX: 1 },
        validationCodeCounts: { UNBALANCED_LATEX_BRACES: 1 },
        pdfKindDistribution: { DIGITAL: 0, SCANNED: 2, MIXED: 0, UNKNOWN: 0 },
        lowLegibilityPageCount: 1,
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
        duplicateMetricsLimitationNote: DUPLICATE_METRICS_LIMITATION_NOTE,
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
        draftsBlockedByValidationCount: 1,
        awaitingSecondReviewerCount: 0,
        averageReviewTurnaroundSeconds: null,
        medianReviewTurnaroundSeconds: null,
      },
      breakdowns: [
        {
          scopeKey: 'batch-1',
          label: 'AISSEE 2022–2023 Scans',
          batchId: 'batch-1',
          sourceDocumentId: null,
          examId: 'exam-1',
          examName: 'AISSEE',
          targetClass: 6,
          reprocessRevision: null,
          documentCount: 2,
          totalPagesProcessed: 12,
          totalExtractedQuestions: 1,
          draftsWithBlockingErrorsCount: 1,
          humanVerifiedAnswerKeyCount: 0,
          approvedOrPromotedCount: 0,
          rejectedCount: 0,
        },
      ],
    };

    const auditHistory: AdminIngestionAuditHistoryDto = {
      principal: staffPrincipal,
      items: [
        {
          eventId: 'crh:ev-1',
          eventSource: 'content_review_history',
          action: 'AUTO_EXTRACTED',
          actorUserId: 'staff-cm-1',
          actorRole: 'system_worker',
          actorDisplayName: 'Content Manager',
          targetType: 'extracted_question',
          targetId: 'draft-1',
          batchId: 'batch-1',
          batchName: 'AISSEE 2022–2023 Scans',
          sourceDocumentId: 'doc-1',
          documentFilename: 'aissee_2023.pdf',
          examId: 'exam-1',
          examName: 'AISSEE',
          targetClass: 6,
          questionNumber: 1,
          sourcePage: 1,
          notes: 'Extracted draft for review.',
          metadata: {},
          createdAt: '2026-12-13T05:20:00.000Z',
        },
      ],
      nextCursor: null,
      hasMore: false,
    };

    const html = renderToStaticMarkup(
      React.createElement(AdminIngestionClient, {
        initialOverview: overview,
        initialDraftQueue: draftQueue,
        initialQualityReport: qualityReport,
        initialAuditHistory: auditHistory,
        taxonomy,
      })
    );

    expect(html).toContain('PDF Ingestion Pipeline');
    expect(html).toContain('AISSEE 2022–2023 Scans');
    expect(html).toContain('COMPLETED_WITH_FAILURES');
    expect(html).toContain('Approve (4-Eyes)');
    expect(html).toContain('INVALID_LATEX');
    expect(html).toContain('Export Quality CSV');
    expect(html).toContain('Lifecycle &amp; Operational Audit Timeline');
    expect(html).toContain('Edit Draft');
    expect(html).not.toContain('correct_option');
    expect(html).not.toContain('question_answer_keys');
  });
});
