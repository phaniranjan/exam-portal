import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';
import type {
  StudentBookmarkExamOptionDto,
  StudentBookmarkItemDto,
  StudentBookmarkPaperOptionDto,
  StudentBookmarksListDto,
  StudentBookmarkToggleResultDto,
} from '@/src/application/dto/studentBookmarks';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';
import {
  assertBookmarkMutationAllowedContext,
  BookmarkTargetNotFoundError,
  buildBookmarkSourcePath,
  filterAndSortBookmarks,
  InvalidBookmarkInputError,
  type BookmarkContextMode,
  type BookmarkEntry,
  type BookmarkFilter,
} from '@/src/domain/bookmarks';

export interface PracticeQuestionTarget {
  readonly questionId: string;
  readonly paperId: string;
  readonly isPaperPublished: boolean;
}

export interface StudentBookmarksFilter extends BookmarkFilter {
  readonly page?: number;
  readonly pageSize?: number;
}

export interface StudentBookmarksRepository {
  listBookmarksForStudent(studentUserId: string): Promise<readonly BookmarkEntry[]>;

  listBookmarkedQuestionIdsForPaper(
    studentUserId: string,
    paperId: string
  ): Promise<readonly string[]>;

  findBookmarkForStudentQuestion(
    studentUserId: string,
    questionId: string
  ): Promise<StudentBookmarkToggleResultDto>;

  findPublishedQuestionTarget(questionId: string): Promise<PracticeQuestionTarget | null>;

  upsertBookmark(
    studentUserId: string,
    questionId: string
  ): Promise<StudentBookmarkToggleResultDto>;

  deleteBookmark(
    studentUserId: string,
    questionId: string
  ): Promise<StudentBookmarkToggleResultDto>;
}

function assertActiveStudentPrincipal(student: StudentPrincipalDto): void {
  if (student.accountType !== 'student' || !student.roles.includes('student')) {
    throw new StudentAuthForbiddenError('Student role assignment is required.');
  }
  if (student.accountStatus !== 'active') {
    throw new StudentAuthForbiddenError(
      `Student account is not active (status: "${student.accountStatus}").`
    );
  }
}

