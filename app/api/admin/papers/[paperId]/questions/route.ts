import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { parseHistoricalPaperLinkQuestionBody } from '@/lib/adminHistoricalPaperPayload';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { createAdminHistoricalPaperService } from '@/src/infrastructure/supabase/adminRepository';

export async function POST(
  req: NextRequest,
  context: { readonly params: Promise<{ readonly paperId: string }> }
) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'manage_historical_papers');
    const { paperId } = await context.params;

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const parsed = parseHistoricalPaperLinkQuestionBody(rawBody);
    const provenance = await createAdminHistoricalPaperService(
      principal.id
    ).linkQuestionToPaper(principal, {
      paperId,
      questionId: parsed.questionId,
      questionNumber: parsed.questionNumber,
    });

    const payload = { provenance };
    assertSafeStudentPayload(payload);
    return NextResponse.json(payload, {
      status: 201,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
