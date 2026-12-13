import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { parseAuthorQuestionBody } from '@/lib/adminQuestionPayload';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { InvalidAdminInputError } from '@/src/domain/admin';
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

    const rawExpectedVersion = record.expectedLatestVersionNumber;
    const expectedLatestVersionNumber =
      typeof rawExpectedVersion === 'number'
        ? rawExpectedVersion
        : typeof rawExpectedVersion === 'string' && rawExpectedVersion.trim() !== ''
          ? Number(rawExpectedVersion)
          : NaN;

    if (!Number.isInteger(expectedLatestVersionNumber) || expectedLatestVersionNumber < 1) {
      throw new InvalidAdminInputError(
        'expectedLatestVersionNumber is required and must be a positive integer.'
      );
    }

    const parsed = parseAuthorQuestionBody(rawBody);
    const created = await createAdminAuthoringService(principal.id).createNewVersion(principal, {
      ...parsed,
      questionId: questionId ?? '',
      baseVersionId: typeof record.baseVersionId === 'string' ? record.baseVersionId : '',
      expectedLatestVersionNumber,
    });

    return NextResponse.json(created, {
      status: 201,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
