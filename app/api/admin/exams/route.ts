import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { createAdminFoundationService } from '@/src/infrastructure/supabase/adminRepository';

interface CreateExamBody {
  slug?: unknown;
  name?: unknown;
  targetClasses?: unknown;
}

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'manage_exams');

    let body: CreateExamBody;
    try {
      body = (await req.json()) as CreateExamBody;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const slug = typeof body.slug === 'string' ? body.slug : '';
    const name = typeof body.name === 'string' ? body.name : '';
    const targetClasses = Array.isArray(body.targetClasses)
      ? body.targetClasses.map(Number)
      : [];

    const created = await createAdminFoundationService(principal.id).createExam(principal, {
      slug,
      name,
      targetClasses,
    });
    assertSafeStudentPayload(created);

    return NextResponse.json(
      { exam: created },
      { status: 201, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
