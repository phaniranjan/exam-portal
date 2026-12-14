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

interface UnlockStudentBody {
  guardianUserId?: unknown;
  userId?: unknown;
  studentUserId?: unknown;
  studentId?: unknown;
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ studentId: string }> }
) {
  try {
    assertSameOriginForCookieMutation(req);

    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      return NextResponse.json(
        { error: 'Guardian account unlock service is not configured.' },
        { status: 503 }
      );
    }

    const actor = await authenticateGuardianRequest(req);
    const { studentId } = await context.params;
    const normalizedStudentId = studentId?.trim() ?? '';
    if (!normalizedStudentId) {
      return NextResponse.json({ error: 'studentId is required.' }, { status: 400 });
    }

    const rawBody = await req.text();
    if (rawBody.trim().length > 0) {
      let body: UnlockStudentBody;
      try {
        body = JSON.parse(rawBody) as UnlockStudentBody;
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
    }

    const service = createStudentAuthService();
    const credential = await service.guardianUnlockStudent({
      guardianUserId: actor.userId,
      emailVerified: actor.emailVerified,
      studentUserId: normalizedStudentId,
    });

    return NextResponse.json(
      { credential },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return toGuardianErrorResponse(err);
  }
}
