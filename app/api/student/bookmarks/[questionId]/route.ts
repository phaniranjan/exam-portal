import { NextRequest, NextResponse } from 'next/server';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import {
  authenticateStudentRequest,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import type { BookmarkContextMode } from '@/src/domain/bookmarks';
import { createStudentBookmarksServiceForUser } from '@/src/infrastructure/supabase/studentBookmarksRepository';

interface QuestionBookmarkRouteContext {
  readonly params: Promise<{ questionId: string }>;
}

function parseModeParam(raw: string | null): BookmarkContextMode {
  if (raw === 'active_exam' || raw === 'post_evaluation_review' || raw === 'practice') {
    return raw;
  }
  return 'practice';
}

export async function GET(req: NextRequest, context: QuestionBookmarkRouteContext) {
  try {
    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      throw new StudentAuthConfigurationError('Student bookmarks service is not configured.');
    }

    const actor = await authenticateStudentRequest(req);
    const { questionId } = await context.params;

    const service = createStudentBookmarksServiceForUser(actor.student.id);
    const status = await service.getBookmarkStatus(actor.student, questionId ?? '');

    assertSafeStudentPayload(status);

    return NextResponse.json(status, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toSubmissionErrorResponse(err);
  }
}

export async function DELETE(req: NextRequest, context: QuestionBookmarkRouteContext) {
  try {
    assertSameOriginForCookieMutation(req);

    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      throw new StudentAuthConfigurationError('Student bookmarks service is not configured.');
    }

    const actor = await authenticateStudentRequest(req);
    const { questionId } = await context.params;
    const mode = parseModeParam(req.nextUrl.searchParams.get('mode'));

    const service = createStudentBookmarksServiceForUser(actor.student.id);
    const result = await service.removeBookmark(actor.student, {
      questionId: questionId ?? '',
      mode,
    });

    assertSafeStudentPayload(result);

    return NextResponse.json(result, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toSubmissionErrorResponse(err);
  }
}