function buildFilterMetadata(entries: readonly BookmarkEntry[]): {
  availableExams: readonly StudentBookmarkExamOptionDto[];
  availablePapers: readonly StudentBookmarkPaperOptionDto[];
  availableSections: readonly string[];
} {
  const examMap = new Map<string, string>();
  const paperMap = new Map<string, string>();
  const sectionSet = new Set<string>();

  for (const entry of entries) {
    if (entry.examSlug) {
      examMap.set(entry.examSlug, entry.examName ?? entry.examSlug.toUpperCase());
    }
    paperMap.set(entry.paperId, entry.paperTitle);
    if (entry.section) {
      sectionSet.add(entry.section);
    }
  }

  return {
    availableExams: Array.from(examMap.entries())
      .map(([slug, name]) => ({ slug, name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    availablePapers: Array.from(paperMap.entries())
      .map(([id, title]) => ({ id, title }))
      .sort((a, b) => a.title.localeCompare(b.title)),
    availableSections: Array.from(sectionSet.values()).sort((a, b) => a.localeCompare(b)),
  };
}

const DEFAULT_BOOKMARK_PAGE_SIZE = 20;
const MAX_BOOKMARK_PAGE_SIZE = 50;

export class StudentBookmarksService {
  constructor(private readonly repo: StudentBookmarksRepository) {}

  async listBookmarks(
    student: StudentPrincipalDto,
    filter: StudentBookmarksFilter = {}
  ): Promise<StudentBookmarksListDto> {
    assertActiveStudentPrincipal(student);

    const requestedPage = filter.page ?? 1;
    const requestedPageSize = filter.pageSize ?? DEFAULT_BOOKMARK_PAGE_SIZE;
    if (!Number.isInteger(requestedPage) || requestedPage < 1) {
      throw new InvalidBookmarkInputError('page must be a positive integer.');
    }
    if (
      !Number.isInteger(requestedPageSize) ||
      requestedPageSize < 1 ||
      requestedPageSize > MAX_BOOKMARK_PAGE_SIZE
    ) {
      throw new InvalidBookmarkInputError(
        `pageSize must be an integer between 1 and ${MAX_BOOKMARK_PAGE_SIZE}.`
      );
    }

    const ownedEntries = (await this.repo.listBookmarksForStudent(student.id)).filter(
      (entry) => entry.userId === student.id
    );
    const sortedAll = filterAndSortBookmarks(ownedEntries, {});
    const filtered = filterAndSortBookmarks(ownedEntries, filter);
    const { availableExams, availablePapers, availableSections } =
      buildFilterMetadata(sortedAll);

    const totalFilteredItems = filtered.length;
    const totalPages = Math.max(1, Math.ceil(totalFilteredItems / requestedPageSize));
    const offset = (requestedPage - 1) * requestedPageSize;
    const paginatedEntries = filtered.slice(offset, offset + requestedPageSize);

    const bookmarks: StudentBookmarkItemDto[] = paginatedEntries.map((entry) => ({
      bookmarkId: entry.bookmarkId,
      questionId: entry.questionId,
      paperId: entry.paperId,
      paperTitle: entry.paperTitle,
      paperYear: entry.paperYear,
      targetClass: entry.targetClass,
      examSlug: entry.examSlug,
      examName: entry.examName,
      questionNumber: entry.questionNumber,
      section: entry.section,
      questionText: entry.questionText,
      diagramUrl: entry.diagramUrl,
      bookmarkedAt: entry.bookmarkedAt,
      sourcePath: buildBookmarkSourcePath(entry.paperId, entry.questionId),
    }));

    return {
      profile: {
        id: student.id,
        displayName: student.displayName,
        targetClass: student.targetClass,
      },
      totalBookmarks: sortedAll.length,
      pagination: {
        page: requestedPage,
        pageSize: requestedPageSize,
        totalFilteredItems,
        totalPages,
        hasNextPage: requestedPage < totalPages,
        hasPreviousPage: requestedPage > 1,
      },
      availableExams,
      availablePapers,
      availableSections,
      bookmarkedQuestionIds: sortedAll.map((entry) => entry.questionId),
      bookmarks,
    };
  }

  async getBookmarkStatus(
    student: StudentPrincipalDto,
    questionId: string
  ): Promise<StudentBookmarkToggleResultDto> {
    assertActiveStudentPrincipal(student);
    const normalizedQuestionId = questionId?.trim() ?? '';
    if (!normalizedQuestionId) {
      throw new InvalidBookmarkInputError('questionId is required.');
    }

    const target = await this.repo.findPublishedQuestionTarget(normalizedQuestionId);
    if (!target || !target.isPaperPublished) {
      throw new BookmarkTargetNotFoundError(
        'Question was not found on any published paper.'
      );
    }

    return this.repo.findBookmarkForStudentQuestion(student.id, target.questionId);
  }

  async listBookmarkedQuestionIdsForPaper(
    student: StudentPrincipalDto,
    paperId: string
  ): Promise<readonly string[]> {
    assertActiveStudentPrincipal(student);
    const normalizedPaperId = paperId?.trim() ?? '';
    if (!normalizedPaperId) {
      throw new InvalidBookmarkInputError('paperId is required.');
    }
    return this.repo.listBookmarkedQuestionIdsForPaper(student.id, normalizedPaperId);
  }

  async addBookmark(
    student: StudentPrincipalDto,
    input: { readonly questionId: string; readonly mode?: BookmarkContextMode }
  ): Promise<StudentBookmarkToggleResultDto> {
    assertActiveStudentPrincipal(student);
    assertBookmarkMutationAllowedContext({ mode: input.mode ?? 'practice' });

    const normalizedQuestionId = input.questionId?.trim() ?? '';
    if (!normalizedQuestionId) {
      throw new InvalidBookmarkInputError('questionId is required.');
    }

    const target = await this.repo.findPublishedQuestionTarget(normalizedQuestionId);
    if (!target || !target.isPaperPublished) {
      throw new BookmarkTargetNotFoundError(
        'Cannot bookmark a question that does not belong to a published paper.'
      );
    }

    return this.repo.upsertBookmark(student.id, target.questionId);
  }

  async removeBookmark(
    student: StudentPrincipalDto,
    input: { readonly questionId: string; readonly mode?: BookmarkContextMode }
  ): Promise<StudentBookmarkToggleResultDto> {
    assertActiveStudentPrincipal(student);
    assertBookmarkMutationAllowedContext({ mode: input.mode ?? 'practice' });

    const normalizedQuestionId = input.questionId?.trim() ?? '';
    if (!normalizedQuestionId) {
      throw new InvalidBookmarkInputError('questionId is required.');
    }

    return this.repo.deleteBookmark(student.id, normalizedQuestionId);
  }
}
