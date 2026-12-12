import { readFileSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PublicExamPaperBundle } from '@/src/application/dto/exam';
import type { StudentBookmarksListDto } from '@/src/application/dto/studentBookmarks';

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

describe('Phase 2.6 Bookmarks & Practice UI components (TDD)', () => {
  it('renders student bookmarks list with filters and deep link to source paper/question without answer keys', async () => {
    const { default: BookmarksClient } = await import('@/components/bookmarks/BookmarksClient');

    const initialData: StudentBookmarksListDto = {
      profile: {
        id: 'stu-1',
        displayName: 'Aarav',
        targetClass: 6,
      },
      totalBookmarks: 1,
      pagination: {
        page: 1,
        pageSize: 20,
        totalFilteredItems: 1,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      },
      availableExams: [
        { slug: 'aissee', name: 'All India Sainik Schools Entrance Examination' },
      ],
      availablePapers: [
        {
          id: 'b0000000-0000-0000-0000-000000000001',
          title: 'AISSEE 2024 Official Model Paper - Class 6',
        },
      ],
      availableSections: ['Mathematics'],
      bookmarkedQuestionIds: ['d0000000-0000-0000-0000-000000000001'],
      bookmarks: [
        {
          bookmarkId: 'bm-1',
          questionId: 'd0000000-0000-0000-0000-000000000001',
          paperId: 'b0000000-0000-0000-0000-000000000001',
          paperTitle: 'AISSEE 2024 Official Model Paper - Class 6',
          paperYear: 2024,
          targetClass: 6,
          examSlug: 'aissee',
          examName: 'All India Sainik Schools Entrance Examination',
          questionNumber: 1,
          section: 'Mathematics',
          questionText: 'Calculate $3/4 + 1/8$.',
          diagramUrl: null,
          bookmarkedAt: '2026-12-11T12:00:00.000Z',
          sourcePath:
            '/practice/b0000000-0000-0000-0000-000000000001?questionId=d0000000-0000-0000-0000-000000000001',
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(BookmarksClient, { initialData })
    );

    expect(html).toContain('Saved Practice Bookmarks');
    expect(html).toContain('AISSEE 2024 Official Model Paper - Class 6');
    expect(html).toContain('Filter by exam');
    expect(html).toContain('Filter by paper');
    expect(html).toContain('Filter by section');
    expect(html).toContain(
      'href="/practice/b0000000-0000-0000-0000-000000000001?questionId=d0000000-0000-0000-0000-000000000001"'
    );
    expect(html).not.toContain('correct_option');
    expect(html).not.toContain('question_answer_keys');
    expect(html).toContain('Refresh');

    const errorHtml = renderToStaticMarkup(
      React.createElement(BookmarksClient, {
        initialData: null,
        errorMessage: 'We could not load your saved bookmarks right now.',
      })
    );
    expect(errorHtml).toContain('We could not load your saved bookmarks right now.');
    expect(errorHtml).toContain('Retry');

    const emptyHtml = renderToStaticMarkup(
      React.createElement(BookmarksClient, {
        initialData: {
          profile: { id: 'stu-1', displayName: 'Aarav', targetClass: 6 },
          totalBookmarks: 0,
          pagination: {
            page: 1,
            pageSize: 20,
            totalFilteredItems: 0,
            totalPages: 1,
            hasNextPage: false,
            hasPreviousPage: false,
          },
          availableExams: [],
          availablePapers: [],
          availableSections: [],
          bookmarkedQuestionIds: [],
          bookmarks: [],
        },
      })
    );
    expect(emptyHtml).toContain('No bookmarked questions yet');
  });

  it('renders PracticePaperClient at target question cleanly and isolates active exam client from persistent bookmarks', async () => {
    const { default: PracticePaperClient } = await import(
      '@/components/practice/PracticePaperClient'
    );

    const bundle: PublicExamPaperBundle = {
      exam: {
        id: 'a0000000-0000-0000-0000-000000000001',
        slug: 'aissee',
        name: 'All India Sainik Schools Entrance Examination',
        target_classes: [6, 9],
        created_at: '2026-12-10T00:00:00.000Z',
      },
      paper: {
        id: 'b0000000-0000-0000-0000-000000000001',
        exam_id: 'a0000000-0000-0000-0000-000000000001',
        title: 'AISSEE 2024 Official Model Paper - Class 6',
        year: 2024,
        target_class: 6,
        duration_minutes: 25,
        total_marks: 13,
        sections: ['Mathematics', 'Language'],
        is_published: true,
        created_at: '2026-12-10T00:00:00.000Z',
      },
      passages: [],
      questions: [
        {
          id: 'd0000000-0000-0000-0000-000000000001',
          paper_id: 'b0000000-0000-0000-0000-000000000001',
          passage_id: null,
          section: 'Mathematics',
          question_number: 1,
          question_text: 'Question One Stem',
          diagram_url: null,
          options: { A: '1', B: '2', C: '3', D: '4' },
          marks: 3,
          negative_marks: 0,
          created_at: '2026-12-10T00:00:00.000Z',
        },
        {
          id: 'd0000000-0000-0000-0000-000000000002',
          paper_id: 'b0000000-0000-0000-0000-000000000001',
          passage_id: null,
          section: 'Language',
          question_number: 2,
          question_text: 'Target Bookmarked Question Two',
          diagram_url: null,
          options: { A: 'Yes', B: 'No', C: 'Maybe', D: 'None' },
          marks: 2,
          negative_marks: 0,
          created_at: '2026-12-10T00:00:00.000Z',
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(PracticePaperClient, {
        bundle,
        initialBookmarkedIds: ['d0000000-0000-0000-0000-000000000002'],
        initialQuestionId: 'd0000000-0000-0000-0000-000000000002',
      })
    );

    expect(html).toContain('Practice Mode');
    expect(html).toContain('Target Bookmarked Question Two');
    expect(html).toContain('Question 2 of 2');
    expect(html).toContain('Bookmarked');
    expect(html).not.toContain('correct_option');
    expect(html).not.toContain('question_answer_keys');

    const examClientSrc = readFileSync(
      path.join(process.cwd(), 'components/exam/TestExamClient.tsx'),
      'utf8'
    );
    expect(examClientSrc).not.toContain('/api/student/bookmarks');
  });
});
