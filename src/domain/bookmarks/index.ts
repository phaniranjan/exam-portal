export type BookmarkContextMode = 'practice' | 'post_evaluation_review' | 'active_exam';

export class InvalidBookmarkInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidBookmarkInputError';
  }
}

export class BookmarkTargetNotFoundError extends Error {
  constructor(message = 'Bookmarked question target was not found or is not published.') {
    super(message);
    this.name = 'BookmarkTargetNotFoundError';
  }
}

export class BookmarkAccessError extends Error {
  constructor(message = 'You do not have permission to access this bookmark.') {
    super(message);
    this.name = 'BookmarkAccessError';
  }
}

export interface BookmarkEntry {
  readonly bookmarkId: string;
  readonly userId: string;
  readonly questionId: string;
  readonly paperId: string;
  readonly paperTitle: string;
  readonly paperYear: number;
  readonly targetClass: number;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly questionNumber: number;
  readonly section: string;
  readonly questionText: string;
  readonly diagramUrl: string | null;
  readonly bookmarkedAt: string;
}

export interface BookmarkFilter {
  readonly examSlug?: string;
  readonly paperId?: string;
  readonly section?: string;
  readonly searchQuery?: string;
}

/**
 * Enforces clear separation between persistent practice/review bookmarks and active timed exams.
 * Bookmarks are strictly disallowed from mutating active exam sessions or historical attempts.
 */
export function assertBookmarkMutationAllowedContext(context: {
  readonly mode?: BookmarkContextMode;
}): void {
  if (context.mode === 'active_exam') {
    throw new InvalidBookmarkInputError(
      'Persistent bookmarks are disabled during an active timed exam. Use practice or post-evaluation review instead.'
    );
  }
}

/**
 * Builds the canonical navigation route from a saved bookmark back to its source paper and question in Practice Mode.
 */
export function buildBookmarkSourcePath(paperId: string, questionId: string): string {
  const normalizedPaperId = paperId?.trim() ?? '';
  const normalizedQuestionId = questionId?.trim() ?? '';
  if (!normalizedPaperId || !normalizedQuestionId) {
    throw new InvalidBookmarkInputError('Both paperId and questionId are required for source navigation.');
  }
  return `/practice/${encodeURIComponent(normalizedPaperId)}?questionId=${encodeURIComponent(normalizedQuestionId)}`;
}

/**
 * Deterministically filters bookmarks by exam, paper, section, or stem search and sorts newest-first.
 */
export function filterAndSortBookmarks(
  entries: readonly BookmarkEntry[],
  filter: BookmarkFilter
): readonly BookmarkEntry[] {
  const examSlug = filter.examSlug?.trim().toLowerCase() ?? '';
  const paperId = filter.paperId?.trim() ?? '';
  const section = filter.section?.trim().toLowerCase() ?? '';
  const searchQuery = filter.searchQuery?.trim().toLowerCase() ?? '';

  return entries
    .filter((entry) => {
      if (examSlug && (entry.examSlug ?? '').toLowerCase() !== examSlug) {
        return false;
      }
      if (paperId && entry.paperId !== paperId) {
        return false;
      }
      if (section && entry.section.toLowerCase() !== section) {
        return false;
      }
      if (searchQuery) {
        const haystack = `${entry.questionText} ${entry.paperTitle} ${entry.section}`.toLowerCase();
        if (!haystack.includes(searchQuery)) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => {
      const aMs = Date.parse(a.bookmarkedAt) || 0;
      const bMs = Date.parse(b.bookmarkedAt) || 0;
      if (aMs !== bMs) return bMs - aMs;
      return a.bookmarkId.localeCompare(b.bookmarkId);
    });
}
