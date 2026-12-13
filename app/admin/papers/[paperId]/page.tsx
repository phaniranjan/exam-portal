import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import AdminHistoricalPaperDetailClient from '@/components/admin/AdminHistoricalPaperDetailClient';
import { AdminAuthConfigurationError, authenticateAdminRequest } from '@/lib/adminAuthServer';
import { AuthenticationError } from '@/lib/authServer';
import { GUARDIAN_ACCESS_COOKIE } from '@/lib/guardianAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import type {
  AdminHistoricalPaperDetailDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  AdminAuthRequiredError,
  AdminForbiddenError,
  AdminNotFoundError,
} from '@/src/domain/admin';
import {
  createAdminFoundationService,
  createAdminHistoricalPaperService,
} from '@/src/infrastructure/supabase/adminRepository';

interface AdminHistoricalPaperDetailPageProps {
  readonly params: Promise<{ readonly paperId: string }>;
}

async function AdminHistoricalPaperDetailLoader({
  params,
}: AdminHistoricalPaperDetailPageProps) {
  const cookieStore = await cookies();
  const { paperId } = await params;

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return (
      <AdminHistoricalPaperDetailClient
        initialDetail={null}
        taxonomy={null}
        errorMessage="Historical paper detail is unavailable until Supabase server credentials are configured."
      />
    );
  }

  const rawAccessToken = cookieStore.get(GUARDIAN_ACCESS_COOKIE)?.value;
  if (!rawAccessToken || !rawAccessToken.trim()) {
    redirect('/admin/login?reason=session_required');
  }

  let initialDetail: AdminHistoricalPaperDetailDto | null = null;
  let taxonomy: AdminTaxonomyOverviewDto | null = null;
  let redirectReason: string | null = null;
  let errorMessage: string | null = null;

  try {
    const req = new Request(`http://localhost/admin/papers/${encodeURIComponent(paperId)}`, {
      headers: {
        cookie: `${GUARDIAN_ACCESS_COOKIE}=${encodeURIComponent(rawAccessToken)}`,
      },
    });
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const [loadedDetail, loadedTaxonomy] = await Promise.all([
      createAdminHistoricalPaperService(principal.id).getPaperDetail(principal, paperId),
      createAdminFoundationService(principal.id).getTaxonomyOverview(principal),
    ]);

    assertSafeStudentPayload(loadedDetail);
    assertSafeStudentPayload(loadedTaxonomy);
    initialDetail = loadedDetail;
    taxonomy = loadedTaxonomy;
  } catch (err) {
    if (err instanceof AuthenticationError || err instanceof AdminAuthRequiredError) {
      redirectReason = 'session_expired';
    } else if (err instanceof AdminForbiddenError) {
      redirectReason = 'forbidden';
    } else if (err instanceof AdminNotFoundError) {
      errorMessage = err.message;
    } else if (err instanceof AdminAuthConfigurationError) {
      errorMessage = 'Admin authentication service is currently unconfigured.';
    } else {
      errorMessage = 'Unable to load historical paper right now.';
    }
  }

  if (redirectReason) {
    redirect(`/admin/login?reason=${redirectReason}`);
  }

  return (
    <AdminHistoricalPaperDetailClient
      initialDetail={initialDetail}
      taxonomy={taxonomy}
      errorMessage={errorMessage}
    />
  );
}

export default function AdminHistoricalPaperDetailPage({
  params,
}: AdminHistoricalPaperDetailPageProps) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
          Loading Historical Paper...
        </div>
      }
    >
      <AdminHistoricalPaperDetailLoader params={params} />
    </Suspense>
  );
}
