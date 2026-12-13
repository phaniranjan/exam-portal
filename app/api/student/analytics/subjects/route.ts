import { NextRequest, NextResponse } from 'next/server';
import {
  authenticateStudentRequest,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  InvalidStudentSubjectAnalyticsFilterError,
  type StudentSubjectAnalyticsFilterInput,
} from '@/src/application/services/studentSubjectAnalyticsService';
import { createStudentSubjectAnalyticsServiceForUser } from '@/src/infrastructure/supabase/studentSubjectAnalyticsRepository';

function parseSubjectAnalyticsFilters(
  req: NextRequest
): StudentSubjectAnalyticsFilterInput {
  const sp = req.nextUrl.searchParams;

  const rawTargetClass = sp.get('targetClass');
  let targetClass: 6 | 9 | undefined;
  if (rawTargetClass !== null && rawTargetClass.trim() !== '') {
    if (rawTargetClass.trim() === '6') targetClass = 6;
    else if (rawTargetClass.trim() === '9') targetClass = 9;
    else throw new InvalidStudentSubjectAnalyticsFilterError('targetClass must be 6 or 9.');
  }

  const rawLimit = sp.get('trendLimit');
  let trendLimit: number | undefined;
  if (rawLimit !== null && rawLimit.trim() !== '') {
    const parsed = Number(rawLimit.trim());
    if (!Number.isInteger(parsed)) {
      throw new InvalidStudentSubjectAnalyticsFilterError(
        'trendLimit must be an integer.'
      );
    }
    trendLimit = parsed;
  }

  const examSlug = sp.get('examSlug')?.trim() || undefined;
  const fromDate = sp.get('fromDate')?.trim() || undefined;
  const toDate = sp.get('toDate')?.trim() || undefined;

  return {
    examSlug,
    targetClass,
    fromDate,
    toDate,
    trendLimit,
  };
}

export async function GET(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      throw new StudentAuthConfigurationError(
        'Student subject analytics service is not configured.'
      );
    }

    // Derive student identity strictly from verified opaque session cookie.
    const actor = await authenticateStudentRequest(req);
    const filters = parseSubjectAnalyticsFilters(req);

    const service = createStudentSubjectAnalyticsServiceForUser(actor.student.id);
    const analytics = await service.getSubjectAnalytics(actor.student, filters);

    assertSafeStudentPayload(analytics);

    return NextResponse.json(analytics, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    if (err instanceof InvalidStudentSubjectAnalyticsFilterError) {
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
