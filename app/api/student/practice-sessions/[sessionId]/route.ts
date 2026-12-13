import { NextRequest, NextResponse } from 'next/server';
import { authenticateStudentRequest } from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { assertNoAnswerKeyLeak } from '@/src/application/dto/serverAssertions';
import { createStudentPracticeSessionServiceForUser } from '@/src/infrastructure/supabase/studentPracticeSessionRepository';

interface RouteContext {
  params: Promise<{ sessionId: string }>;
}

export async function GET(req: NextRequest, context: RouteContext) {
  try {
    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      return NextResponse.json(
        { error: 'Practice session service is not configured.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const actor = await authenticateStudentRequest(req);
    const { sessionId } = await context.params;
    const normalizedSessionId = sessionId?.trim();
    if (!normalizedSessionId) {
      return NextResponse.json(
        { error: 'sessionId is required.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const service = createStudentPracticeSessionServiceForUser(actor.student.id);
    const bundle = await service.getSessionBundle(actor.student, normalizedSessionId);

    if (bundle.status !== 'EVALUATED') {
      assertNoAnswerKeyLeak(bundle, 'practiceSessionBundle');
    }

    return NextResponse.json(bundle, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    const errRes = toSubmissionErrorResponse(err);
    errRes.headers.set('Cache-Control', 'no-store');
    return errRes;
  }
}
