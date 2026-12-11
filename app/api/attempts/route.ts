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
        { status: 503 }
      );
    }

    const actor = await authenticateStudentRequest(req);

    let body: Partial<StartAttemptRequestBody>;
    try {
      body = (await req.json()) as Partial<StartAttemptRequestBody>;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    assertBodyClaimedUserIdMatchesActor(actor.student.id, body);

    const paperId = typeof body.paperId === 'string' ? body.paperId.trim() : '';
    if (!paperId) {
      return NextResponse.json({ error: 'paperId is required.' }, { status: 400 });
    }

    const service = createSubmissionServiceForUser(actor.student.id);
    const started = await service.startOrResumeAttempt({
      actorUserId: actor.student.id,
      paperIdentifier: paperId,
    });

    return NextResponse.json(started, { status: started.resumed ? 200 : 201 });
  } catch (err) {
    return toSubmissionErrorResponse(err);
  }
}
