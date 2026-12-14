import { NextRequest, NextResponse } from 'next/server';
import {
  initiateGuardianGoogleOAuth,
  resolveCanonicalAppOrigin,
  sanitizeRedirectPath,
  setGuardianPkceVerifierCookie,
} from '@/lib/guardianAuthServer';
import { toGuardianErrorResponse } from '@/lib/guardianHttpError';
import { isSupabaseServerConfigured } from '@/lib/supabaseServer';

export async function GET(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured()) {
      return NextResponse.json(
        { error: 'Guardian authentication service is not configured.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const nextPath = sanitizeRedirectPath(req.nextUrl.searchParams.get('next'), '/guardian');
    const callbackUrl = new URL('/api/auth/guardian/callback', resolveCanonicalAppOrigin(req));
    callbackUrl.searchParams.set('next', nextPath);

    const { url, codeVerifier } = await initiateGuardianGoogleOAuth({
      redirectTo: callbackUrl.toString(),
    });

    const res = NextResponse.redirect(url, {
      status: 307,
      headers: { 'Cache-Control': 'no-store' },
    });
    setGuardianPkceVerifierCookie(res, codeVerifier);
    return res;
  } catch (err) {
    return toGuardianErrorResponse(err);
  }
}
