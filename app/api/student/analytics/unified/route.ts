import { NextRequest, NextResponse } from 'next/server';
import {
  authenticateStudentRequest,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import type { UnifiedActivitySourceFilter } from '@/src/application/dto/unifiedStudentAnalytics';
import { InvalidUnifiedAnalyticsFilterError } from '@/src/application/services/unifiedStudentAnalyticsService';
import { createUnifiedStudentAnalyticsServiceForUser } from '@/src/infrastructure/supabase/unifiedStudentAnalyticsRepository';

export async function GET(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      throw new StudentAuthConfigurationError('Unified student analytics service is not configured.');
    }

    const actor = await authenticateStudentRequest(req);
    const params = req.nextUrl.searchParams;

    const examSlug = params.get('examSlug')?.trim() || undefined;
    const rawTargetClass = params.get('targetClass')?.trim();
    let targetClass: 6 | 9 | undefined;
    if (rawTargetClass) {
      const parsed = Number(rawTargetClass);
      if (parsed !== 6 && parsed !== 9) {
        throw new InvalidUnifiedAnalyticsFilterError('targetClass query parameter must be 6 or 9.');
      }
      targetClass = parsed;
    }

    const subjectId = params.get('subjectId')?.trim() || undefined;
    const rawActivityKind = params.get('activityKind')?.trim();
    let activityKind: UnifiedActivitySourceFilter | undefined;
    if (rawActivityKind) {
      if (
        rawActivityKind !== 'ALL' &&
        rawActivityKind !== 'MOCK_ONLY' &&
        rawActivityKind !== 'PRACTICE_ONLY'
      ) {
        throw new InvalidUnifiedAnalyticsFilterError(
          'activityKind query parameter must be ALL, MOCK_ONLY, or PRACTICE_ONLY.'
        );
      }
      activityKind = rawActivityKind;
    }

    const fromDate = params.get('fromDate')?.trim() || undefined;
    const toDate = params.get('toDate')?.trim() || undefined;

    const rawLimit = params.get('limit')?.trim();
    let limit: number | undefined;
    if (rawLimit) {
      const parsedLimit = Number(rawLimit);
      if (!Number.isInteger(parsedLimit)) {
        throw new InvalidUnifiedAnalyticsFilterError('limit query parameter must be an integer.');
      }
      limit = parsedLimit;
    }

    const cursor = params.get('cursor')?.trim() || undefined;

    const service = createUnifiedStudentAnalyticsServiceForUser(actor.student.id);
    const analytics = await service.getUnifiedAnalytics(actor.student, {
      examSlug,
      targetClass,
      subjectId,
      activityKind,
      fromDate,
      toDate,
      limit,
      cursor,
    });

    assertSafeStudentPayload(analytics, 'unifiedStudentAnalytics');

    return NextResponse.json(analytics, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    const errRes = toSubmissionErrorResponse(err);
    errRes.headers.set('Cache-Control', 'no-store');
    return errRes;
  }
}
