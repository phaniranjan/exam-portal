import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { parseHistoricalPaperLifecycleBody } from '@/lib/adminHistoricalPaperPayload';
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
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const { paperId } = await context.params;

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const parsed = parseHistoricalPaperLifecycleBody(rawBody);
    const updated = await createAdminHistoricalPaperService(
      principal.id
    ).transitionPaperLifecycle(principal, {
      paperId,
      expectedStatus: parsed.expectedStatus,
      action: parsed.action,
      reviewNotes: parsed.reviewNotes,
    });

    const payload = { paper: updated };
    assertSafeStudentPayload(payload);
    return NextResponse.json(payload, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
