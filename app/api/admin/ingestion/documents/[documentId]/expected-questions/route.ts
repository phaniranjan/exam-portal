import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { parseExpectedQuestionCountBody } from '@/lib/adminCoveragePayload';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeCoverageReportPayload } from '@/src/application/dto/serverAssertions';
import { createAdminCoverageService } from '@/src/infrastructure/supabase/adminRepository';

export async function PATCH(
  req: NextRequest,
  context: { readonly params: Promise<{ readonly documentId: string }> }
) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'manage_ingestion');
    const { documentId } = await context.params;

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const parsed = parseExpectedQuestionCountBody(rawBody);
    const updated = await createAdminCoverageService(
      principal.id
    ).setDocumentExpectedQuestionCount(
      principal,
      documentId,
      parsed.expectedQuestionCount,
      parsed.sourcePdfCompared
    );
    assertSafeCoverageReportPayload(updated);
    return NextResponse.json(updated, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
