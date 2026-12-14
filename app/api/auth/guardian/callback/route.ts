import { NextRequest, NextResponse } from 'next/server';
import {
  clearGuardianSessionCookies,
  type EmailOtpConfirmationType,
  exchangeGuardianOAuthCode,
  GUARDIAN_PKCE_COOKIE,
  readGuardianPkceVerifierCookie,
  resolveCanonicalAppOrigin,
  sanitizeRedirectPath,
  setGuardianSessionCookies,
  verifyGuardianEmailOtp,
} from '@/lib/guardianAuthServer';
import { toGuardianErrorResponse } from '@/lib/guardianHttpError';
import { isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { createGuardianOnboardingServiceForActor } from '@/src/infrastructure/supabase/guardianOnboardingRepository';

const SUPPORTED_EMAIL_OTP_TYPES = new Set<EmailOtpConfirmationType>([
  'email',
  'signup',
  'email_change',
]);

export async function GET(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured()) {
      return NextResponse.json(
        { error: 'Guardian authentication service is not configured.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const tokenHash = req.nextUrl.searchParams.get('token_hash')?.trim() ?? '';
    const otpTypeParam = req.nextUrl.searchParams.get('type')?.trim() ?? '';
    const code = req.nextUrl.searchParams.get('code')?.trim() ?? '';
    const codeVerifier = readGuardianPkceVerifierCookie(req);

    let loginResult;

    if (tokenHash) {
      if (!SUPPORTED_EMAIL_OTP_TYPES.has(otpTypeParam as EmailOtpConfirmationType)) {
        const res = NextResponse.json(
          { error: 'Unsupported or missing email confirmation verification type.' },
          { status: 400, headers: { 'Cache-Control': 'no-store' } }
        );
        clearGuardianSessionCookies(res);
        return res;
      }

      loginResult = await verifyGuardianEmailOtp({
        tokenHash,
        type: otpTypeParam as EmailOtpConfirmationType,
      });
    } else if (code) {
      if (!codeVerifier) {
        const res = NextResponse.json(
          { error: 'Missing PKCE verifier for confirmation callback.' },
          { status: 400, headers: { 'Cache-Control': 'no-store' } }
        );
        clearGuardianSessionCookies(res);
        return res;
      }

      loginResult = await exchangeGuardianOAuthCode({ code, codeVerifier });
    } else {
      const res = NextResponse.json(
        { error: 'Missing confirmation token_hash or authorization code.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
      clearGuardianSessionCookies(res);
      return res;
    }

    if (!loginResult.emailVerified) {
      const res = NextResponse.json(
        { error: 'Verified email possession is required before guardian onboarding.' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
      clearGuardianSessionCookies(res);
      return res;
    }

    const service = createGuardianOnboardingServiceForActor(loginResult.userId);
    await service.ensureVerifiedGuardianProfile({
      authUserId: loginResult.userId,
      emailVerified: true,
      displayName: loginResult.displayName,
      updateDisplayName: false,
    });

    const safeNext = sanitizeRedirectPath(req.nextUrl.searchParams.get('next'), '/guardian');
    const redirectUrl = new URL(safeNext, resolveCanonicalAppOrigin(req));
    const res = NextResponse.redirect(redirectUrl, {
      status: 307,
      headers: { 'Cache-Control': 'no-store' },
    });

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
    const errRes = toGuardianErrorResponse(err);
    clearGuardianSessionCookies(errRes);
    return errRes;
  }
}
