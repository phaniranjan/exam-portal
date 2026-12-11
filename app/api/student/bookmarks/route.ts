import { NextRequest, NextResponse } from 'next/server';
import {
  assertBodyClaimedUserIdMatchesActor,
  assertSameOriginForCookieMutation,
} from '@/lib/authServer';
import {
  authenticateStudentRequest,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import type { BookmarkContextMode } from '@/src/domain/bookmarks';
import { createStudentBookmarksServiceForUser } from '@/src/infrastructure/supabase/studentBookmarksRepository';

interface BookmarkMutationBody {
  questionId?: unknown;
  mode?: unknown;
  userId?: unknown;
  studentId?: unknown;
  studentUserId?: unknown;
}

function parseContextMode(raw: unknown): BookmarkContextMode {
  if (raw === 'active_exam' || raw === 'post_evaluation_review' || raw === 'practice') {
    return raw;
  }
  return 'practice';
}

export async function GET(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      throw new StudentAuthConfigurationError('Student bookmarks service is not configured.');
    }

    const actor = await authenticateStudentRequest(req);
    const examSlug = req.nextUrl.searchParams.get('examSlug')?.trim() || undefined;
    const paperId = req.nextUrl.searchParams.get('paperId')?.trim() || undefined;
    const section = req.nextUrl.searchParams.get('section')?.trim() || undefined;
    const searchQuery = req.nextUrl.searchParams.get('q')?.trim() || undefined;

    const service = createStudentBookmarksServiceForUser(actor.student.id);
    const list = await service.listBookmarks(actor.student, {
      examSlug,
      paperId,
      section,
      searchQuery,
    });

    assertSafeStudentPayload(list);

    return NextResponse.json(list, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toSubmissionErrorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req);

    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      throw new StudentAuthConfigurationError('Student bookmarks service is not configured.');
    }

    const actor = await authenticateStudentRequest(req);

    let body: BookmarkMutationBody;
    try {
      body = (await req.json()) as BookmarkMutationBody;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    assertBodyClaimedUserIdMatchesActor(actor.student.id, body as Record<string, unknown>);

    const questionId = typeof body.questionId === 'string' ? body.questionId.trim() : '';
    const mode = parseContextMode(body.mode);

    const service = createStudentBookmarksServiceForUser(actor.student.id);
    const result = await service.addBookmark(actor.student, {
      questionId,
      mode,
    });

    assertSafeStudentPayload(result);

    return NextResponse.json(result, {
      status: 201,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toSubmissionErrorResponse(err);
  }
}
