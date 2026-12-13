import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { parseMockBlueprintBody } from '@/lib/adminMockPayload';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { createAdminMockService } from '@/src/infrastructure/supabase/adminRepository';

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'manage_mock_blueprints');

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const parsed = parseMockBlueprintBody(rawBody);
    const blueprint = await createAdminMockService(principal.id).upsertBlueprint(
      principal,
      parsed
    );

    const payload = { blueprint };
    assertSafeStudentPayload(payload);
    return NextResponse.json(payload, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
