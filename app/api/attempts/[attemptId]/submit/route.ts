import { NextRequest, NextResponse } from 'next/server';
import {
  assertBodyClaimedUserIdMatchesActor,
  assertSameOriginForCookieMutation,
} from '@/lib/authServer';
import { authenticateStudentRequest } from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { createSubmissionServiceForUser } from '@/src/infrastructure/supabase/attemptSubmissionRepository';

export interface SubmitAttemptRequestBody {
  idempotencyKey?: string;
  sessionToken?: string;
  responses?: Record<string, string>;
  paletteStatus?: Record<string, string>;
  userId?: unknown;
  studentId?: unknown;
  studentUserId?: unknown;
}

interface RouteContext {
  params: Promise<{ attemptId: string }>;
}

export async function POST(req: NextRequest, context: RouteContext) {
  try {
    assertSameOriginForCookieMutation(req);

    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      return NextResponse.json(
        { error: 'Submission service is not configured.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const actor = await authenticateStudentRequest(req);
    const { attemptId } = await context.params;
    const normalizedAttemptId = attemptId?.trim();
    if (!normalizedAttemptId) {
      return NextResponse.json(
        { error: 'attemptId is required.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    let body: SubmitAttemptRequestBody;
    try {
      body = (await req.json()) as SubmitAttemptRequestBody;
    } catch {
      return NextResponse.json(
        { error: 'Invalid JSON request body.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    assertBodyClaimedUserIdMatchesActor(actor.student.id, body);

    const idempotencyKey =
      req.headers.get('idempotency-key')?.trim() || body.idempotencyKey?.trim() || '';
    if (!idempotencyKey) {
      return NextResponse.json(
        { error: 'Idempotency-Key header or idempotencyKey is required.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const service = createSubmissionServiceForUser(actor.student.id);
    const review = await service.submitAndEvaluateAttempt({
      attemptId: normalizedAttemptId,
      actorUserId: actor.student.id,
      idempotencyKey,
      sessionToken: typeof body.sessionToken === 'string' ? body.sessionToken : undefined,
      responses: body.responses,
      paletteStatus: body.paletteStatus,
    });

    return NextResponse.json(review, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    const res = toSubmissionErrorResponse(err);
    res.headers.set('Cache-Control', 'no-store');
    return res;
  }
}
