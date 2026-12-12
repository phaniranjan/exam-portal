import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  InvalidAdminInputError,
  type QuestionLifecycleStatus,
  type QuestionOriginSource,
} from '@/src/domain/admin';
import { createAdminFoundationService } from '@/src/infrastructure/supabase/adminRepository';

const VALID_STATUSES: readonly QuestionLifecycleStatus[] = [
  'draft',
  'in_review',
  'approved',
  'published',
  'rejected',
  'retired',
];

const VALID_ORIGINS: readonly QuestionOriginSource[] = [
  'MANUAL_AUTHORED',
  'AI_EXTRACTED',
  'SEED_IMPORT',
];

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
    let lifecycleStatus: QuestionLifecycleStatus | undefined;
    if (rawStatus && rawStatus.trim() !== '') {
      if (!VALID_STATUSES.includes(rawStatus as QuestionLifecycleStatus)) {
        throw new InvalidAdminInputError(`Invalid lifecycle status filter "${rawStatus}".`);
      }
      lifecycleStatus = rawStatus as QuestionLifecycleStatus;
    }

    const rawOrigin = sp.get('originSource');
    let originSource: QuestionOriginSource | undefined;
    if (rawOrigin && rawOrigin.trim() !== '') {
      if (!VALID_ORIGINS.includes(rawOrigin as QuestionOriginSource)) {
        throw new InvalidAdminInputError(`Invalid originSource filter "${rawOrigin}".`);
      }
      originSource = rawOrigin as QuestionOriginSource;
    }

    const listed = await createAdminFoundationService(principal.id).listQuestionBank(principal, {
      examId: sp.get('examId')?.trim() || undefined,
      targetClass,
      subjectId: sp.get('subjectId')?.trim() || undefined,
      sectionId: sp.get('sectionId')?.trim() || undefined,
      lifecycleStatus,
      originSource,
      searchQuery: sp.get('q')?.trim() || undefined,
      page: parsePositiveInt(sp.get('page'), 'page'),
      pageSize: parsePositiveInt(sp.get('pageSize'), 'pageSize'),
    });

    assertSafeStudentPayload(listed);
    return NextResponse.json(listed, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
