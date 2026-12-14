import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import {
  parseOptionalTargetClassParam,
  parsePositiveBoundedLimit,
} from '@/lib/adminIngestionPayload';
import { assertSafeIngestionReportPayload } from '@/src/application/dto/serverAssertions';
import { InvalidAdminInputError } from '@/src/domain/admin';
import type { IngestionQualityReportScope } from '@/src/domain/admin/ingestion';
import { createAdminIngestionService } from '@/src/infrastructure/supabase/adminRepository';

export async function GET(req: NextRequest) {
  try {
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const sp = req.nextUrl.searchParams;
    const rawScope = sp.get('scope')?.trim().toLowerCase() || 'batch';
    if (rawScope !== 'batch' && rawScope !== 'document' && rawScope !== 'exam') {
      throw new InvalidAdminInputError('scope must be batch, document, or exam.');
    }

    const report = await createAdminIngestionService(principal.id).getQualityReport(principal, {
      batchId: sp.get('batchId')?.trim() || undefined,
      sourceDocumentId: sp.get('sourceDocumentId')?.trim() || undefined,
      examId: sp.get('examId')?.trim() || undefined,
      targetClass: parseOptionalTargetClassParam(sp.get('targetClass')),
      from: sp.get('from')?.trim() || undefined,
      to: sp.get('to')?.trim() || undefined,
      scope: rawScope as IngestionQualityReportScope,
      breakdownLimit: parsePositiveBoundedLimit(sp.get('breakdownLimit'), 50, 100),
    });

    assertSafeIngestionReportPayload(report);
    return NextResponse.json(report, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
