import { NextRequest, NextResponse } from 'next/server';
import { AdminAuthConfigurationError } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import {
  setGuardianSessionCookies,
  signInGuardianWithEmailPassword,
} from '@/lib/guardianAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { createAdminAuthService } from '@/src/infrastructure/supabase/adminRepository';

interface AdminLoginBody {
  email?: unknown;
  password?: unknown;
}

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req);

    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      throw new AdminAuthConfigurationError('Admin authentication service is not configured.');
    }

    let body: AdminLoginBody;
    try {
      body = (await req.json()) as AdminLoginBody;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) {
      return NextResponse.json({ error: 'email and password are required.' }, { status: 400 });
    }

    const authResult = await signInGuardianWithEmailPassword({ email, password });

    // Verify staff profile + active staff RBAC role BEFORE setting any auth cookie.
    const principal = await createAdminAuthService().resolveVerifiedStaffPrincipal({
      externalSubjectId: authResult.userId,
      email,
      emailVerified: authResult.emailVerified,
    });

    const payload = {
      authenticated: true,
      principal: {
        id: principal.id,
        displayName: principal.displayName,
        email: principal.email,
        accountType: 'staff' as const,
        accountStatus: principal.accountStatus,
        roles: principal.roles,
      },
    };
    assertSafeStudentPayload(payload);

    const res = NextResponse.json(payload, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });

    setGuardianSessionCookies(res, {
      accessToken: authResult.accessToken,
      refreshToken: authResult.refreshToken,
      expiresIn: authResult.expiresIn,
    });

    return res;
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
