import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { parseVerifyClassificationBody } from '@/lib/adminCoveragePayload';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeCoverageReportPayload } from '@/src/application/dto/serverAssertions';
import { createAdminCoverageService } from '@/src/infrastructure/supabase/adminRepository';

export async function POST(
  req: NextRequest,
  context: { readonly params: Promise<{ readonly draftId: string }> }
) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'review_extracted_questions');
    const { draftId } = await context.params;

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const parsed = parseVerifyClassificationBody(rawBody);
    const verified = await createAdminCoverageService(principal.id).verifyDraftClassification(
      principal,
      {
        draftId,
        subjectId: parsed.subjectId,
        sectionId: parsed.sectionId,
        topicLabel: parsed.topicLabel,
        notes: parsed.notes,
      }
    );
    assertSafeCoverageReportPayload(verified);
    return NextResponse.json(verified, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
