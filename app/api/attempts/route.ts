import { NextRequest, NextResponse } from 'next/server';
import {
  assertBodyClaimedUserIdMatchesActor,
  assertSameOriginForCookieMutation,
} from '@/lib/authServer';
import { authenticateStudentRequest } from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { createSubmissionServiceForUser } from '@/src/infrastructure/supabase/attemptSubmissionRepository';

export interface StartAttemptRequestBody {
  paperId: string;
  intent?: 'start' | 'resume';
  expectedAttemptId?: string;
  userId?: unknown;
  studentId?: unknown;
  studentUserId?: unknown;
}

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req);

    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      return NextResponse.json(
        { error: 'Exam attempt service is not configured.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const actor = await authenticateStudentRequest(req);

    let body: Partial<StartAttemptRequestBody>;
    try {
      body = (await req.json()) as Partial<StartAttemptRequestBody>;
    } catch {
      return NextResponse.json(
        { error: 'Invalid JSON request body.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    assertBodyClaimedUserIdMatchesActor(actor.student.id, body);

    const paperId = typeof body.paperId === 'string' ? body.paperId.trim() : '';
    if (!paperId) {
      return NextResponse.json(
        { error: 'paperId is required.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    let intent: 'start' | 'resume' | undefined;
    if (body.intent !== undefined) {
      if (body.intent !== 'start' && body.intent !== 'resume') {
        return NextResponse.json(
          { error: 'intent must be "start" or "resume".' },
          { status: 400, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      intent = body.intent;
    }

    const expectedAttemptId =
      typeof body.expectedAttemptId === 'string' && body.expectedAttemptId.trim()
        ? body.expectedAttemptId.trim()
        : undefined;

    if (intent === 'resume' && !expectedAttemptId) {
      return NextResponse.json(
        { error: 'expectedAttemptId is required when intent is "resume".' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const service = createSubmissionServiceForUser(actor.student.id);
    const started = await service.startOrResumeAttempt({
      actorUserId: actor.student.id,
      actorTargetClass: actor.student.targetClass,
      paperIdentifier: paperId,
      intent,
      expectedAttemptId,
    });

    return NextResponse.json(started, {
      status: started.resumed ? 200 : 201,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    const res = toSubmissionErrorResponse(err);
    res.headers.set('Cache-Control', 'no-store');
    return res;
  }
}
