import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import {
  parseOptionalTargetClassParam,
  parsePositiveBoundedLimit,
} from '@/lib/adminIngestionPayload';
import { assertSafeIngestionReportPayload } from '@/src/application/dto/serverAssertions';
import { createAdminIngestionService } from '@/src/infrastructure/supabase/adminRepository';

export async function GET(req: NextRequest) {
  try {
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const sp = req.nextUrl.searchParams;

    const history = await createAdminIngestionService(principal.id).getAuditHistory(principal, {
      batchId: sp.get('batchId')?.trim() || undefined,
      sourceDocumentId: sp.get('sourceDocumentId')?.trim() || undefined,
      examId: sp.get('examId')?.trim() || undefined,
      targetClass: parseOptionalTargetClassParam(sp.get('targetClass')),
      action: sp.get('action')?.trim() || undefined,
      actorUserId: sp.get('actorUserId')?.trim() || undefined,
      from: sp.get('from')?.trim() || undefined,
      to: sp.get('to')?.trim() || undefined,
      cursor: sp.get('cursor')?.trim() || undefined,
      limit: parsePositiveBoundedLimit(sp.get('limit'), 50, 100),
    });

    assertSafeIngestionReportPayload(history);
    return NextResponse.json(history, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
