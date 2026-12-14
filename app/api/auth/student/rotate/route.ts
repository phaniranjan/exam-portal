import { NextRequest, NextResponse } from 'next/server';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import {
  clearStudentSessionCookie,
  createStudentAuthService,
  isStudentAuthServiceConfigured,
  readStudentSessionCookie,
  setStudentSessionCookie,
  StudentAuthConfigurationError,
  toStudentAuthErrorResponse,
} from '@/lib/studentAuthServer';
import {
  StudentAuthForbiddenError,
  StudentSessionInvalidError,
} from '@/src/application/services/studentAuthService';

interface RotateBody {
  deviceLabel?: unknown;
}

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req, { requireOriginHeader: true });

    const rawToken = readStudentSessionCookie(req);
    if (!rawToken || !rawToken.trim()) {
      throw new StudentSessionInvalidError('Missing student authentication session.');
    }

    if (!isStudentAuthServiceConfigured()) {
      throw new StudentAuthConfigurationError();
    }

    let deviceLabel: string | null = null;
    const rawBody = await req.text();
    if (rawBody.trim().length > 0) {
      let parsed: RotateBody;
      try {
        parsed = JSON.parse(rawBody) as RotateBody;
      } catch {
        return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
      }
      if (typeof parsed.deviceLabel === 'string' && parsed.deviceLabel.trim().length > 0) {
        deviceLabel = parsed.deviceLabel.trim().slice(0, 120);
      }
    }

    const rotated = await createStudentAuthService().rotateStudentSession(
      rawToken.trim(),
      deviceLabel
    );

    const res = NextResponse.json(
      {
        rotated: true,
        expiresAt: rotated.expiresAt,
        student: rotated.student,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
    setStudentSessionCookie(res, rotated.rawSessionToken, rotated.expiresAt);
    return res;
  } catch (err) {
    const res = toStudentAuthErrorResponse(err);
    if (
      err instanceof StudentSessionInvalidError ||
      err instanceof StudentAuthForbiddenError
    ) {
      clearStudentSessionCookie(res);
    }
    return res;
  }
}
