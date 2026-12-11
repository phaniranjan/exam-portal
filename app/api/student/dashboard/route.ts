import { NextRequest, NextResponse } from 'next/server';
import {
  authenticateStudentRequest,
  StudentAuthConfigurationError,
  toStudentAuthErrorResponse,
} from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { createStudentDashboardService } from '@/src/infrastructure/supabase/studentDashboardRepository';

export async function GET(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      throw new StudentAuthConfigurationError('Student dashboard service is not configured.');
    }

    // Authenticate exclusively via opaque HTTP-only student session cookie.
    // Query parameters such as ?studentId=... are never used as an authorization source.
    const actor = await authenticateStudentRequest(req);
    const dashboard = await createStudentDashboardService().getDashboard({
      expiresAt: actor.expiresAt,
      student: actor.student,
    });

    assertSafeStudentPayload(dashboard);

    return NextResponse.json(dashboard, {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return toStudentAuthErrorResponse(err);
  }
}
