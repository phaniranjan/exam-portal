import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { createAdminMockService } from '@/src/infrastructure/supabase/adminRepository';

export async function GET(
  req: NextRequest,
  context: { readonly params: Promise<{ readonly paperId: string }> }
) {
  try {
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const { paperId } = await context.params;
    const detail = await createAdminMockService(principal.id).getGeneratedMockDetail(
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
