import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { parseDraftEditBody } from '@/lib/adminIngestionPayload';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { createAdminIngestionService } from '@/src/infrastructure/supabase/adminRepository';

export async function PATCH(
  req: NextRequest,
  context: { readonly params: Promise<{ readonly draftId: string }> }
) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'manage_ingestion');
    const { draftId } = await context.params;

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const parsed = parseDraftEditBody(rawBody);
    const updated = await createAdminIngestionService(principal.id).reviewDraft(principal, {
      draftId,
      action: 'edit',
      edits: parsed.edits,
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
