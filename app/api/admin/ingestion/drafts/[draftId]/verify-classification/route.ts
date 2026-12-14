import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeCoverageReportPayload } from '@/src/application/dto/serverAssertions';
import { InvalidAdminInputError } from '@/src/domain/admin';
import { createAdminCoverageService } from '@/src/infrastructure/supabase/adminRepository';

export async function POST(
  req: NextRequest,
  context: { readonly params: Promise<{ readonly draftId: string }> }
) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'review_extracted_questions');
    const { draftId } = await context.params;

    let body: {
      subjectId?: unknown;
      sectionId?: unknown;
      topicLabel?: unknown;
      notes?: unknown;
    };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    if (
      typeof body.subjectId !== 'string' ||
      typeof body.sectionId !== 'string' ||
      typeof body.topicLabel !== 'string'
    ) {
      throw new InvalidAdminInputError('subjectId, sectionId, and topicLabel strings are required.');
    }

    const verified = await createAdminCoverageService(principal.id).verifyDraftClassification(
      principal,
      {
        draftId,
        subjectId: body.subjectId,
        sectionId: body.sectionId,
        topicLabel: body.topicLabel,
        notes: typeof body.notes === 'string' ? body.notes : null,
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
