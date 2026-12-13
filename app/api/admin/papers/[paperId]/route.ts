import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { parseHistoricalPaperUpdateBody } from '@/lib/adminHistoricalPaperPayload';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { createAdminHistoricalPaperService } from '@/src/infrastructure/supabase/adminRepository';

export async function GET(
  req: NextRequest,
  context: { readonly params: Promise<{ readonly paperId: string }> }
) {
  try {
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const { paperId } = await context.params;
    const detail = await createAdminHistoricalPaperService(principal.id).getPaperDetail(
      principal,
      paperId
    );

    assertSafeStudentPayload(detail);
    return NextResponse.json(detail, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}

export async function PATCH(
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

    const parsed = parseHistoricalPaperUpdateBody(rawBody);
    const updated = await createAdminHistoricalPaperService(principal.id).updatePaper(
      principal,
      {
        paperId,
        ...parsed,
      }
    );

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
