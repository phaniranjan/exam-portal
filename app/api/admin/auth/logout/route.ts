import { NextRequest, NextResponse } from 'next/server';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import {
  clearGuardianSessionCookies,
  revokeGuardianSessionOnLogout,
  SessionRevocationError,
} from '@/lib/guardianAuthServer';

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req);
    const revocation = await revokeGuardianSessionOnLogout(req);
    const res = NextResponse.json(
      {
        signedOut: true,
        sessionRevoked: revocation.sessionRevoked,
        alreadyExpiredOrRevoked: revocation.alreadyExpiredOrRevoked,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
    clearGuardianSessionCookies(res);
    return res;
  } catch (err) {
    const status = err instanceof SessionRevocationError ? 502 : 403;
    const message =
      err instanceof Error ? err.message : 'Unable to revoke admin session during logout.';
    const res = NextResponse.json(
      { error: message, signedOut: false },
      { status, headers: { 'Cache-Control': 'no-store' } }
    );
    clearGuardianSessionCookies(res);
    return res;
  }
}
