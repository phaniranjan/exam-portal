import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import AdminQuestionBankClient from '@/components/admin/AdminQuestionBankClient';
import { AdminAuthConfigurationError, authenticateAdminRequest } from '@/lib/adminAuthServer';
import { AuthenticationError } from '@/lib/authServer';
import { GUARDIAN_ACCESS_COOKIE } from '@/lib/guardianAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import type {
  AdminQuestionBankListDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  AdminAuthRequiredError,
  AdminForbiddenError,
  type QuestionLifecycleStatus,
  type QuestionOriginSource,
} from '@/src/domain/admin';
import { createAdminFoundationService } from '@/src/infrastructure/supabase/adminRepository';

interface AdminQuestionBankPageProps {
  readonly searchParams: Promise<{
    readonly q?: string;
    readonly examId?: string;
    readonly targetClass?: string;
    readonly subjectId?: string;
    readonly sectionId?: string;
    readonly status?: string;
    readonly originSource?: string;
    readonly page?: string;
  }>;
}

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

async function AdminQuestionBankLoader({ searchParams }: AdminQuestionBankPageProps) {
  const cookieStore = await cookies();
  const params = await searchParams;

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return (
      <AdminQuestionBankClient
        initialBank={null}
        taxonomy={null}
        errorMessage="Question Bank is unavailable until Supabase server credentials are configured."
      />
    );
  }

  const rawAccessToken = cookieStore.get(GUARDIAN_ACCESS_COOKIE)?.value;
  if (!rawAccessToken || !rawAccessToken.trim()) {
    redirect('/admin/login?reason=session_required');
  }

  let initialBank: AdminQuestionBankListDto | null = null;
  let taxonomy: AdminTaxonomyOverviewDto | null = null;
  let redirectReason: string | null = null;
  let errorMessage: string | null = null;

  const targetClass =
    params.targetClass === '6' ? 6 : params.targetClass === '9' ? 9 : undefined;
  const lifecycleStatus = VALID_STATUSES.includes(params.status as QuestionLifecycleStatus)
    ? (params.status as QuestionLifecycleStatus)
    : undefined;
  const originSource = VALID_ORIGINS.includes(params.originSource as QuestionOriginSource)
    ? (params.originSource as QuestionOriginSource)
    : undefined;
  const parsedPage = params.page ? Number(params.page) : 1;
  const page = Number.isInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;

  try {
    const req = new Request('http://localhost/admin/question-bank', {
      headers: {
        cookie: `${GUARDIAN_ACCESS_COOKIE}=${encodeURIComponent(rawAccessToken)}`,
      },
    });
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const service = createAdminFoundationService(principal.id);
    const [loadedBank, loadedTaxonomy] = await Promise.all([
      service.listQuestionBank(principal, {
        examId: params.examId?.trim() || undefined,
        targetClass,
        subjectId: params.subjectId?.trim() || undefined,
        sectionId: params.sectionId?.trim() || undefined,
        lifecycleStatus,
        originSource,
        searchQuery: params.q?.trim() || undefined,
        page,
      }),
      service.getTaxonomyOverview(principal),
    ]);

    assertSafeStudentPayload(loadedBank);
    assertSafeStudentPayload(loadedTaxonomy);
    initialBank = loadedBank;
    taxonomy = loadedTaxonomy;
  } catch (err) {
    if (err instanceof AuthenticationError || err instanceof AdminAuthRequiredError) {
      redirectReason = 'session_expired';
    } else if (err instanceof AdminForbiddenError) {
      redirectReason = 'forbidden';
    } else if (err instanceof AdminAuthConfigurationError) {
      errorMessage = 'Admin authentication service is currently unconfigured.';
    } else {
      errorMessage = 'Unable to load Question Bank right now.';
    }
  }

  if (redirectReason) {
    redirect(`/admin/login?reason=${redirectReason}`);
  }

  return (
    <AdminQuestionBankClient
      initialBank={initialBank}
      taxonomy={taxonomy}
      initialFilters={{
        searchQuery: params.q,
        examId: params.examId,
        targetClass: params.targetClass,
        subjectId: params.subjectId,
        sectionId: params.sectionId,
        lifecycleStatus: params.status,
        originSource: params.originSource,
      }}
      errorMessage={errorMessage}
    />
  );
}

export default function AdminQuestionBankPage({ searchParams }: AdminQuestionBankPageProps) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
          Loading Question Bank...
        </div>
      }
    >
      <AdminQuestionBankLoader searchParams={searchParams} />
    </Suspense>
  );
}
