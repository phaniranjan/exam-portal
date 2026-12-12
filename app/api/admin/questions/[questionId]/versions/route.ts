import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { parseAuthorQuestionBody } from '@/lib/adminQuestionPayload';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { createAdminAuthoringService } from '@/src/infrastructure/supabase/adminRepository';

export async function POST(
  req: NextRequest,
  context: { readonly params: Promise<{ questionId: string }> }
) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'author_questions');
    const { questionId } = await context.params;

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const record =
      rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
        ? (rawBody as Record<string, unknown>)
        : {};

    const parsed = parseAuthorQuestionBody(rawBody);
    const created = await createAdminAuthoringService(principal.id).createNewVersion(principal, {
      ...parsed,
      questionId: questionId ?? '',
      baseVersionId: typeof record.baseVersionId === 'string' ? record.baseVersionId : '',
      expectedLatestVersionNumber:
        record.expectedLatestVersionNumber === undefined ||
        record.expectedLatestVersionNumber === null ||
        record.expectedLatestVersionNumber === ''
          ? undefined
          : Number(record.expectedLatestVersionNumber),
    });

    return NextResponse.json(created, {
      status: 201,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
