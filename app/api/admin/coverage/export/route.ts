import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { parseCoverageFilterFromSearchParams } from '@/lib/adminCoveragePayload';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { createAdminCoverageService } from '@/src/infrastructure/supabase/adminRepository';

export async function GET(req: NextRequest) {
  try {
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const filter = parseCoverageFilterFromSearchParams(req.nextUrl.searchParams);
    const exported = await createAdminCoverageService(principal.id).exportCoverageCsv(
      principal,
      filter
    );
    return new NextResponse(exported.csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${exported.filename}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
