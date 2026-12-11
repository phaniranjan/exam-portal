import { NextRequest, NextResponse } from 'next/server';
import {
  setGuardianPkceVerifierCookie,
  setGuardianSessionCookies,
  signUpGuardianWithEmailPassword,
} from '@/lib/guardianAuthServer';
import { toGuardianErrorResponse } from '@/lib/guardianHttpError';
import { isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { createGuardianOnboardingServiceForActor } from '@/src/infrastructure/supabase/guardianOnboardingRepository';

interface GuardianSignupBody {
  email?: unknown;
  password?: unknown;
  displayName?: unknown;
}

export async function POST(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured()) {
      return NextResponse.json(
        { error: 'Guardian authentication service is not configured.' },
        { status: 503 }
      );
    }

    let body: GuardianSignupBody;
    try {
      body = (await req.json()) as GuardianSignupBody;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';

    if (!email || !email.includes('@')) {
      return NextResponse.json({ error: 'A valid guardian email address is required.' }, { status: 400 });
    }
    if (password.length < 8) {
      return NextResponse.json(
        { error: 'Guardian password must be at least 8 characters long.' },
        { status: 400 }
      );
    }
    if (!displayName || displayName.length > 100) {
      return NextResponse.json(
        { error: 'displayName must be between 1 and 100 characters.' },
        { status: 400 }
      );
    }

    const emailRedirectTo = new URL('/api/auth/guardian/callback', req.url).toString();
    const result = await signUpGuardianWithEmailPassword({
      email,
      password,
      displayName,
      emailRedirectTo,
    });

    let profile = null;
    if (result.emailVerified && result.accessToken) {
      const service = createGuardianOnboardingServiceForActor(result.userId);
      profile = await service.ensureVerifiedGuardianProfile({
        authUserId: result.userId,
        emailVerified: true,
        displayName: result.displayName,
        updateDisplayName: true,
      });
    }

    const res = NextResponse.json(
      {
        userId: result.userId,
        emailVerified: result.emailVerified,
        requiresEmailVerification: !result.emailVerified,
        profile,
      },
      { status: 201 }
    );

    if (result.accessToken) {
      setGuardianSessionCookies(res, {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        expiresIn: result.expiresIn,
      });
    } else if (result.codeVerifier) {
      // Persist PKCE verifier for email/password confirmation callbacks alongside OTP fallback.
      setGuardianPkceVerifierCookie(res, result.codeVerifier);
    }

    return res;
  } catch (err) {
    return toGuardianErrorResponse(err);
  }
}
