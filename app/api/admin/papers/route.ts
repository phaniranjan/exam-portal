import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { parseHistoricalPaperBody } from '@/lib/adminHistoricalPaperPayload';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  InvalidAdminInputError,
  type PaperLanguageCode,
  type PaperLifecycleStatus,
} from '@/src/domain/admin';
import { createAdminHistoricalPaperService } from '@/src/infrastructure/supabase/adminRepository';

const VALID_STATUSES: readonly PaperLifecycleStatus[] = [
  'draft',
  'in_review',
  'approved',
  'published',
  'rejected',
  'archived',
];

const VALID_LANGUAGES: readonly PaperLanguageCode[] = ['en', 'hi', 'bilingual_en_hi'];

function parsePositiveInt(raw: string | null, label: string): number | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new InvalidAdminInputError(`${label} must be a positive integer.`);
  }
  return parsed;
}

export async function GET(req: NextRequest) {
  try {
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const sp = req.nextUrl.searchParams;

    const rawClass = sp.get('targetClass');
    let targetClass: 6 | 9 | undefined;
    if (rawClass && rawClass.trim() !== '') {
      if (rawClass === '6') targetClass = 6;
      else if (rawClass === '9') targetClass = 9;
      else throw new InvalidAdminInputError('targetClass filter must be 6 or 9.');
    }

    const rawStatus = sp.get('status');
    let lifecycleStatus: PaperLifecycleStatus | undefined;
    if (rawStatus && rawStatus.trim() !== '') {
      if (!VALID_STATUSES.includes(rawStatus as PaperLifecycleStatus)) {
        throw new InvalidAdminInputError(`Invalid lifecycle status filter "${rawStatus}".`);
      }
      lifecycleStatus = rawStatus as PaperLifecycleStatus;
    }

    const rawLang = sp.get('languageCode');
    let languageCode: PaperLanguageCode | undefined;
    if (rawLang && rawLang.trim() !== '') {
      if (!VALID_LANGUAGES.includes(rawLang as PaperLanguageCode)) {
        throw new InvalidAdminInputError(`Invalid languageCode filter "${rawLang}".`);
      }
      languageCode = rawLang as PaperLanguageCode;
    }

    const rawYear = sp.get('year');
    let year: number | undefined;
    if (rawYear && rawYear.trim() !== '') {
      const parsedYear = Number(rawYear);
      if (!Number.isInteger(parsedYear) || parsedYear < 1990 || parsedYear > 2100) {
        throw new InvalidAdminInputError('year filter must be an integer between 1990 and 2100.');
      }
      year = parsedYear;
    }

    const result = await createAdminHistoricalPaperService(principal.id).listPapers(principal, {
      examId: sp.get('examId')?.trim() || undefined,
      targetClass,
      year,
      languageCode,
      lifecycleStatus,
      searchQuery: sp.get('q')?.trim() || undefined,
      page: parsePositiveInt(sp.get('page'), 'page'),
      pageSize: parsePositiveInt(sp.get('pageSize'), 'pageSize'),
    });

    assertSafeStudentPayload(result);
    return NextResponse.json(result, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'manage_historical_papers');

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const parsed = parseHistoricalPaperBody(rawBody);
    const created = await createAdminHistoricalPaperService(principal.id).createPaper(
      principal,
      parsed
    );

    const payload = { paper: created };
    assertSafeStudentPayload(payload);
    return NextResponse.json(payload, {
      status: 201,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
