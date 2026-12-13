import { NextRequest, NextResponse } from 'next/server';
import {
  authenticateStudentRequest,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  InvalidStudentAnalyticsFilterError,
  type StudentPerformanceSummaryFilterInput,
} from '@/src/application/services/studentAnalyticsService';
import { createStudentAnalyticsServiceForUser } from '@/src/infrastructure/supabase/studentAnalyticsRepository';

function parseAnalyticsQueryFilters(
  req: NextRequest
): StudentPerformanceSummaryFilterInput {
  const sp = req.nextUrl.searchParams;
  const rawTargetClass = sp.get('targetClass');

  let targetClass: 6 | 9 | undefined;
  if (rawTargetClass !== null && rawTargetClass.trim() !== '') {
    if (rawTargetClass.trim() === '6') targetClass = 6;
    else if (rawTargetClass.trim() === '9') targetClass = 9;
    else throw new InvalidStudentAnalyticsFilterError('targetClass must be 6 or 9.');
  }

  const examSlug = sp.get('examSlug')?.trim() || undefined;

  return {
    examSlug,
    targetClass,
  };
}

export async function GET(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      throw new StudentAuthConfigurationError(
        'Student analytics summary service is not configured.'
      );
    }

    // Derive student identity strictly from verified opaque session cookie.
    const actor = await authenticateStudentRequest(req);
    const filters = parseAnalyticsQueryFilters(req);

    const service = createStudentAnalyticsServiceForUser(actor.student.id);
    const summary = await service.getPerformanceSummary(actor.student, filters);

    assertSafeStudentPayload(summary);

    return NextResponse.json(summary, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    if (err instanceof InvalidStudentAnalyticsFilterError) {
      return NextResponse.json(
        { error: err.message },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    const errResponse = toSubmissionErrorResponse(err);
    errResponse.headers.set('Cache-Control', 'no-store');
    return errResponse;
  }
}
