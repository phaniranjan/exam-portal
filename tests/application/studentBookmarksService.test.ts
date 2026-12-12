import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  BookmarkTargetNotFoundError,
  InvalidBookmarkInputError,
  type BookmarkEntry,
} from '@/src/domain/bookmarks';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';
import {
  StudentBookmarksService,
  type PracticeQuestionTarget,
  type StudentBookmarksRepository,
} from '@/src/application/services/studentBookmarksService';

function makeStudent(overrides: Partial<StudentPrincipalDto> = {}): StudentPrincipalDto {
  return {
    id: '77777777-7777-7777-7777-777777777771',
    accountType: 'student',
    displayName: 'Aarav',
    targetClass: 6,
    accountStatus: 'active',
    roles: ['student'],
    ...overrides,
  };
}

function makeTarget(overrides: Partial<PracticeQuestionTarget> = {}): PracticeQuestionTarget {
  return {
    questionId: 'd0000000-0000-0000-0000-000000000001',
    paperId: 'b0000000-0000-0000-0000-000000000001',
    isPaperPublished: true,
    ...overrides,
  };
}

function makeBookmark(overrides: Partial<BookmarkEntry> = {}): BookmarkEntry {
  return {
    bookmarkId: 'bm-1',
    userId: '77777777-7777-7777-7777-777777777771',
    questionId: 'd0000000-0000-0000-0000-000000000001',
    paperId: 'b0000000-0000-0000-0000-000000000001',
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

describe('Phase 2.6 StudentBookmarksService (TDD)', () => {
  it('lists student-specific filtered bookmarks with source paths and safe DTOs', async () => {
    const rows = [
      makeBookmark({ bookmarkId: 'bm-math', section: 'Mathematics' }),
      makeBookmark({
        bookmarkId: 'bm-eng',
        questionId: 'd0000000-0000-0000-0000-000000000004',
        questionNumber: 4,
        section: 'Language',
        questionText: 'Why can the Common Swift stay airborne?',
      }),
    ];

    const repo: StudentBookmarksRepository = {
      listBookmarksForStudent: vi.fn(async () => rows),
      listBookmarkedQuestionIdsForPaper: vi.fn(async () => []),
      findBookmarkForStudentQuestion: vi.fn(async () => ({
        bookmarkId: null,
        questionId: 'd0000000-0000-0000-0000-000000000001',
        paperId: 'b0000000-0000-0000-0000-000000000001',
        bookmarked: false,
        bookmarkedAt: null,
      })),
      findPublishedQuestionTarget: vi.fn(async () => makeTarget()),
      upsertBookmark: vi.fn(),
      deleteBookmark: vi.fn(),
    };

    const service = new StudentBookmarksService(repo);
    const result = await service.listBookmarks(makeStudent(), {
      section: 'Language',
      page: 1,
      pageSize: 10,
    });

    expect(result.totalBookmarks).toBe(2);
    expect(result.pagination).toEqual({
      page: 1,
      pageSize: 10,
      totalFilteredItems: 1,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });
    expect(result.bookmarks).toHaveLength(1);
    expect(result.bookmarks[0]?.bookmarkId).toBe('bm-eng');
    expect(result.bookmarks[0]?.sourcePath).toBe(
      '/practice/b0000000-0000-0000-0000-000000000001?questionId=d0000000-0000-0000-0000-000000000004'
    );
    expect(result.availableSections).toEqual(['Language', 'Mathematics']);
    expect(() => assertSafeStudentPayload(result)).not.toThrow();
  });

  it('bookmarks published questions idempotently during practice and blocks active exam mutations or unpublished targets', async () => {
    const upsertSpy = vi.fn(async () => ({
      bookmarkId: 'bm-new',
      questionId: 'd0000000-0000-0000-0000-000000000001',
      paperId: 'b0000000-0000-0000-0000-000000000001',
      bookmarked: true,
      bookmarkedAt: '2026-12-11T12:00:00.000Z',
    }));

    const repo: StudentBookmarksRepository = {
      listBookmarksForStudent: vi.fn(async () => []),
      listBookmarkedQuestionIdsForPaper: vi.fn(async () => []),
      findBookmarkForStudentQuestion: vi.fn(async () => ({
        bookmarkId: null,
        questionId: 'd0000000-0000-0000-0000-000000000001',
        paperId: 'b0000000-0000-0000-0000-000000000001',
        bookmarked: false,
        bookmarkedAt: null,
      })),
      findPublishedQuestionTarget: vi.fn(async (qid) =>
        qid === 'd0000000-0000-0000-0000-000000000099'
          ? makeTarget({ questionId: qid, isPaperPublished: false })
          : makeTarget({ questionId: qid })
      ),
      upsertBookmark: upsertSpy,
      deleteBookmark: vi.fn(async () => ({
        bookmarkId: null,
        questionId: 'd0000000-0000-0000-0000-000000000001',
        paperId: null,
        bookmarked: false,
        bookmarkedAt: null,
      })),
    };

    const service = new StudentBookmarksService(repo);
    const added = await service.addBookmark(makeStudent(), {
      questionId: 'd0000000-0000-0000-0000-000000000001',
      mode: 'practice',
    });

    expect(upsertSpy).toHaveBeenCalledWith(
      '77777777-7777-7777-7777-777777777771',
      'd0000000-0000-0000-0000-000000000001'
    );
    expect(added.bookmarked).toBe(true);
    expect(() => assertSafeStudentPayload(added)).not.toThrow();

    await expect(
      service.addBookmark(makeStudent(), {
        questionId: 'd0000000-0000-0000-0000-000000000001',
        mode: 'active_exam',
      })
    ).rejects.toThrow(InvalidBookmarkInputError);

    await expect(
      service.addBookmark(makeStudent(), {
        questionId: 'd0000000-0000-0000-0000-000000000099',
        mode: 'practice',
      })
    ).rejects.toThrow(BookmarkTargetNotFoundError);

    await expect(
      service.removeBookmark(makeStudent({ accountStatus: 'suspended' }), {
        questionId: 'd0000000-0000-0000-0000-000000000001',
      })
    ).rejects.toThrow(StudentAuthForbiddenError);
  });

  it('checks individual question bookmark status scoped to student and fails closed for unpublished or missing questions', async () => {
    const repo: StudentBookmarksRepository = {
      listBookmarksForStudent: vi.fn(async () => []),
      listBookmarkedQuestionIdsForPaper: vi.fn(async () => []),
      findBookmarkForStudentQuestion: vi.fn(async (userId, qid) => ({
        bookmarkId: userId === '77777777-7777-7777-7777-777777777771' ? 'bm-1' : null,
        questionId: qid,
        paperId: 'b0000000-0000-0000-0000-000000000001',
        bookmarked: userId === '77777777-7777-7777-7777-777777777771',
        bookmarkedAt:
          userId === '77777777-7777-7777-7777-777777777771' ? '2026-12-11T12:00:00.000Z' : null,
      })),
      findPublishedQuestionTarget: vi.fn(async (qid) => {
        if (qid === 'd0000000-0000-0000-0000-000000000404') return null;
        if (qid === 'd0000000-0000-0000-0000-000000000099') {
          return makeTarget({ questionId: qid, isPaperPublished: false });
        }
        return makeTarget({ questionId: qid });
      }),
      upsertBookmark: vi.fn(),
      deleteBookmark: vi.fn(),
    };

    const service = new StudentBookmarksService(repo);
    const owned = await service.getBookmarkStatus(
      makeStudent(),
      'd0000000-0000-0000-0000-000000000001'
    );
    expect(owned.bookmarked).toBe(true);
    expect(() => assertSafeStudentPayload(owned)).not.toThrow();

    await expect(
      service.getBookmarkStatus(makeStudent(), 'd0000000-0000-0000-0000-000000000404')
    ).rejects.toThrow(BookmarkTargetNotFoundError);
    await expect(
      service.getBookmarkStatus(makeStudent(), 'd0000000-0000-0000-0000-000000000099')
    ).rejects.toThrow(BookmarkTargetNotFoundError);
  });
});
