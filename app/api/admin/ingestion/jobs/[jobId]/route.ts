import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { parseJobControlBody } from '@/lib/adminIngestionPayload';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { createAdminIngestionService } from '@/src/infrastructure/supabase/adminRepository';

export async function POST(
  req: NextRequest,
  context: { readonly params: Promise<{ readonly jobId: string }> }
) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'manage_ingestion');
    const { jobId } = await context.params;

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const parsed = parseJobControlBody(rawBody);
    const updated = await createAdminIngestionService(principal.id).controlJob(principal, {
      jobId,
      action: parsed.action,
    });
    assertSafeStudentPayload(updated);
    return NextResponse.json(updated, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
