import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  AdminDashboardSummaryDto,
  AdminPrincipalDto,
  AdminQuestionBankListDto,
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
  id: 'staff-1',
  displayName: 'Chief Admin',
  email: 'admin@example.org',
  accountType: 'staff',
  accountStatus: 'active',
  roles: ['admin'],
};

describe('Phase 2.7 Admin UI components (TDD)', () => {
  it('renders AdminDashboardClient with lifecycle counts and navigation without answer keys', async () => {
    const { default: AdminDashboardClient } = await import(
      '@/components/admin/AdminDashboardClient'
    );
    const summary: AdminDashboardSummaryDto = {
      principal: staffPrincipal,
      lifecycleCounts: {
        draft: 4,
        in_review: 3,
        approved: 2,
        published: 12,
        rejected: 1,
        retired: 0,
      },
      totalExams: 2,
      activeSubjects: 4,
      activeSections: 6,
      recentAuditLogs: [],
    };

    const html = renderToStaticMarkup(
      React.createElement(AdminDashboardClient, { initialSummary: summary })
    );

    expect(html).toContain('Admin Operations Console');
    expect(html).toContain('Question Bank');
    expect(html).toContain('Taxonomy');
    expect(html).toContain('href="/admin/question-bank"');
    expect(html).toContain('href="/admin/taxonomy"');
    expect(html).not.toContain('correct_option');
  });

  it('renders AdminTaxonomyClient and AdminQuestionBankClient cleanly with filters and lifecycle actions', async () => {
    const { default: AdminTaxonomyClient } = await import(
      '@/components/admin/AdminTaxonomyClient'
    );
    const { default: AdminQuestionBankClient } = await import(
      '@/components/admin/AdminQuestionBankClient'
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
          slug: 'arithmetic',
          name: 'Arithmetic',
          displayOrder: 1,
          defaultQuestionCount: 50,
          defaultMarksPerQuestion: 3,
          isActive: true,
          createdAt: '2026-12-10T00:00:00.000Z',
        },
      ],
    };

    const taxHtml = renderToStaticMarkup(
      React.createElement(AdminTaxonomyClient, { initialTaxonomy: taxonomy })
    );
    expect(taxHtml).toContain('Exam, Class, Subject &amp; Section Management');
    expect(taxHtml).toContain('AISSEE');
    expect(taxHtml).toContain('Mathematics');

    const questionBank: AdminQuestionBankListDto = {
      principal: staffPrincipal,
      pagination: {
        page: 1,
        pageSize: 20,
        totalItems: 1,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      },
      items: [
        {
          id: 'qv-1',
          questionId: 'q-1',
          versionNumber: 1,
          examId: 'exam-1',
          examSlug: 'aissee',
          examName: 'AISSEE',
          targetClass: 6,
          subjectId: 'subj-1',
          subjectName: 'Mathematics',
          sectionId: 'sec-1',
          sectionName: 'Arithmetic',
          topicLabel: 'Fractions',
          difficulty: 'medium',
          questionType: 'single_choice',
          originSource: 'AI_EXTRACTED',
          aiConfidenceScore: 0.92,
          lifecycleStatus: 'in_review',
          questionText: 'Solve $3/4 + 1/8$.',
          options: { A: '7/8', B: '1/2', C: '3/8', D: '1' },
          diagramUrl: null,
          originYear: 2024,
          preparedBy: 'staff-cm-1',
          reviewedBy: null,
          approvedBy: null,
          publishedBy: null,
          reviewNotes: null,
          submittedForReviewAt: '2026-12-12T06:00:00.000Z',
          approvedAt: null,
          publishedAt: null,
          retiredAt: null,
          createdAt: '2026-12-12T05:50:00.000Z',
          updatedAt: '2026-12-12T06:00:00.000Z',
        },
      ],
    };

    const qbHtml = renderToStaticMarkup(
      React.createElement(AdminQuestionBankClient, {
        initialBank: questionBank,
        taxonomy,
      })
    );
    expect(qbHtml).toContain('Question Bank');
    expect(qbHtml).toContain('AI_EXTRACTED');
    expect(qbHtml).toContain('in_review');
    expect(qbHtml).toContain('Approve');
    expect(qbHtml).not.toContain('correct_option');
  });
});
