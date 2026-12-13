import { NextRequest, NextResponse } from 'next/server';
import {
  authenticateStudentRequest,
  StudentAuthConfigurationError,
  toStudentAuthErrorResponse,
} from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import type {
  StudentMockAttemptState,
  StudentMockLanguageCode,
} from '@/src/application/dto/studentMocks';
import {
  InvalidStudentMockFilterError,
  type StudentMockListFilters,
} from '@/src/application/services/studentMocksService';
import { createStudentMocksService } from '@/src/infrastructure/supabase/studentMocksRepository';

function parseMocksQueryFilters(req: NextRequest): StudentMockListFilters {
  const sp = req.nextUrl.searchParams;

  const rawTargetClass = sp.get('targetClass');
  let targetClass: 6 | 9 | undefined;
  if (rawTargetClass !== null && rawTargetClass.trim() !== '') {
    if (rawTargetClass === '6') targetClass = 6;
    else if (rawTargetClass === '9') targetClass = 9;
    else throw new InvalidStudentMockFilterError('targetClass must be 6 or 9.');
  }

  const rawLang = sp.get('languageCode')?.trim() ?? '';
  const languageCode = rawLang ? (rawLang as StudentMockLanguageCode) : undefined;

  const rawState = sp.get('attemptState')?.trim() ?? '';
  const attemptState = rawState ? (rawState as StudentMockAttemptState) : undefined;

  const examSlug = sp.get('examSlug')?.trim() || undefined;
  const searchQuery = sp.get('q')?.trim() || undefined;

  return {
    examSlug,
    targetClass,
    languageCode,
    attemptState,
    searchQuery,
  };
}

export async function GET(req: NextRequest) {
  try {
    if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
      throw new StudentAuthConfigurationError('Student mock listing service is not configured.');
    }

    // Authenticate exclusively via opaque HTTP-only student session cookie.
    const actor = await authenticateStudentRequest(req);
    const filters = parseMocksQueryFilters(req);

    const payload = await createStudentMocksService().listMocks({
      expiresAt: actor.expiresAt,
      student: actor.student,
      filters,
    });

    assertSafeStudentPayload(payload);

    return NextResponse.json(payload, {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    if (err instanceof InvalidStudentMockFilterError) {
      return NextResponse.json(
        { error: err.message },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    const authResponse = toStudentAuthErrorResponse(err);
    authResponse.headers.set('Cache-Control', 'no-store');
    return authResponse;
  }
}
