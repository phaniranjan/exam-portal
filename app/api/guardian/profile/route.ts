import { NextRequest, NextResponse } from 'next/server';
import { assertBodyUserIdMatchesActor } from '@/lib/authServer';
import { authenticateGuardianRequest } from '@/lib/guardianAuthServer';
import { toGuardianErrorResponse } from '@/lib/guardianHttpError';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { createGuardianOnboardingServiceForActor } from '@/src/infrastructure/supabase/guardianOnboardingRepository';

interface GuardianProfileBody {
  userId?: string;
  guardianUserId?: string;
  displayName?: unknown;
}

export async function GET(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      return NextResponse.json(
        { error: 'Guardian onboarding service is not configured.' },
        { status: 503 }
      );
    }

    const actor = await authenticateGuardianRequest(req);
    const service = createGuardianOnboardingServiceForActor(actor.userId);
    const profile = await service.getVerifiedGuardianProfile(
      actor.userId,
      actor.emailVerified
    );

    return NextResponse.json({ profile }, { status: 200 });
  } catch (err) {
    return toGuardianErrorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      return NextResponse.json(
        { error: 'Guardian onboarding service is not configured.' },
        { status: 503 }
      );
    }

    const actor = await authenticateGuardianRequest(req);

    let body: GuardianProfileBody;
    try {
      body = (await req.json()) as GuardianProfileBody;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    assertBodyUserIdMatchesActor(actor.userId, body.userId ?? body.guardianUserId);

    const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
    const service = createGuardianOnboardingServiceForActor(actor.userId);
    const profile = await service.ensureVerifiedGuardianProfile({
      authUserId: actor.userId,
      emailVerified: actor.emailVerified,
      displayName: displayName || undefined,
      updateDisplayName: displayName.length > 0,
    });

    return NextResponse.json({ profile }, { status: profile.created ? 201 : 200 });
  } catch (err) {
    return toGuardianErrorResponse(err);
  }
}
