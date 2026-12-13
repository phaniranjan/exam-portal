import { NextRequest, NextResponse } from 'next/server';
import {
  assertBodyClaimedUserIdMatchesActor,
  assertSameOriginForCookieMutation,
} from '@/lib/authServer';
import { authenticateStudentRequest } from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import { createSubmissionServiceForUser } from '@/src/infrastructure/supabase/attemptSubmissionRepository';

export interface SyncAttemptRequestBody {
  sessionToken?: string;
  expectedSyncVersion?: number;
  responses?: Record<string, string>;
  paletteStatus?: Record<string, string>;
  userId?: unknown;
  studentId?: unknown;
  studentUserId?: unknown;
}

interface RouteContext {
  params: Promise<{ attemptId: string }>;
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  try {
    assertSameOriginForCookieMutation(req);

    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      return NextResponse.json(
        { error: 'Attempt sync service is not configured.' },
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

    let body: SyncAttemptRequestBody;
    try {
      body = (await req.json()) as SyncAttemptRequestBody;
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
        { error: 'sessionToken is required for response sync.' },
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

    const responses =
      body.responses && typeof body.responses === 'object' && !Array.isArray(body.responses)
        ? body.responses
        : {};
    const paletteStatus =
      body.paletteStatus &&
      typeof body.paletteStatus === 'object' &&
      !Array.isArray(body.paletteStatus)
        ? body.paletteStatus
        : {};

    const service = createSubmissionServiceForUser(actor.student.id);
    const synced = await service.syncAttemptResponses({
      attemptId: normalizedAttemptId,
      actorUserId: actor.student.id,
      sessionToken,
      expectedSyncVersion: body.expectedSyncVersion,
      responses,
      paletteStatus,
    });

    return NextResponse.json(synced, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    const res = toSubmissionErrorResponse(err);
    res.headers.set('Cache-Control', 'no-store');
    return res;
  }
}
