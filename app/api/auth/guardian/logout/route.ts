import { NextRequest, NextResponse } from 'next/server';
import {
  clearGuardianSessionCookies,
  revokeGuardianSessionOnLogout,
  SessionRevocationError,
} from '@/lib/guardianAuthServer';

export async function POST(req: NextRequest) {
  try {
    const revocation = await revokeGuardianSessionOnLogout(req);
    const res = NextResponse.json(
      {
        signedOut: true,
        sessionRevoked: revocation.sessionRevoked,
        alreadyExpiredOrRevoked: revocation.alreadyExpiredOrRevoked,
        cookiesCleared: true,
      },
      { status: 200 }
    );
    clearGuardianSessionCookies(res);
    return res;
  } catch (err) {
    const status = err instanceof SessionRevocationError ? 502 : 500;
    const message =
      err instanceof Error
        ? err.message
        : 'Unable to revoke guardian session during logout.';
    const res = NextResponse.json(
      {
        error: message,
        signedOut: false,
        cookiesCleared: true,
      },
      { status }
    );
    clearGuardianSessionCookies(res);
    return res;
  }
}
