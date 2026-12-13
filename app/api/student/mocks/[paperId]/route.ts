import { NextRequest, NextResponse } from 'next/server';
import {
  authenticateStudentRequest,
  StudentAuthConfigurationError,
  toStudentAuthErrorResponse,
} from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  InvalidStudentMockFilterError,
  PublishedMockNotFoundError,
} from '@/src/application/services/studentMocksService';
import { createStudentMocksService } from '@/src/infrastructure/supabase/studentMocksRepository';

export async function GET(
  req: NextRequest,
  context: { readonly params: Promise<{ readonly paperId: string }> }
) {
  try {
    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      throw new StudentAuthConfigurationError('Student mock detail service is not configured.');
    }

    const actor = await authenticateStudentRequest(req);
    const { paperId } = await context.params;

    const detail = await createStudentMocksService().getMockDetail({
      paperId,
      expiresAt: actor.expiresAt,
      student: actor.student,
    });

    assertSafeStudentPayload(detail);

    return NextResponse.json(detail, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    if (err instanceof InvalidStudentMockFilterError) {
      return NextResponse.json(
        { error: err.message },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    if (err instanceof PublishedMockNotFoundError) {
      return NextResponse.json(
        { error: err.message },
        { status: 404, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    const authRes = toStudentAuthErrorResponse(err);
    authRes.headers.set('Cache-Control', 'no-store');
    return authRes;
  }
}
