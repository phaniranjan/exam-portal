import { describe, expect, it } from 'vitest';
import {
  assertBookmarkMutationAllowedContext,
  buildBookmarkSourcePath,
  filterAndSortBookmarks,
  InvalidBookmarkInputError,
  type BookmarkEntry,
} from '@/src/domain/bookmarks';

function makeEntry(overrides: Partial<BookmarkEntry> = {}): BookmarkEntry {
  return {
    bookmarkId: 'bm-1',
    userId: 'stu-1',
    questionId: 'q-1',
    paperId: 'p-1',
    paperTitle: 'AISSEE 2024 Model Paper - Class 6',
    paperYear: 2024,
    targetClass: 6,
    examSlug: 'aissee',
    examName: 'All India Sainik Schools Entrance Examination',
    questionNumber: 1,
    section: 'Mathematics',
    questionText: 'What is $3/4 + 1/8$?',
    diagramUrl: null,
    bookmarkedAt: '2026-12-11T12:00:00.000Z',
    ...overrides,
  };
}

describe('Bookmarks Domain (Phase 2.6 TDD)', () => {
  it('builds stable source navigation paths linking a bookmark to practice mode at the exact question', () => {
    expect(buildBookmarkSourcePath('paper-123', 'question-456')).toBe(
      '/practice/paper-123?questionId=question-456'
    );
  });

  it('rejects empty IDs when building source paths and rejects active exam context for bookmark mutations', () => {
    expect(() => buildBookmarkSourcePath('  ', 'q-1')).toThrow(InvalidBookmarkInputError);
    expect(() =>
      assertBookmarkMutationAllowedContext({ mode: 'active_exam' })
    ).toThrow(InvalidBookmarkInputError);
    expect(() =>
      assertBookmarkMutationAllowedContext({ mode: 'practice' })
    ).not.toThrow();
    expect(() =>
      assertBookmarkMutationAllowedContext({ mode: 'post_evaluation_review' })
    ).not.toThrow();
  });

  it('filters bookmarks by examSlug, paperId, section, and searchQuery while sorting newest first', () => {
    const entries = [
      makeEntry({
        bookmarkId: 'bm-old',
        questionId: 'q-old',
        section: 'Mathematics',
        bookmarkedAt: '2026-12-10T09:00:00.000Z',
      }),
      makeEntry({
        bookmarkId: 'bm-new',
        questionId: 'q-new',
        examSlug: 'jnvst',
        examName: 'JNVST',
        paperId: 'p-2',
        paperTitle: 'JNVST 2023 Paper',
        section: 'Intelligence',
        questionText: 'Find the odd figure out.',
        bookmarkedAt: '2026-12-11T15:00:00.000Z',
      }),
      makeEntry({
        bookmarkId: 'bm-mid',
        questionId: 'q-mid',
        section: 'Language',
        questionText: 'Common swift continuous flight duration.',
        bookmarkedAt: '2026-12-11T10:00:00.000Z',
      }),
    ];

    const allSorted = filterAndSortBookmarks(entries, {});
    expect(allSorted.map((e) => e.bookmarkId)).toEqual(['bm-new', 'bm-mid', 'bm-old']);

    const byExam = filterAndSortBookmarks(entries, { examSlug: 'AISSEE' });
    expect(byExam.map((e) => e.bookmarkId)).toEqual(['bm-mid', 'bm-old']);

    const bySection = filterAndSortBookmarks(entries, { section: 'language' });
    expect(bySection.map((e) => e.bookmarkId)).toEqual(['bm-mid']);

    const byPaper = filterAndSortBookmarks(entries, { paperId: 'p-2' });
    expect(byPaper.map((e) => e.bookmarkId)).toEqual(['bm-new']);

    const byQuery = filterAndSortBookmarks(entries, { searchQuery: 'swift' });
    expect(byQuery.map((e) => e.bookmarkId)).toEqual(['bm-mid']);
  });
});
