import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSafeCoverageReportPayload } from '@/src/application/dto/serverAssertions';
import { InvalidAdminInputError } from '@/src/domain/admin';
import type { CoverageTargetType } from '@/src/domain/admin/coverageReadiness';
import { createAdminCoverageService } from '@/src/infrastructure/supabase/adminRepository';

export async function GET(
  req: NextRequest,
  context: { readonly params: Promise<{ readonly paperId: string }> }
) {
  try {
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const { paperId } = await context.params;
    const rawTargetType =
      req.nextUrl.searchParams.get('targetType')?.trim().toLowerCase() || 'test_paper';
    if (rawTargetType !== 'test_paper' && rawTargetType !== 'source_document') {
      throw new InvalidAdminInputError('targetType must be test_paper or source_document.');
    }

    const detail = await createAdminCoverageService(principal.id).getPaperReadinessDetail(
      principal,
      rawTargetType as CoverageTargetType,
      paperId
    );
    assertSafeCoverageReportPayload(detail);
    return NextResponse.json(detail, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
