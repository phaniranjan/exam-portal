import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { parseMockGenerateBody } from '@/lib/adminMockPayload';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { createAdminMockService } from '@/src/infrastructure/supabase/adminRepository';

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const parsed = parseMockGenerateBody(rawBody);
    const preview = await createAdminMockService(principal.id).previewBlueprint(principal, {
      blueprintId: parsed.blueprintId,
      targetStudentUserId: parsed.targetStudentUserId,
      seed: parsed.seed,
    });

    assertSafeStudentPayload(preview);
    return NextResponse.json(preview, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
