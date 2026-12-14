import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { parseCoverageFilterFromSearchParams } from '@/lib/adminCoveragePayload';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSafeCoverageReportPayload } from '@/src/application/dto/serverAssertions';
import { createAdminCoverageService } from '@/src/infrastructure/supabase/adminRepository';

export async function GET(req: NextRequest) {
  try {
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const filter = parseCoverageFilterFromSearchParams(req.nextUrl.searchParams);
    const matrix = await createAdminCoverageService(principal.id).getCoverageMatrix(
      principal,
      filter
    );
    assertSafeCoverageReportPayload(matrix);
    return NextResponse.json(matrix, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
