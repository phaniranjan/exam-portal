import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/authServer';
import { isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { createSubmissionServiceForUser } from '@/src/infrastructure/supabase/attemptSubmissionRepository';

export interface StartAttemptRequestBody {
  paperId: string;
}

export async function POST(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured()) {
      return NextResponse.json(
        { error: 'Exam attempt service is not configured.' },
        { status: 503 }
      );
    }

    const actor = await authenticateRequest(req);

    let body: Partial<StartAttemptRequestBody>;
    try {
      body = (await req.json()) as Partial<StartAttemptRequestBody>;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const paperId = typeof body.paperId === 'string' ? body.paperId.trim() : '';
    if (!paperId) {
      return NextResponse.json({ error: 'paperId is required.' }, { status: 400 });
    }

    const service = createSubmissionServiceForUser(actor.userId);
    const started = await service.startOrResumeAttempt({
      actorUserId: actor.userId,
      paperIdentifier: paperId,
    });

    return NextResponse.json(started, { status: started.resumed ? 200 : 201 });
  } catch (err) {
    return toSubmissionErrorResponse(err);
  }
}
