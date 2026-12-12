import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { createAdminAuthoringService } from '@/src/infrastructure/supabase/adminRepository';

export async function GET(
  req: NextRequest,
  context: { readonly params: Promise<{ questionId: string }> }
) {
  try {
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const { questionId } = await context.params;
    const detail = await createAdminAuthoringService(principal.id).getQuestionDetail(
      principal,
      questionId ?? ''
    );

    return NextResponse.json(detail, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
