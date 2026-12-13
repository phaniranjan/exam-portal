import { NextRequest, NextResponse } from 'next/server';
import {
  assertBodyClaimedUserIdMatchesActor,
  assertSameOriginForCookieMutation,
} from '@/lib/authServer';
import { authenticateStudentRequest } from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { createStudentPracticeSessionServiceForUser } from '@/src/infrastructure/supabase/studentPracticeSessionRepository';

export interface SubmitPracticeSessionRequestBody {
  idempotencyKey?: string;
  sessionToken?: string;
  responses?: Record<string, string>;
  userId?: unknown;
  studentId?: unknown;
  studentUserId?: unknown;
}

interface RouteContext {
  params: Promise<{ sessionId: string }>;
}

export async function POST(req: NextRequest, context: RouteContext) {
  try {
    assertSameOriginForCookieMutation(req);

    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      return NextResponse.json(
        { error: 'Practice submission service is not configured.' },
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

    let body: SubmitPracticeSessionRequestBody;
    try {
      body = (await req.json()) as SubmitPracticeSessionRequestBody;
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
        { error: 'idempotencyKey is required.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const service = createStudentPracticeSessionServiceForUser(actor.student.id);
    const review = await service.submitAndEvaluateSession(actor.student, {
      sessionId: normalizedSessionId,
      sessionToken:
        typeof body.sessionToken === 'string' ? body.sessionToken : undefined,
      idempotencyKey,
      responses: body.responses,
    });

    return NextResponse.json(review, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    const errRes = toSubmissionErrorResponse(err);
    errRes.headers.set('Cache-Control', 'no-store');
    return errRes;
  }
}
