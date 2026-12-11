import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/authServer';
import { isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { createSubmissionServiceForUser } from '@/src/infrastructure/supabase/attemptSubmissionRepository';

export interface SubmitAttemptRequestBody {
  idempotencyKey?: string;
  sessionToken?: string;
  responses?: Record<string, string>;
  paletteStatus?: Record<string, string>;
}

interface RouteContext {
  params: Promise<{ attemptId: string }>;
}

export async function POST(req: NextRequest, context: RouteContext) {
  try {
    if (!isSupabaseServerConfigured()) {
      return NextResponse.json(
        { error: 'Submission service is not configured.' },
        { status: 503 }
      );
    }

    const actor = await authenticateRequest(req);
    const { attemptId } = await context.params;
    const normalizedAttemptId = attemptId?.trim();
    if (!normalizedAttemptId) {
      return NextResponse.json({ error: 'attemptId is required.' }, { status: 400 });
    }

    let body: SubmitAttemptRequestBody;
    try {
      body = (await req.json()) as SubmitAttemptRequestBody;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const idempotencyKey =
      req.headers.get('idempotency-key')?.trim() || body.idempotencyKey?.trim() || '';
    if (!idempotencyKey) {
      return NextResponse.json(
        { error: 'Idempotency-Key header or idempotencyKey is required.' },
        { status: 400 }
      );
    }

    const service = createSubmissionServiceForUser(actor.userId);
    const review = await service.submitAndEvaluateAttempt({
      attemptId: normalizedAttemptId,
      actorUserId: actor.userId,
      idempotencyKey,
      sessionToken: typeof body.sessionToken === 'string' ? body.sessionToken : undefined,
      responses: body.responses,
      paletteStatus: body.paletteStatus,
    });

    return NextResponse.json(review, { status: 200 });
  } catch (err) {
    return toSubmissionErrorResponse(err);
  }
}
