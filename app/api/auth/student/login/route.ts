import { NextRequest, NextResponse } from 'next/server';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import {
  createStudentAuthService,
  extractClientIp,
  isStudentAuthServiceConfigured,
  setStudentSessionCookie,
  StudentAuthConfigurationError,
  toStudentAuthErrorResponse,
} from '@/lib/studentAuthServer';

interface StudentLoginBody {
  username?: unknown;
  pin?: unknown;
  deviceLabel?: unknown;
}

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req, { requireOriginHeader: true });

    if (!isStudentAuthServiceConfigured()) {
      throw new StudentAuthConfigurationError();
    }

    let body: StudentLoginBody;
    try {
      body = (await req.json()) as StudentLoginBody;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const username = typeof body.username === 'string' ? body.username : '';
    const pin = typeof body.pin === 'string' ? body.pin : '';
    if (!username.trim() || !pin) {
      return NextResponse.json(
        { error: 'username and pin are required.' },
        { status: 400 }
      );
    }

    const deviceLabel =
      typeof body.deviceLabel === 'string' && body.deviceLabel.trim().length > 0
        ? body.deviceLabel.trim().slice(0, 120)
        : null;

    const service = createStudentAuthService();
    const issued = await service.loginWithPin({
      username,
      pin,
      clientIp: extractClientIp(req),
      sessionKind: 'student_web',
      deviceLabel,
    });

    const res = NextResponse.json(
      {
        authenticated: true,
        expiresAt: issued.expiresAt,
        student: issued.student,
      },
      { status: 200 }
    );
    setStudentSessionCookie(res, issued.rawSessionToken, issued.expiresAt);
    return res;
  } catch (err) {
    return toStudentAuthErrorResponse(err);
  }
}
