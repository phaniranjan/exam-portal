import 'server-only';
import { createPrivilegedServiceRoleClient } from '@/lib/supabaseServer';
import {
  PUBLIC_EXAM_COLUMNS,
  PUBLIC_QUESTION_COLUMNS,
  PUBLIC_TEST_PAPER_COLUMNS,
} from '@/src/application/dto/exam';
import type { StudentBookmarkToggleResultDto } from '@/src/application/dto/studentBookmarks';
import {
  StudentBookmarksService,
  type PracticeQuestionTarget,
  type StudentBookmarksRepository,
} from '@/src/application/services/studentBookmarksService';
import { AttemptOwnershipError } from '@/src/domain/attempts';
import {
  InvalidBookmarkInputError,
  type BookmarkEntry,
} from '@/src/domain/bookmarks';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const BOOKMARK_COLUMNS = 'id, user_id, question_id, created_at';

export class SupabaseStudentBookmarksRepository implements StudentBookmarksRepository {
  private readonly normalizedActorUserId: string;

  constructor(actorUserId: string) {
    const trimmed = actorUserId?.trim() ?? '';
    if (!trimmed) {
      throw new Error('Authenticated actorUserId is required for student bookmarks repository.');
    }
    this.normalizedActorUserId = trimmed;
  }

