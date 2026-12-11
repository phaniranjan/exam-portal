import { NextRequest, NextResponse } from 'next/server';
import {
  authenticateStudentRequest,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { createStudentResultsServiceForUser } from '@/src/infrastructure/supabase/studentResultsRepository';

export async function GET(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      throw new StudentAuthConfigurationError('Student results service is not configured.');
    }

    // Derive student identity exclusively from opaque student session cookie.
    const actor = await authenticateStudentRequest(req);
    const examSlug = req.nextUrl.searchParams.get('examSlug')?.trim() || undefined;
    const paperId = req.nextUrl.searchParams.get('paperId')?.trim() || undefined;

    const service = createStudentResultsServiceForUser(actor.student.id);
    const history = await service.getResultsHistory(actor.student, {
      examSlug,
      paperId,
    });

    assertSafeStudentPayload(history);

    return NextResponse.json(history, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toSubmissionErrorResponse(err);
  }
}
