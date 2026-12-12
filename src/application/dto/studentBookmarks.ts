export interface StudentBookmarkItemDto {
  readonly bookmarkId: string;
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
  readonly sourcePath: string;
}

export interface StudentBookmarkExamOptionDto {
  readonly slug: string;
  readonly name: string;
}

export interface StudentBookmarkPaperOptionDto {
  readonly id: string;
  readonly title: string;
}

export interface StudentBookmarksPaginationDto {
  readonly page: number;
  readonly pageSize: number;
  readonly totalFilteredItems: number;
  readonly totalPages: number;
  readonly hasNextPage: boolean;
  readonly hasPreviousPage: boolean;
}

export interface StudentBookmarksListDto {
  readonly profile: {
    readonly id: string;
    readonly displayName: string;
    readonly targetClass: number | null;
  };
  readonly totalBookmarks: number;
  readonly pagination: StudentBookmarksPaginationDto;
  readonly availableExams: readonly StudentBookmarkExamOptionDto[];
  readonly availablePapers: readonly StudentBookmarkPaperOptionDto[];
  readonly availableSections: readonly string[];
  readonly bookmarkedQuestionIds: readonly string[];
  readonly bookmarks: readonly StudentBookmarkItemDto[];
}

export interface StudentBookmarkToggleResultDto {
  readonly bookmarkId: string | null;
  readonly questionId: string;
  readonly paperId: string | null;
  readonly bookmarked: boolean;
  readonly bookmarkedAt: string | null;
}
