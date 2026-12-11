import { NextRequest, NextResponse } from 'next/server';
import { assertBodyUserIdMatchesActor } from '@/lib/authServer';
import {
  authenticateGuardianRequest,
  isProvisionalGuardianOnboardingEnabled,
} from '@/lib/guardianAuthServer';
import { toGuardianErrorResponse } from '@/lib/guardianHttpError';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { createGuardianOnboardingServiceForActor } from '@/src/infrastructure/supabase/guardianOnboardingRepository';

interface ProvisionStudentBody {
  userId?: string;
  guardianUserId?: string;
  displayName?: unknown;
  targetClass?: unknown;
  birthYear?: unknown;
  relationshipLabel?: unknown;
  consentVersion?: unknown;
  verificationMethod?: unknown;
  legalAssuranceLevel?: unknown;
  evidenceMetadata?: unknown;
  email?: unknown;
  phone?: unknown;
  pin?: unknown;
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
    const service = createGuardianOnboardingServiceForActor(actor.userId, {
      provisionalOnboardingEnabled: isProvisionalGuardianOnboardingEnabled(),
    });
    const students = await service.listStudents(actor.userId, actor.emailVerified);

    return NextResponse.json({ students }, { status: 200 });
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

    if (!isProvisionalGuardianOnboardingEnabled()) {
      return NextResponse.json(
        {
          error:
            'Public student onboarding is disabled pending OD-PRD-01 statutory DPDP legal sign-off.',
        },
        { status: 403 }
      );
    }

    let body: ProvisionStudentBody;
    try {
      body = (await req.json()) as ProvisionStudentBody;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    assertBodyUserIdMatchesActor(actor.userId, body.guardianUserId ?? body.userId);

    if (body.email !== undefined || body.phone !== undefined || body.pin !== undefined) {
      return NextResponse.json(
        {
          error:
            'Student provisioning must not collect email or phone PII or set PINs in Phase 2.2.',
        },
        { status: 400 }
      );
    }

    const service = createGuardianOnboardingServiceForActor(actor.userId, {
      provisionalOnboardingEnabled: isProvisionalGuardianOnboardingEnabled(),
    });

    const student = await service.provisionStudent({
      guardianUserId: actor.userId,
      emailVerified: actor.emailVerified,
      displayName: typeof body.displayName === 'string' ? body.displayName : '',
      targetClass:
        body.targetClass === null || body.targetClass === undefined
          ? null
          : Number(body.targetClass),
      birthYear:
        body.birthYear === null || body.birthYear === undefined
          ? null
          : Number(body.birthYear),
      relationshipLabel:
        typeof body.relationshipLabel === 'string' ? body.relationshipLabel : '',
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

    return NextResponse.json({ student }, { status: 201 });
  } catch (err) {
    return toGuardianErrorResponse(err);
  }
}
