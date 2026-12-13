import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import AdminHistoricalPapersClient from '@/components/admin/AdminHistoricalPapersClient';
import { AdminAuthConfigurationError, authenticateAdminRequest } from '@/lib/adminAuthServer';
import { AuthenticationError } from '@/lib/authServer';
import { GUARDIAN_ACCESS_COOKIE } from '@/lib/guardianAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import type {
  AdminHistoricalPaperListDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  AdminAuthRequiredError,
  AdminForbiddenError,
  type PaperLanguageCode,
  type PaperLifecycleStatus,
} from '@/src/domain/admin';
import {
  createAdminFoundationService,
  createAdminHistoricalPaperService,
} from '@/src/infrastructure/supabase/adminRepository';

interface AdminHistoricalPapersPageProps {
  readonly searchParams: Promise<{
    readonly q?: string;
    readonly examId?: string;
    readonly targetClass?: string;
    readonly year?: string;
    readonly languageCode?: string;
    readonly status?: string;
    readonly page?: string;
  }>;
}

const VALID_STATUSES: readonly PaperLifecycleStatus[] = [
  'draft',
  'in_review',
  'approved',
  'published',
  'rejected',
  'archived',
];

const VALID_LANGUAGES: readonly PaperLanguageCode[] = ['en', 'hi', 'bilingual_en_hi'];

async function AdminHistoricalPapersLoader({
  searchParams,
}: AdminHistoricalPapersPageProps) {
  const cookieStore = await cookies();
  const params = await searchParams;

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return (
      <AdminHistoricalPapersClient
        initialPapers={null}
        taxonomy={null}
        errorMessage="Historical Paper Catalogue is unavailable until Supabase server credentials are configured."
      />
    );
  }

  const rawAccessToken = cookieStore.get(GUARDIAN_ACCESS_COOKIE)?.value;
  if (!rawAccessToken || !rawAccessToken.trim()) {
    redirect('/admin/login?reason=session_required');
  }

  let initialPapers: AdminHistoricalPaperListDto | null = null;
  let taxonomy: AdminTaxonomyOverviewDto | null = null;
  let redirectReason: string | null = null;
  let errorMessage: string | null = null;

  const targetClass =
    params.targetClass === '6' ? 6 : params.targetClass === '9' ? 9 : undefined;
  const parsedYear = params.year ? Number(params.year) : undefined;
  const year =
    parsedYear !== undefined && Number.isInteger(parsedYear) && parsedYear >= 1990 && parsedYear <= 2100
      ? parsedYear
      : undefined;
  const languageCode = VALID_LANGUAGES.includes(params.languageCode as PaperLanguageCode)
    ? (params.languageCode as PaperLanguageCode)
    : undefined;
  const lifecycleStatus = VALID_STATUSES.includes(params.status as PaperLifecycleStatus)
    ? (params.status as PaperLifecycleStatus)
    : undefined;
  const parsedPage = params.page ? Number(params.page) : 1;
  const page = Number.isInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;

  try {
    const req = new Request('http://localhost/admin/papers', {
      headers: {
        cookie: `${GUARDIAN_ACCESS_COOKIE}=${encodeURIComponent(rawAccessToken)}`,
      },
    });
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const [loadedPapers, loadedTaxonomy] = await Promise.all([
      createAdminHistoricalPaperService(principal.id).listPapers(principal, {
        examId: params.examId?.trim() || undefined,
        targetClass,
        year,
        languageCode,
        lifecycleStatus,
        searchQuery: params.q?.trim() || undefined,
        page,
      }),
      createAdminFoundationService(principal.id).getTaxonomyOverview(principal),
    ]);

    assertSafeStudentPayload(loadedPapers);
    assertSafeStudentPayload(loadedTaxonomy);
    initialPapers = loadedPapers;
    taxonomy = loadedTaxonomy;
  } catch (err) {
    if (err instanceof AuthenticationError || err instanceof AdminAuthRequiredError) {
      redirectReason = 'session_expired';
    } else if (err instanceof AdminForbiddenError) {
      redirectReason = 'forbidden';
    } else if (err instanceof AdminAuthConfigurationError) {
      errorMessage = 'Admin authentication service is currently unconfigured.';
    } else {
      errorMessage = 'Unable to load Historical Paper Catalogue right now.';
    }
  }

  if (redirectReason) {
    redirect(`/admin/login?reason=${redirectReason}`);
  }

  return (
    <AdminHistoricalPapersClient
      initialPapers={initialPapers}
      taxonomy={taxonomy}
      initialFilters={{
        searchQuery: params.q,
        examId: params.examId,
        targetClass: params.targetClass,
        year: params.year,
        languageCode: params.languageCode,
        lifecycleStatus: params.status,
      }}
      errorMessage={errorMessage}
    />
  );
}

export default function AdminHistoricalPapersPage({
  searchParams,
}: AdminHistoricalPapersPageProps) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
          Loading Historical Paper Catalogue...
        </div>
      }
    >
      <AdminHistoricalPapersLoader searchParams={searchParams} />
    </Suspense>
  );
}
