import { NextRequest, NextResponse } from 'next/server';
import {
  authenticateStudentRequest,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertNoSessionTokenLeak } from '@/src/application/dto/serverAssertions';
import { createStudentResultsServiceForUser } from '@/src/infrastructure/supabase/studentResultsRepository';

interface RouteContext {
  params: Promise<{ attemptId: string }>;
}

export async function GET(req: NextRequest, context: RouteContext) {
  try {
    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      throw new StudentAuthConfigurationError('Student results service is not configured.');
    }

    const actor = await authenticateStudentRequest(req);
    const { attemptId } = await context.params;
    const normalizedAttemptId = attemptId?.trim() ?? '';
    if (!normalizedAttemptId) {
      return NextResponse.json({ error: 'attemptId is required.' }, { status: 400 });
    }

    const service = createStudentResultsServiceForUser(actor.student.id);
    const detail = await service.getAttemptResultDetail(actor.student, normalizedAttemptId);

    assertNoSessionTokenLeak(detail);

    return NextResponse.json(detail, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toSubmissionErrorResponse(err);
  }
}
