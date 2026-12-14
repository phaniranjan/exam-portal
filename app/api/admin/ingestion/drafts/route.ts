import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import {
  parseOptionalTargetClassParam,
  parsePositiveBoundedLimit,
} from '@/lib/adminIngestionPayload';
import { createAdminIngestionService } from '@/src/infrastructure/supabase/adminRepository';

export async function GET(req: NextRequest) {
  try {
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const sp = req.nextUrl.searchParams;
    const rawHasBlocking = sp.get('hasBlockingErrors')?.trim();
    const hasBlockingErrors =
      rawHasBlocking === 'true' ? true : rawHasBlocking === 'false' ? false : undefined;
    const rawOffset = sp.get('offset')?.trim();
    const offset = rawOffset ? Math.max(0, Number(rawOffset)) : undefined;

    const queue = await createAdminIngestionService(principal.id).listDraftQueue(principal, {
      sourceDocumentId: sp.get('sourceDocumentId')?.trim() || undefined,
      batchId: sp.get('batchId')?.trim() || undefined,
      reviewStatus: sp.get('reviewStatus')?.trim() || undefined,
      examId: sp.get('examId')?.trim() || undefined,
      targetClass: parseOptionalTargetClassParam(sp.get('targetClass')),
      hasBlockingErrors,
      limit: parsePositiveBoundedLimit(sp.get('limit'), 100, 100),
      offset: Number.isFinite(offset) ? offset : undefined,
    });
    return NextResponse.json(queue, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
