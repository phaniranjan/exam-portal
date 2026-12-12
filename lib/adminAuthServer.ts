import 'server-only';
import { authenticateRequest } from '@/lib/authServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import {
  assertStaffCapability,
  type AdminCapability,
  type AdminPrincipal,
} from '@/src/domain/admin';
import { createAdminAuthService } from '@/src/infrastructure/supabase/adminRepository';

export class AdminAuthConfigurationError extends Error {
  constructor(message = 'Admin authentication service is not configured.') {
    super(message);
    this.name = 'AdminAuthConfigurationError';
  }
}

export async function authenticateAdminRequest(
  req: Request,
  requiredCapability: AdminCapability = 'view_admin_portal'
): Promise<AdminPrincipal> {
  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    throw new AdminAuthConfigurationError(
      'Admin service requires configured Supabase server credentials.'
    );
  }

  const actor = await authenticateRequest(req);
  const principal = await createAdminAuthService().resolveVerifiedStaffPrincipal({
    externalSubjectId: actor.userId,
    email: actor.email,
    emailVerified: Boolean(actor.emailConfirmedAt),
  });

  assertStaffCapability(principal, requiredCapability);
  return principal;
}