  private getServiceClient(reason: string) {
    return createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason,
      actorId: this.normalizedActorUserId,
    });
  }

  private assertOwnedBookmarkRows(rows: readonly Record<string, unknown>[]): void {
    for (const row of rows) {
      const ownerId = row.user_id ? String(row.user_id) : null;
      if (!ownerId || ownerId !== this.normalizedActorUserId) {
        throw new AttemptOwnershipError(
          'You do not have permission to access another student bookmark.'
        );
      }
    }
  }

  async listBookmarksForStudent(studentUserId: string): Promise<readonly BookmarkEntry[]> {
    if (studentUserId.trim() !== this.normalizedActorUserId) {
      throw new AttemptOwnershipError(
        'Authenticated repository actor cannot list bookmarks for another student.'
      );
    }

    const supabase = this.getServiceClient(
      'List question bookmarks owned by authenticated student'
    );
    const { data: bookmarkData, error: bmErr } = await supabase
      .from('bookmarked_questions')
      .select(BOOKMARK_COLUMNS)
      .eq('user_id', this.normalizedActorUserId)
      .order('created_at', { ascending: false });

    if (bmErr) {
      throw new Error(`Failed to fetch student bookmarks: ${bmErr.message}`);
    }

    const bookmarkRows = (bookmarkData ?? []) as unknown as Array<Record<string, unknown>>;
    if (bookmarkRows.length === 0) return [];
    this.assertOwnedBookmarkRows(bookmarkRows);

    const questionIds = Array.from(new Set(bookmarkRows.map((row) => String(row.question_id))));
    const { data: questionData, error: qErr } = await supabase
      .from('questions')
      .select(PUBLIC_QUESTION_COLUMNS)
      .in('id', questionIds);

    if (qErr) {
      throw new Error(`Failed to load public question metadata for bookmarks: ${qErr.message}`);
    }

    const questionRows = (questionData ?? []) as unknown as Array<Record<string, unknown>>;
    const questionById = new Map<string, Record<string, unknown>>();
    for (const q of questionRows) {
      questionById.set(String(q.id), q);
    }

    const paperIds = Array.from(new Set(questionRows.map((q) => String(q.paper_id))));
    const paperById = new Map<string, Record<string, unknown>>();
    const examById = new Map<string, Record<string, unknown>>();

    if (paperIds.length > 0) {
      const { data: paperData, error: pErr } = await supabase
        .from('test_papers')
        .select(PUBLIC_TEST_PAPER_COLUMNS)
        .in('id', paperIds)
        .eq('is_published', true);

      if (pErr) {
        throw new Error(`Failed to load published paper metadata for bookmarks: ${pErr.message}`);
      }

      const paperRows = (paperData ?? []) as unknown as Array<Record<string, unknown>>;
      for (const p of paperRows) {
        paperById.set(String(p.id), p);
      }

      const examIds = Array.from(new Set(paperRows.map((p) => String(p.exam_id))));
      if (examIds.length > 0) {
        const { data: examData, error: eErr } = await supabase
          .from('exams')
          .select(PUBLIC_EXAM_COLUMNS)
          .in('id', examIds);

        if (eErr) {
          throw new Error(`Failed to load exam metadata for bookmarks: ${eErr.message}`);
        }

        for (const e of (examData ?? []) as unknown as Array<Record<string, unknown>>) {
          examById.set(String(e.id), e);
        }
      }
    }

    const entries: BookmarkEntry[] = [];
    for (const bm of bookmarkRows) {
      const q = questionById.get(String(bm.question_id));
      if (!q) continue;
      const p = paperById.get(String(q.paper_id));
      if (!p || p.is_published !== true) continue;
      const e = examById.get(String(p.exam_id));

      entries.push({
        bookmarkId: String(bm.id),
        userId: this.normalizedActorUserId,
        questionId: String(bm.question_id),
        paperId: String(p.id),
        paperTitle: String(p.title),
        paperYear: Number(p.year),
        targetClass: Number(p.target_class),
        examSlug: e?.slug ? String(e.slug) : null,
        examName: e?.name ? String(e.name) : null,
        questionNumber: Number(q.question_number),
        section: String(q.section),
        questionText: String(q.question_text),
        diagramUrl: q.diagram_url ? String(q.diagram_url) : null,
        bookmarkedAt: String(bm.created_at),
      });
    }

    return entries;
  }

  async listBookmarkedQuestionIdsForPaper(
    studentUserId: string,
    paperId: string
  ): Promise<readonly string[]> {
    if (studentUserId.trim() !== this.normalizedActorUserId) {
      throw new AttemptOwnershipError(
        'Authenticated repository actor cannot query paper bookmarks for another student.'
      );
    }

    const supabase = this.getServiceClient(
      'List bookmarked question IDs on a published paper for authenticated student'
    );
    const { data: bmData, error: bmErr } = await supabase
      .from('bookmarked_questions')
      .select(BOOKMARK_COLUMNS)
      .eq('user_id', this.normalizedActorUserId);

    if (bmErr) {
      throw new Error(`Failed to query paper bookmarks: ${bmErr.message}`);
    }

    const bmRows = (bmData ?? []) as unknown as Array<Record<string, unknown>>;
    if (bmRows.length === 0) return [];
    this.assertOwnedBookmarkRows(bmRows);

    const questionIds = Array.from(new Set(bmRows.map((row) => String(row.question_id))));
    const { data: qData, error: qErr } = await supabase
      .from('questions')
      .select('id, paper_id')
      .in('id', questionIds)
      .eq('paper_id', paperId);

    if (qErr) {
      throw new Error(`Failed to resolve bookmarked question IDs for paper: ${qErr.message}`);
    }

    return ((qData ?? []) as unknown as Array<Record<string, unknown>>).map((row) =>
      String(row.id)
    );
  }

  async findBookmarkForStudentQuestion(
    studentUserId: string,
    questionId: string
  ): Promise<StudentBookmarkToggleResultDto> {
    if (studentUserId.trim() !== this.normalizedActorUserId) {
      throw new AttemptOwnershipError(
        'Authenticated repository actor cannot query bookmark status for another student.'
      );
    }
    if (!UUID_REGEX.test(questionId)) {
      throw new InvalidBookmarkInputError('questionId must be a valid UUID.');
    }

    const target = await this.findPublishedQuestionTarget(questionId);
    const supabase = this.getServiceClient(
      'Check question bookmark state for authenticated student'
    );
    const { data, error } = await supabase
      .from('bookmarked_questions')
      .select(BOOKMARK_COLUMNS)
      .eq('user_id', this.normalizedActorUserId)
      .eq('question_id', questionId)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to check bookmark status: ${error.message}`);
    }

    if (!data) {
      return {
        bookmarkId: null,
        questionId,
        paperId: target?.paperId ?? null,
        bookmarked: false,
        bookmarkedAt: null,
      };
    }

    const row = data as unknown as Record<string, unknown>;
    this.assertOwnedBookmarkRows([row]);

    return {
      bookmarkId: String(row.id),
      questionId: String(row.question_id),
      paperId: target?.paperId ?? null,
      bookmarked: true,
      bookmarkedAt: String(row.created_at),
    };
  }

  async findPublishedQuestionTarget(questionId: string): Promise<PracticeQuestionTarget | null> {
    if (!UUID_REGEX.test(questionId)) {
      throw new InvalidBookmarkInputError('questionId must be a valid UUID.');
    }

    const supabase = this.getServiceClient(
      'Verify bookmarked question belongs to a published paper'
    );
    const { data: qData, error: qErr } = await supabase
      .from('questions')
      .select('id, paper_id')
      .eq('id', questionId)
      .maybeSingle();

    if (qErr) {
      throw new Error(`Failed to verify bookmarked question: ${qErr.message}`);
    }
    if (!qData) return null;

    const qRow = qData as unknown as Record<string, unknown>;
    const paperId = String(qRow.paper_id);

    const { data: paperData, error: paperErr } = await supabase
      .from('test_papers')
      .select('id, is_published')
      .eq('id', paperId)
      .maybeSingle();

    if (paperErr) {
      throw new Error(`Failed to verify source paper publication status: ${paperErr.message}`);
    }
    if (!paperData) return null;

    const paperRow = paperData as unknown as Record<string, unknown>;
    return {
      questionId: String(qRow.id),
      paperId,
      isPaperPublished: Boolean(paperRow.is_published),
    };
  }

  async upsertBookmark(
    studentUserId: string,
    questionId: string
  ): Promise<StudentBookmarkToggleResultDto> {
    if (studentUserId.trim() !== this.normalizedActorUserId) {
      throw new AttemptOwnershipError(
        'Authenticated repository actor cannot save a bookmark for another student.'
      );
    }
    if (!UUID_REGEX.test(questionId)) {
      throw new InvalidBookmarkInputError('questionId must be a valid UUID.');
    }

    const supabase = this.getServiceClient(
      'Create or preserve student bookmark for practice question'
    );
    const { data: insertedData, error: insertErr } = await supabase
      .from('bookmarked_questions')
      .upsert(
        {
          user_id: this.normalizedActorUserId,
          question_id: questionId,
        },
        { onConflict: 'user_id,question_id', ignoreDuplicates: true }
      )
      .select(BOOKMARK_COLUMNS)
      .maybeSingle();

    if (insertErr) {
      throw new Error(`Failed to save bookmark: ${insertErr.message}`);
    }

    let resolvedRow = insertedData as unknown as Record<string, unknown> | null;
    if (!resolvedRow) {
      // ON CONFLICT DO NOTHING skipped a duplicate without triggering BEFORE UPDATE; load the existing bookmark.
      const { data: existingData, error: existingErr } = await supabase
        .from('bookmarked_questions')
        .select(BOOKMARK_COLUMNS)
        .eq('user_id', this.normalizedActorUserId)
        .eq('question_id', questionId)
        .maybeSingle();

      if (existingErr || !existingData) {
        throw new Error(
          `Failed to load existing bookmark after duplicate detection: ${existingErr?.message ?? 'no row found'}`
        );
      }
      resolvedRow = existingData as unknown as Record<string, unknown>;
    }

    this.assertOwnedBookmarkRows([resolvedRow]);

    const target = await this.findPublishedQuestionTarget(questionId);
    return {
      bookmarkId: String(resolvedRow.id),
      questionId: String(resolvedRow.question_id),
      paperId: target?.paperId ?? null,
      bookmarked: true,
      bookmarkedAt: String(resolvedRow.created_at),
    };
  }

  async deleteBookmark(
    studentUserId: string,
    questionId: string
  ): Promise<StudentBookmarkToggleResultDto> {
    if (studentUserId.trim() !== this.normalizedActorUserId) {
      throw new AttemptOwnershipError(
        'Authenticated repository actor cannot remove another student bookmark.'
      );
    }
    if (!UUID_REGEX.test(questionId)) {
      throw new InvalidBookmarkInputError('questionId must be a valid UUID.');
    }

    const supabase = this.getServiceClient(
      'Remove student bookmark strictly owned by authenticated student'
    );
    const { error } = await supabase
      .from('bookmarked_questions')
      .delete()
      .eq('user_id', this.normalizedActorUserId)
      .eq('question_id', questionId);

    if (error) {
      throw new Error(`Failed to remove bookmark: ${error.message}`);
    }

    return {
      bookmarkId: null,
      questionId,
      paperId: null,
      bookmarked: false,
      bookmarkedAt: null,
    };
  }
}

export function createStudentBookmarksServiceForUser(
  actorUserId: string
): StudentBookmarksService {
  return new StudentBookmarksService(new SupabaseStudentBookmarksRepository(actorUserId));
}
