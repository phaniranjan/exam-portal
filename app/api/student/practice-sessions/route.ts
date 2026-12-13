import { NextRequest, NextResponse } from 'next/server';
import {
  assertBodyClaimedUserIdMatchesActor,
  assertSameOriginForCookieMutation,
} from '@/lib/authServer';
import { authenticateStudentRequest } from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { assertNoAnswerKeyLeak } from '@/src/application/dto/serverAssertions';
import { createStudentPracticeSessionServiceForUser } from '@/src/infrastructure/supabase/studentPracticeSessionRepository';

export interface StartPracticeSessionRequestBody {
  examSlug?: string;
  subjectId?: string;
  targetClass?: 6 | 9;
  questionCount?: number;
  intent?: 'start' | 'resume';
  expectedSessionId?: string;
  userId?: unknown;
  studentId?: unknown;
  studentUserId?: unknown;
}

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req);

    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      return NextResponse.json(
        { error: 'Practice session service is not configured.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const actor = await authenticateStudentRequest(req);

    let body: StartPracticeSessionRequestBody;
    try {
      body = (await req.json()) as StartPracticeSessionRequestBody;
    } catch {
      return NextResponse.json(
        { error: 'Invalid JSON request body.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    assertBodyClaimedUserIdMatchesActor(actor.student.id, body);

    if (
      body.intent !== undefined &&
      body.intent !== 'start' &&
      body.intent !== 'resume'
    ) {
      return NextResponse.json(
        { error: 'intent must be "start" or "resume".' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const service = createStudentPracticeSessionServiceForUser(actor.student.id);
    const result = await service.startOrResumeSession(actor.student, {
      examSlug: typeof body.examSlug === 'string' ? body.examSlug : undefined,
      subjectId: typeof body.subjectId === 'string' ? body.subjectId : undefined,
      targetClass: body.targetClass,
      questionCount: body.questionCount,
      intent: body.intent,
      expectedSessionId:
        typeof body.expectedSessionId === 'string' ? body.expectedSessionId : undefined,
    });

    assertNoAnswerKeyLeak(result, 'practiceSessionStart');

    return NextResponse.json(result, {
      status: result.resumed ? 200 : 201,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    const errRes = toSubmissionErrorResponse(err);
    errRes.headers.set('Cache-Control', 'no-store');
    return errRes;
  }
}
