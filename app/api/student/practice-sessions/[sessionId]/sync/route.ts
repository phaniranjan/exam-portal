import { NextRequest, NextResponse } from 'next/server';
import {
  assertBodyClaimedUserIdMatchesActor,
  assertSameOriginForCookieMutation,
} from '@/lib/authServer';
import { authenticateStudentRequest } from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { createStudentPracticeSessionServiceForUser } from '@/src/infrastructure/supabase/studentPracticeSessionRepository';

export interface SyncPracticeSessionRequestBody {
  sessionToken?: string;
  expectedSyncVersion?: number;
  responses?: Record<string, string>;
  userId?: unknown;
  studentId?: unknown;
  studentUserId?: unknown;
}

interface RouteContext {
  params: Promise<{ sessionId: string }>;
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  try {
    assertSameOriginForCookieMutation(req);

    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      return NextResponse.json(
        { error: 'Practice sync service is not configured.' },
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

    let body: SyncPracticeSessionRequestBody;
    try {
      body = (await req.json()) as SyncPracticeSessionRequestBody;
    } catch {
      return NextResponse.json(
        { error: 'Invalid JSON request body.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    assertBodyClaimedUserIdMatchesActor(actor.student.id, body);

    const sessionToken =
      typeof body.sessionToken === 'string' ? body.sessionToken.trim() : '';
    if (!sessionToken) {
      return NextResponse.json(
        { error: 'sessionToken is required.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (
      typeof body.expectedSyncVersion !== 'number' ||
      !Number.isInteger(body.expectedSyncVersion) ||
      body.expectedSyncVersion < 0
    ) {
      return NextResponse.json(
        { error: 'expectedSyncVersion must be a non-negative integer.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const service = createStudentPracticeSessionServiceForUser(actor.student.id);
    const synced = await service.syncResponses(actor.student, {
      sessionId: normalizedSessionId,
      sessionToken,
      expectedSyncVersion: body.expectedSyncVersion,
      responses: body.responses,
    });

    return NextResponse.json(synced, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    const errRes = toSubmissionErrorResponse(err);
    errRes.headers.set('Cache-Control', 'no-store');
    return errRes;
  }
}
