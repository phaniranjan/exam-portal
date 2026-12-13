import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  AdminHistoricalPaperDetailDto,
  AdminHistoricalPaperListDto,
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

describe('Phase 2.9 Admin Historical Paper UI components (TDD)', () => {
  it('renders AdminHistoricalPapersClient and AdminHistoricalPaperDetailClient without answer keys', async () => {
    const { default: AdminHistoricalPapersClient } = await import(
      '@/components/admin/AdminHistoricalPapersClient'
    );
    const { default: AdminHistoricalPaperDetailClient } = await import(
      '@/components/admin/AdminHistoricalPaperDetailClient'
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
      subjects: [],
      sections: [],
    };

    const paperRecord = {
      id: 'paper-1',
      examId: 'exam-1',
      examSlug: 'aissee',
      examName: 'AISSEE',
      targetClass: 6 as const,
      title: 'AISSEE 2024 Official Paper - Class 6',
      year: 2024,
      sessionLabel: 'Annual',
      paperSetCode: 'Set A',
      languageCode: 'en' as const,
      officialSource: 'NTA Official Portal',
      officialSourceUrl: 'https://exams.nta.ac.in/AISSEE/',
      provenanceNotes: 'Official booklet archive',
      sourceChecksumSha256: null,
      originProvenanceType: 'OFFICIAL_ARCHIVE' as const,
      paperOrigin: 'HISTORICAL_OFFICIAL' as const,
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics', 'Intelligence'],
      lifecycleStatus: 'published' as const,
      isPublished: true,
      preparedBy: 'staff-cm-1',
      reviewedBy: 'staff-rev-1',
      approvedBy: 'staff-rev-1',
      publishedBy: 'staff-rev-1',
      archivedBy: null,
      reviewNotes: null,
      submittedForReviewAt: '2026-12-13T04:00:00.000Z',
      approvedAt: '2026-12-13T04:30:00.000Z',
      publishedAt: '2026-12-13T05:00:00.000Z',
      archivedAt: null,
      createdAt: '2026-12-13T03:00:00.000Z',
      updatedAt: '2026-12-13T05:00:00.000Z',
      questionCount: 1,
    };

    const listDto: AdminHistoricalPaperListDto = {
      principal: staffPrincipal,
      pagination: {
        page: 1,
        pageSize: 20,
        totalItems: 1,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      },
      items: [paperRecord],
    };

    const listHtml = renderToStaticMarkup(
      React.createElement(AdminHistoricalPapersClient, {
        initialPapers: listDto,
        taxonomy,
      })
    );
    expect(listHtml).toContain('Historical Paper Catalogue');
    expect(listHtml).toContain('AISSEE 2024 Official Paper - Class 6');
    expect(listHtml).toContain('Register Historical Paper');
    expect(listHtml).not.toContain('correct_option');

    const detailDto: AdminHistoricalPaperDetailDto = {
      principal: staffPrincipal,
      paper: paperRecord,
      questions: [
        {
          questionId: 'q-1',
          latestVersionId: 'qv-1',
          questionNumber: 1,
          sectionName: 'Mathematics',
          questionText: 'Solve $1/2 + 1/4$.',
          originSource: 'SEED_IMPORT',
          originYear: 2024,
          lifecycleStatus: 'published',
          versionNumber: 1,
        },
      ],
    };

    const detailHtml = renderToStaticMarkup(
      React.createElement(AdminHistoricalPaperDetailClient, {
        initialDetail: detailDto,
        taxonomy,
      })
    );
    expect(detailHtml).toContain('Provenance &amp; Lifecycle');
    expect(detailHtml).toContain('Linked Historical Questions');
    expect(detailHtml).toContain('Archive');
    expect(detailHtml).not.toContain('correct_option');
  });
});
