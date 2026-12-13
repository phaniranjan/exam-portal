import { NextRequest, NextResponse } from 'next/server';
import {
  authenticateStudentRequest,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeLearningPlanPayload } from '@/src/application/dto/serverAssertions';
import {
  InvalidLearningPlanRequestError,
  LearningPlanExamClassMismatchError,
  LearningPlanUnsupportedExamError,
  type LearningPrioritiesRequestInput,
} from '@/src/application/services/studentLearningPlanService';
import { createStudentLearningPlanServiceForUser } from '@/src/infrastructure/supabase/studentLearningPlanRepository';

function parseLearningPrioritiesQuery(req: NextRequest): LearningPrioritiesRequestInput {
  const sp = req.nextUrl.searchParams;
  const rawTargetClass = sp.get('targetClass');

  let targetClass: 6 | 9 | undefined;
  if (rawTargetClass !== null && rawTargetClass.trim() !== '') {
    if (rawTargetClass.trim() === '6') targetClass = 6;
    else if (rawTargetClass.trim() === '9') targetClass = 9;
    else throw new InvalidLearningPlanRequestError('targetClass must be 6 or 9.');
  }

  return {
    examSlug: sp.get('examSlug')?.trim() || undefined,
    targetClass,
  };
}

export async function GET(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      throw new StudentAuthConfigurationError(
        'Student learning plan service is not configured.'
      );
    }

    // Derive student identity strictly from verified opaque session cookie.
    // Query params like ?studentId=... are never authoritative.
    const actor = await authenticateStudentRequest(req);
    const query = parseLearningPrioritiesQuery(req);

    const service = createStudentLearningPlanServiceForUser(actor.student.id);
    const priorities = await service.getLearningPriorities(actor.student, query);

    assertSafeLearningPlanPayload(priorities);

    return NextResponse.json(priorities, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    if (err instanceof InvalidLearningPlanRequestError) {
      return NextResponse.json(
        { error: err.message },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    if (err instanceof LearningPlanUnsupportedExamError) {
      return NextResponse.json(
        { error: err.message },
        { status: 404, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    if (err instanceof LearningPlanExamClassMismatchError) {
      return NextResponse.json(
        { error: err.message },
        { status: 422, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    const errResponse = toSubmissionErrorResponse(err);
    errResponse.headers.set('Cache-Control', 'no-store');
    return errResponse;
  }
}
