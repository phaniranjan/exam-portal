import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { createAdminFoundationService } from '@/src/infrastructure/supabase/adminRepository';

interface UpdateExamBody {
  targetClasses?: unknown;
}

export async function PATCH(
  req: NextRequest,
  context: { readonly params: Promise<{ examId: string }> }
) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'manage_exams');
    const { examId } = await context.params;

    let body: UpdateExamBody;
    try {
      body = (await req.json()) as UpdateExamBody;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const targetClasses = Array.isArray(body.targetClasses)
      ? body.targetClasses.map(Number)
      : [];

    const updated = await createAdminFoundationService(principal.id).updateExamTargetClasses(
      principal,
      examId ?? '',
      targetClasses
    );
    assertSafeStudentPayload(updated);

    return NextResponse.json(
      { exam: updated },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
