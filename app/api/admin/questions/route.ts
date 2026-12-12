import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { parseAuthorQuestionBody } from '@/lib/adminQuestionPayload';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { createAdminAuthoringService } from '@/src/infrastructure/supabase/adminRepository';

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'author_questions');

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const parsed = parseAuthorQuestionBody(rawBody);
    const created = await createAdminAuthoringService(principal.id).createQuestion(
      principal,
      parsed
    );

    return NextResponse.json(created, {
      status: 201,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
