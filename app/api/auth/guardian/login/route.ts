import { NextRequest, NextResponse } from 'next/server';
import {
  setGuardianSessionCookies,
  signInGuardianWithEmailPassword,
} from '@/lib/guardianAuthServer';
import { toGuardianErrorResponse } from '@/lib/guardianHttpError';
import { isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { createGuardianOnboardingServiceForActor } from '@/src/infrastructure/supabase/guardianOnboardingRepository';

interface GuardianLoginBody {
  email?: unknown;
  password?: unknown;
}

export async function POST(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured()) {
      return NextResponse.json(
        { error: 'Guardian authentication service is not configured.' },
        { status: 503 }
      );
    }

    let body: GuardianLoginBody;
    try {
      body = (await req.json()) as GuardianLoginBody;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) {
      return NextResponse.json({ error: 'email and password are required.' }, { status: 400 });
    }

    const loginResult = await signInGuardianWithEmailPassword({ email, password });

    let profile = null;
    if (loginResult.emailVerified) {
      const service = createGuardianOnboardingServiceForActor(loginResult.userId);
      profile = await service.ensureVerifiedGuardianProfile({
        authUserId: loginResult.userId,
        emailVerified: true,
        displayName: loginResult.displayName,
        updateDisplayName: false,
      });
    }

    const res = NextResponse.json(
      {
        authenticated: true,
        emailVerified: loginResult.emailVerified,
        profile,
      },
      { status: 200 }
    );

    setGuardianSessionCookies(res, {
      accessToken: loginResult.accessToken,
      refreshToken: loginResult.refreshToken,
      expiresIn: loginResult.expiresIn,
    });

    return res;
  } catch (err) {
    return toGuardianErrorResponse(err);
  }
}
