import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { parseMockGenerateBody } from '@/lib/adminMockPayload';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { MockShortfallError } from '@/src/application/services/adminMockService';
import { createAdminMockService } from '@/src/infrastructure/supabase/adminRepository';

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'generate_mock_papers');

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const parsed = parseMockGenerateBody(rawBody);
    const generated = await createAdminMockService(principal.id).generateMockPaper(
      principal,
      parsed
    );

    assertSafeStudentPayload(generated);
    return NextResponse.json(generated, {
      status: 201,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    if (err instanceof MockShortfallError) {
      const payload = {
        error: err.message,
        diagnostics: err.diagnostics,
        run: err.run,
      };
      assertSafeStudentPayload(payload);
      return NextResponse.json(payload, {
        status: 422,
        headers: { 'Cache-Control': 'no-store' },
      });
    }
    return toAdminErrorResponse(err);
  }
}
