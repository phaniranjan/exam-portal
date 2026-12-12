import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  AdminPrincipalDto,
  AdminQuestionDetailDto,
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
  id: 'staff-cm-1',
  displayName: 'Content Author',
  email: 'author@example.org',
  accountType: 'staff',
  accountStatus: 'active',
  roles: ['content_manager'],
};

describe('Phase 2.8 Admin Authoring & Version Detail UI components (TDD)', () => {
  it('renders AdminQuestionAuthorClient and AdminQuestionDetailClient with protected answer key & version editing', async () => {
    const { default: AdminQuestionAuthorClient } = await import(
      '@/components/admin/AdminQuestionAuthorClient'
    );
    const { default: AdminQuestionDetailClient } = await import(
      '@/components/admin/AdminQuestionDetailClient'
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
          defaultQuestionCount: 50,
          defaultMarksPerQuestion: 3,
          isActive: true,
          createdAt: '2026-12-10T00:00:00.000Z',
        },
      ],
    };

    const createHtml = renderToStaticMarkup(
      React.createElement(AdminQuestionAuthorClient, { taxonomy })
    );
    expect(createHtml).toContain('Author New Question');
    expect(createHtml).toContain('AISSEE');
    expect(createHtml).toContain('Correct Option');

    const detail: AdminQuestionDetailDto = {
      principal: staffPrincipal,
      questionId: 'q-1',
      versions: [
        {
          version: {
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
            sectionName: 'Mathematics',
            topicLabel: 'Fractions',
            difficulty: 'medium',
            questionType: 'single_choice',
            originSource: 'MANUAL_AUTHORED',
            aiConfidenceScore: null,
            lifecycleStatus: 'published',
            questionText: 'Solve $3/4 + 1/8$.',
            options: { A: '7/8', B: '1/2', C: '3/8', D: '1' },
            diagramUrl: null,
            originYear: 2024,
            preparedBy: 'staff-cm-1',
            reviewedBy: 'staff-rev-1',
            approvedBy: 'staff-rev-1',
            publishedBy: 'staff-rev-1',
            reviewNotes: 'Approved cleanly',
            submittedForReviewAt: '2026-12-12T06:00:00.000Z',
            approvedAt: '2026-12-12T07:00:00.000Z',
            publishedAt: '2026-12-12T07:30:00.000Z',
            retiredAt: null,
            createdAt: '2026-12-12T05:50:00.000Z',
            updatedAt: '2026-12-12T07:30:00.000Z',
          },
          answerKey: {
            id: 'k-1',
            questionVersionId: 'qv-1',
            revisionNumber: 1,
            isCurrent: true,
            correctOption: 'A',
            marks: 3,
            negativeMarks: 0,
            explanation: 'Convert 3/4 to 6/8 and add 1/8.',
          },
        },
      ],
    };

    const detailHtml = renderToStaticMarkup(
      React.createElement(AdminQuestionDetailClient, {
        initialDetail: detail,
        taxonomy,
      })
    );
    expect(detailHtml).toContain('Version History');
    expect(detailHtml).toContain('Verified Key: Option A');
    expect(detailHtml).toContain('Create New Version');
    expect(detailHtml).not.toContain('correct_option');
  });
});
