import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import AdminIngestionClient from '@/components/admin/AdminIngestionClient';
import { AdminAuthConfigurationError, authenticateAdminRequest } from '@/lib/adminAuthServer';
import { AuthenticationError } from '@/lib/authServer';
import { GUARDIAN_ACCESS_COOKIE } from '@/lib/guardianAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import type {
  AdminExtractionDraftQueueDto,
  AdminIngestionOverviewDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { AdminAuthRequiredError, AdminForbiddenError } from '@/src/domain/admin';
import {
  createAdminFoundationService,
  createAdminIngestionService,
} from '@/src/infrastructure/supabase/adminRepository';

async function AdminIngestionLoader() {
  const cookieStore = await cookies();

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return (
      <AdminIngestionClient
        initialOverview={null}
        initialDraftQueue={null}
        taxonomy={null}
        errorMessage="PDF Ingestion Pipeline is unavailable until Supabase server credentials are configured."
      />
    );
  }

  const rawAccessToken = cookieStore.get(GUARDIAN_ACCESS_COOKIE)?.value;
  if (!rawAccessToken || !rawAccessToken.trim()) {
    redirect('/admin/login?reason=session_required');
  }

  let initialOverview: AdminIngestionOverviewDto | null = null;
  let initialDraftQueue: AdminExtractionDraftQueueDto | null = null;
  let taxonomy: AdminTaxonomyOverviewDto | null = null;
  let redirectReason: string | null = null;
  let errorMessage: string | null = null;

  try {
    const req = new Request('http://localhost/admin/ingestion', {
      headers: {
        cookie: `${GUARDIAN_ACCESS_COOKIE}=${encodeURIComponent(rawAccessToken)}`,
      },
    });
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const ingestionService = createAdminIngestionService(principal.id);
    const [loadedOverview, loadedQueue, loadedTaxonomy] = await Promise.all([
      ingestionService.getOverview(principal),
      ingestionService.listDraftQueue(principal),
      createAdminFoundationService(principal.id).getTaxonomyOverview(principal),
    ]);

    assertSafeStudentPayload(loadedOverview);
    assertSafeStudentPayload(loadedTaxonomy);
    initialOverview = loadedOverview;
    initialDraftQueue = loadedQueue;
    taxonomy = loadedTaxonomy;
  } catch (err) {
    if (err instanceof AuthenticationError || err instanceof AdminAuthRequiredError) {
      redirectReason = 'session_expired';
    } else if (err instanceof AdminForbiddenError) {
      redirectReason = 'forbidden';
    } else if (err instanceof AdminAuthConfigurationError) {
      errorMessage = 'Admin authentication service is currently unconfigured.';
    } else {
      errorMessage = 'Unable to load PDF Ingestion Pipeline right now.';
    }
  }

  if (redirectReason) {
    redirect(`/admin/login?reason=${redirectReason}`);
  }

  return (
    <AdminIngestionClient
      initialOverview={initialOverview}
      initialDraftQueue={initialDraftQueue}
      taxonomy={taxonomy}
      errorMessage={errorMessage}
    />
  );
}

export default function AdminIngestionPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
          Loading PDF Ingestion Pipeline...
        </div>
      }
    >
      <AdminIngestionLoader />
    </Suspense>
  );
}
