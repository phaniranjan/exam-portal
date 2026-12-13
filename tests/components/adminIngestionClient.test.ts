import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  AdminExtractionDraftQueueDto,
  AdminIngestionOverviewDto,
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

    const html = renderToStaticMarkup(
      React.createElement(AdminIngestionClient, {
        initialOverview: overview,
        initialDraftQueue: draftQueue,
        taxonomy,
      })
    );

    expect(html).toContain('PDF Ingestion Pipeline');
    expect(html).toContain('AISSEE 2022–2023 Scans');
    expect(html).toContain('COMPLETED_WITH_FAILURES');
    expect(html).toContain('Approve (4-Eyes)');
    expect(html).toContain('INVALID_LATEX');
    expect(html).not.toContain('correct_option');
    expect(html).not.toContain('question_answer_keys');
  });
});
