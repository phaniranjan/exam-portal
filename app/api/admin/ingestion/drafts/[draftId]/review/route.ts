import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { parseDraftReviewBody } from '@/lib/adminIngestionPayload';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { createAdminIngestionService } from '@/src/infrastructure/supabase/adminRepository';

export async function POST(
  req: NextRequest,
  context: { readonly params: Promise<{ readonly draftId: string }> }
) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const { draftId } = await context.params;

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const parsed = parseDraftReviewBody(rawBody);
    const service = createAdminIngestionService(principal.id);

    if (parsed.action === 'promote') {
      const version = await service.promoteApprovedDraft(principal, {
        draftId,
        subjectId: parsed.subjectId ?? '',
        sectionId: parsed.sectionId ?? '',
        topicLabel: parsed.topicLabel,
        difficulty: parsed.difficulty,
      });
      const payload = { version };
      assertSafeStudentPayload(payload);
      return NextResponse.json(payload, {
        status: 201,
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    const updated = await service.reviewDraft(principal, {
      draftId,
      action: parsed.action,
      reviewNotes: parsed.reviewNotes,
      expectedUpdatedAt: parsed.expectedUpdatedAt,
    });

    return NextResponse.json(
      { draft: updated },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
