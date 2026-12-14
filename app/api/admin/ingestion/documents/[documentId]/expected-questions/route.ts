import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeCoverageReportPayload } from '@/src/application/dto/serverAssertions';
import { InvalidAdminInputError } from '@/src/domain/admin';
import { createAdminCoverageService } from '@/src/infrastructure/supabase/adminRepository';

export async function PATCH(
  req: NextRequest,
  context: { readonly params: Promise<{ readonly documentId: string }> }
) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'manage_ingestion');
    const { documentId } = await context.params;

    let body: { expectedQuestionCount?: unknown };
    try {
      body = (await req.json()) as { expectedQuestionCount?: unknown };
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    if (
      body.expectedQuestionCount !== null &&
      typeof body.expectedQuestionCount !== 'number'
    ) {
      throw new InvalidAdminInputError('expectedQuestionCount must be an integer or null.');
    }

    const updated = await createAdminCoverageService(
      principal.id
    ).setDocumentExpectedQuestionCount(principal, documentId, body.expectedQuestionCount);
    assertSafeCoverageReportPayload(updated);
    return NextResponse.json(updated, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
