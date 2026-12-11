import { NextRequest, NextResponse } from 'next/server';
import { assertBodyUserIdMatchesActor } from '@/lib/authServer';
import {
  authenticateGuardianRequest,
  isProvisionalGuardianOnboardingEnabled,
} from '@/lib/guardianAuthServer';
import { toGuardianErrorResponse } from '@/lib/guardianHttpError';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { createGuardianOnboardingServiceForActor } from '@/src/infrastructure/supabase/guardianOnboardingRepository';

interface ConsentBody {
  userId?: string;
  guardianUserId?: string;
  consentVersion?: unknown;
  verificationMethod?: unknown;
  legalAssuranceLevel?: unknown;
  evidenceMetadata?: unknown;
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
    if (!isProvisionalGuardianOnboardingEnabled()) {
      return NextResponse.json(
        {
          error:
            'Public student onboarding is disabled pending OD-PRD-01 statutory DPDP legal sign-off.',
        },
        { status: 403 }
      );
    }
    const { studentId } = await context.params;

    let body: ConsentBody;
    try {
      body = (await req.json()) as ConsentBody;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    assertBodyUserIdMatchesActor(actor.userId, body.guardianUserId ?? body.userId);

    const service = createGuardianOnboardingServiceForActor(actor.userId, {
      provisionalOnboardingEnabled: isProvisionalGuardianOnboardingEnabled(),
    });

    const consent = await service.captureProvisionalConsent({
      guardianUserId: actor.userId,
      emailVerified: actor.emailVerified,
      studentUserId: studentId,
      consentVersion: typeof body.consentVersion === 'string' ? body.consentVersion : '',
      verificationMethod:
        typeof body.verificationMethod === 'string' ? body.verificationMethod : '',
      legalAssuranceLevel:
        typeof body.legalAssuranceLevel === 'string'
          ? body.legalAssuranceLevel
          : undefined,
      evidenceMetadata:
        body.evidenceMetadata &&
        typeof body.evidenceMetadata === 'object' &&
        !Array.isArray(body.evidenceMetadata)
          ? (body.evidenceMetadata as Record<string, unknown>)
          : undefined,
    });

    return NextResponse.json({ consent }, { status: 201 });
  } catch (err) {
    return toGuardianErrorResponse(err);
  }
}
