import { NextRequest, NextResponse } from 'next/server';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import {
  authenticateStudentRequest,
  StudentAuthConfigurationError,
  toStudentAuthErrorResponse,
} from '@/lib/studentAuthServer';

export async function GET(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      throw new StudentAuthConfigurationError();
    }

    const validated = await authenticateStudentRequest(req);
    return NextResponse.json(
      {
        authenticated: true,
        sessionId: validated.sessionId,
        sessionKind: validated.sessionKind,
        issuedAt: validated.issuedAt,
        expiresAt: validated.expiresAt,
        lastSeenAt: validated.lastSeenAt,
        deviceLabel: validated.deviceLabel,
        student: validated.student,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return toStudentAuthErrorResponse(err);
  }
}
