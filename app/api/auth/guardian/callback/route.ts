import { NextRequest, NextResponse } from 'next/server';
import {
  clearGuardianSessionCookies,
  exchangeGuardianOAuthCode,
  GUARDIAN_PKCE_COOKIE,
  readGuardianPkceVerifierCookie,
  sanitizeRedirectPath,
  setGuardianSessionCookies,
} from '@/lib/guardianAuthServer';
import { toGuardianErrorResponse } from '@/lib/guardianHttpError';
import { isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { createGuardianOnboardingServiceForActor } from '@/src/infrastructure/supabase/guardianOnboardingRepository';

export async function GET(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured()) {
      return NextResponse.json(
        { error: 'Guardian authentication service is not configured.' },
        { status: 503 }
      );
    }

    const code = req.nextUrl.searchParams.get('code')?.trim() ?? '';
    const codeVerifier = readGuardianPkceVerifierCookie(req);
    if (!code || !codeVerifier) {
      const res = NextResponse.json(
        { error: 'Missing OAuth authorization code or PKCE verifier.' },
        { status: 400 }
      );
      clearGuardianSessionCookies(res);
      return res;
    }

    const loginResult = await exchangeGuardianOAuthCode({ code, codeVerifier });

    if (loginResult.emailVerified) {
      const service = createGuardianOnboardingServiceForActor(loginResult.userId);
      await service.ensureVerifiedGuardianProfile({
        authUserId: loginResult.userId,
        emailVerified: true,
        displayName: loginResult.displayName,
        updateDisplayName: false,
      });
    }

    const safeNext = sanitizeRedirectPath(req.nextUrl.searchParams.get('next'), '/guardian');
    const redirectUrl = new URL(safeNext, req.url);
    const res = NextResponse.redirect(redirectUrl, { status: 307 });

    setGuardianSessionCookies(res, {
      accessToken: loginResult.accessToken,
      refreshToken: loginResult.refreshToken,
      expiresIn: loginResult.expiresIn,
    });
    res.cookies.set(GUARDIAN_PKCE_COOKIE, '', {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 0,
    });

    return res;
  } catch (err) {
    return toGuardianErrorResponse(err);
  }
}
