import { NextRequest, NextResponse } from 'next/server';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import {
  clearStudentSessionCookie,
  createStudentAuthService,
  isStudentAuthServiceConfigured,
  readStudentSessionCookie,
  StudentAuthConfigurationError,
  toStudentAuthErrorResponse,
} from '@/lib/studentAuthServer';

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req, { requireOriginHeader: true });

    const rawToken = readStudentSessionCookie(req);
    if (!rawToken || !rawToken.trim()) {
      const res = NextResponse.json(
        {
          signedOut: true,
          sessionRevoked: false,
          alreadyExpiredOrRevoked: false,
          cookieCleared: true,
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
      clearStudentSessionCookie(res);
      return res;
    }

    if (!isStudentAuthServiceConfigured()) {
      const res = toStudentAuthErrorResponse(new StudentAuthConfigurationError());
      clearStudentSessionCookie(res);
      return res;
    }

    const result = await createStudentAuthService().logoutStudentSession(rawToken.trim());
    const res = NextResponse.json(
      {
        signedOut: result.signedOut,
        sessionRevoked: result.sessionRevoked,
        alreadyExpiredOrRevoked: result.alreadyExpiredOrRevoked,
        cookieCleared: true,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
    clearStudentSessionCookie(res);
    return res;
  } catch (err) {
    const res = toStudentAuthErrorResponse(err);
    clearStudentSessionCookie(res);
    return res;
  }
}
