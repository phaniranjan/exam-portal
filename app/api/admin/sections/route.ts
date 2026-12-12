import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { createAdminFoundationService } from '@/src/infrastructure/supabase/adminRepository';

interface CreateSectionBody {
  examId?: unknown;
  targetClass?: unknown;
  subjectId?: unknown;
  slug?: unknown;
  name?: unknown;
  displayOrder?: unknown;
  defaultQuestionCount?: unknown;
  defaultMarksPerQuestion?: unknown;
}

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'manage_taxonomy');

    let body: CreateSectionBody;
    try {
      body = (await req.json()) as CreateSectionBody;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const created = await createAdminFoundationService(principal.id).createExamSection(
      principal,
      {
        examId: typeof body.examId === 'string' ? body.examId : '',
        targetClass: Number(body.targetClass) === 9 ? 9 : 6,
        subjectId: typeof body.subjectId === 'string' ? body.subjectId : null,
        slug: typeof body.slug === 'string' ? body.slug : '',
        name: typeof body.name === 'string' ? body.name : '',
        displayOrder: typeof body.displayOrder === 'number' ? body.displayOrder : 1,
        defaultQuestionCount:
          typeof body.defaultQuestionCount === 'number' ? body.defaultQuestionCount : 25,
        defaultMarksPerQuestion:
          typeof body.defaultMarksPerQuestion === 'number' ? body.defaultMarksPerQuestion : 2,
      }
    );
    assertSafeStudentPayload(created);

    return NextResponse.json(
      { section: created },
      { status: 201, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
