import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';

export async function GET(req: NextRequest) {
  try {
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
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
    return NextResponse.json(payload, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
