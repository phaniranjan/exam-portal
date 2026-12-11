import { NextRequest, NextResponse } from 'next/server';
import { assertBodyUserIdMatchesActor } from '@/lib/authServer';
import { authenticateGuardianRequest } from '@/lib/guardianAuthServer';
import { toGuardianErrorResponse } from '@/lib/guardianHttpError';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { createGuardianOnboardingServiceForActor } from '@/src/infrastructure/supabase/guardianOnboardingRepository';

interface WithdrawBody {
  userId?: string;
  guardianUserId?: string;
  reason?: unknown;
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ studentId: string }> }
) {
  try {
    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      return NextResponse.json(
        { error: 'Guardian onboarding service is not configured.' },
        { status: 503 }
      );
    }

    const actor = await authenticateGuardianRequest(req);
    const { studentId } = await context.params;

    let body: WithdrawBody = {};
    try {
      const rawText = await req.text();
      if (rawText.trim().length > 0) {
        body = JSON.parse(rawText) as WithdrawBody;
      }
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    assertBodyUserIdMatchesActor(actor.userId, body.guardianUserId ?? body.userId);

    const service = createGuardianOnboardingServiceForActor(actor.userId);
    const consent = await service.withdrawChildConsent({
      guardianUserId: actor.userId,
      emailVerified: actor.emailVerified,
      studentUserId: studentId,
      reason: typeof body.reason === 'string' ? body.reason : undefined,
    });

    return NextResponse.json({ consent }, { status: 200 });
  } catch (err) {
    return toGuardianErrorResponse(err);
  }
}
