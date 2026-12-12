import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { createAdminFoundationService } from '@/src/infrastructure/supabase/adminRepository';

export async function PATCH(
  req: NextRequest,
  context: { readonly params: Promise<{ sectionId: string }> }
) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'manage_taxonomy');
    const { sectionId } = await context.params;

    const body = (await req.json().catch(() => ({}))) as { isActive?: unknown };
    if (typeof body.isActive !== 'boolean') {
      return NextResponse.json({ error: 'isActive boolean is required.' }, { status: 400 });
    }

    const updated = await createAdminFoundationService(principal.id).setExamSectionActive(
      principal,
      sectionId ?? '',
      body.isActive
    );
    assertSafeStudentPayload(updated);

    return NextResponse.json(
      { section: updated },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
