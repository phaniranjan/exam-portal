import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { createAdminIngestionService } from '@/src/infrastructure/supabase/adminRepository';

export async function GET(req: NextRequest) {
  try {
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const sp = req.nextUrl.searchParams;
    const queue = await createAdminIngestionService(principal.id).listDraftQueue(principal, {
      sourceDocumentId: sp.get('sourceDocumentId')?.trim() || undefined,
      batchId: sp.get('batchId')?.trim() || undefined,
      reviewStatus: sp.get('reviewStatus')?.trim() || undefined,
    });
    return NextResponse.json(queue, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
