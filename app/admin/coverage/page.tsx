import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import AdminCoverageClient from '@/components/admin/AdminCoverageClient';
import { AdminAuthConfigurationError, authenticateAdminRequest } from '@/lib/adminAuthServer';
import { AuthenticationError } from '@/lib/authServer';
import { GUARDIAN_ACCESS_COOKIE } from '@/lib/guardianAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import type {
  AdminContentCoverageMatrixDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';
import {
  assertSafeCoverageReportPayload,
  assertSafeStudentPayload,
} from '@/src/application/dto/serverAssertions';
import { AdminAuthRequiredError, AdminForbiddenError } from '@/src/domain/admin';
import {
  createAdminCoverageService,
  createAdminFoundationService,
} from '@/src/infrastructure/supabase/adminRepository';

async function AdminCoverageLoader() {
  const cookieStore = await cookies();

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return (
      <AdminCoverageClient
        initialCoverage={null}
        taxonomy={null}
        errorMessage="Content Coverage & Readiness is unavailable until Supabase server credentials are configured."
      />
    );
  }

  const rawAccessToken = cookieStore.get(GUARDIAN_ACCESS_COOKIE)?.value;
  if (!rawAccessToken || !rawAccessToken.trim()) {
    redirect('/admin/login?reason=session_required');
  }

  let initialCoverage: AdminContentCoverageMatrixDto | null = null;
  let taxonomy: AdminTaxonomyOverviewDto | null = null;
  let redirectReason: string | null = null;
  let errorMessage: string | null = null;

  try {
    const req = new Request('http://localhost/admin/coverage', {
      headers: {
        cookie: `${GUARDIAN_ACCESS_COOKIE}=${encodeURIComponent(rawAccessToken)}`,
      },
    });
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const [loadedCoverage, loadedTaxonomy] = await Promise.all([
      createAdminCoverageService(principal.id).getCoverageMatrix(principal, {
        page: 1,
        pageSize: 25,
      }),
      createAdminFoundationService(principal.id).getTaxonomyOverview(principal),
    ]);

    assertSafeCoverageReportPayload(loadedCoverage);
    assertSafeStudentPayload(loadedTaxonomy);
    initialCoverage = loadedCoverage;
    taxonomy = loadedTaxonomy;
  } catch (err) {
    if (err instanceof AuthenticationError || err instanceof AdminAuthRequiredError) {
      redirectReason = 'session_expired';
    } else if (err instanceof AdminForbiddenError) {
      redirectReason = 'forbidden';
    } else if (err instanceof AdminAuthConfigurationError) {
      errorMessage = 'Admin authentication service is currently unconfigured.';
    } else {
      errorMessage = 'Unable to load Content Coverage & Readiness right now.';
    }
  }

  if (redirectReason) {
    redirect(`/admin/login?reason=${redirectReason}`);
  }

  return (
    <AdminCoverageClient
      initialCoverage={initialCoverage}
      taxonomy={taxonomy}
      errorMessage={errorMessage}
    />
  );
}

export default function AdminCoveragePage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
          Loading Content Coverage &amp; Readiness...
        </div>
      }
    >
      <AdminCoverageLoader />
    </Suspense>
  );
}
