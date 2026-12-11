import { NextRequest, NextResponse } from 'next/server';
import {
  assertBodyUserIdMatchesActor,
  assertSameOriginForCookieMutation,
  AuthorizationError,
} from '@/lib/authServer';
import { authenticateGuardianRequest } from '@/lib/guardianAuthServer';
import { toGuardianErrorResponse } from '@/lib/guardianHttpError';
import { createStudentAuthService } from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';

interface SetStudentCredentialsBody {
  guardianUserId?: unknown;
  userId?: unknown;
  studentUserId?: unknown;
  studentId?: unknown;
  username?: unknown;
  pin?: unknown;
  pinResetRequired?: unknown;
}

export async function PUT(
  req: NextRequest,
  context: { params: Promise<{ studentId: string }> }
) {
  try {
    assertSameOriginForCookieMutation(req);

    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      return NextResponse.json(
        { error: 'Guardian credential management service is not configured.' },
        { status: 503 }
      );
    }

    const actor = await authenticateGuardianRequest(req);
    const { studentId } = await context.params;
    const normalizedStudentId = studentId?.trim() ?? '';
    if (!normalizedStudentId) {
      return NextResponse.json({ error: 'studentId is required.' }, { status: 400 });
    }

    let body: SetStudentCredentialsBody;
    try {
      body = (await req.json()) as SetStudentCredentialsBody;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const bodyGuardianId =
      typeof body.guardianUserId === 'string'
        ? body.guardianUserId
        : typeof body.userId === 'string'
          ? body.userId
          : undefined;
    assertBodyUserIdMatchesActor(actor.userId, bodyGuardianId);

    const bodyStudentId =
      typeof body.studentUserId === 'string'
        ? body.studentUserId.trim()
        : typeof body.studentId === 'string'
          ? body.studentId.trim()
          : '';
    if (bodyStudentId && bodyStudentId !== normalizedStudentId) {
      throw new AuthorizationError('Path studentId does not match supplied studentUserId.');
    }

    if (typeof body.username !== 'string' || typeof body.pin !== 'string') {
      return NextResponse.json(
        { error: 'username and pin are required strings.' },
        { status: 400 }
      );
    }

    if (
      body.pinResetRequired !== undefined &&
      typeof body.pinResetRequired !== 'boolean'
    ) {
      return NextResponse.json(
        { error: 'pinResetRequired must be a boolean when provided.' },
        { status: 400 }
      );
    }

    const service = createStudentAuthService();
    const credential = await service.guardianSetStudentCredentials({
      guardianUserId: actor.userId,
      emailVerified: actor.emailVerified,
      studentUserId: normalizedStudentId,
      username: body.username,
      pin: body.pin,
      pinResetRequired: body.pinResetRequired ?? false,
    });

    return NextResponse.json({ credential }, { status: 200 });
  } catch (err) {
    return toGuardianErrorResponse(err);
  }
}
