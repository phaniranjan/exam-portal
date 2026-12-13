import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import AdminQuestionDetailClient from '@/components/admin/AdminQuestionDetailClient';
import { AdminAuthConfigurationError, authenticateAdminRequest } from '@/lib/adminAuthServer';
import { AuthenticationError } from '@/lib/authServer';
import { GUARDIAN_ACCESS_COOKIE } from '@/lib/guardianAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import type {
  AdminQuestionDetailDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  AdminAuthRequiredError,
  AdminForbiddenError,
  AdminNotFoundError,
} from '@/src/domain/admin';
import {
  createAdminAuthoringService,
  createAdminFoundationService,
} from '@/src/infrastructure/supabase/adminRepository';

interface AdminQuestionDetailPageProps {
  readonly params: Promise<{ readonly questionId: string }>;
}

async function AdminQuestionDetailLoader({ params }: AdminQuestionDetailPageProps) {
  const cookieStore = await cookies();
  const { questionId } = await params;

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return (
      <AdminQuestionDetailClient
        initialDetail={null}
        taxonomy={null}
        errorMessage="Question detail is unavailable until Supabase server credentials are configured."
      />
    );
  }

  const rawAccessToken = cookieStore.get(GUARDIAN_ACCESS_COOKIE)?.value;
  if (!rawAccessToken || !rawAccessToken.trim()) {
    redirect('/admin/login?reason=session_required');
  }

  let initialDetail: AdminQuestionDetailDto | null = null;
  let taxonomy: AdminTaxonomyOverviewDto | null = null;
  let redirectReason: string | null = null;
  let errorMessage: string | null = null;

  try {
    const req = new Request(`http://localhost/admin/questions/${encodeURIComponent(questionId)}`, {
      headers: {
        cookie: `${GUARDIAN_ACCESS_COOKIE}=${encodeURIComponent(rawAccessToken)}`,
      },
    });
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const [loadedDetail, loadedTaxonomy] = await Promise.all([
      createAdminAuthoringService(principal.id).getQuestionDetail(principal, questionId),
      createAdminFoundationService(principal.id).getTaxonomyOverview(principal),
    ]);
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
      errorMessage = 'Unable to load question version history right now.';
    }
  }

  if (redirectReason) {
    redirect(`/admin/login?reason=${redirectReason}`);
  }

  return (
    <AdminQuestionDetailClient
      initialDetail={initialDetail}
      taxonomy={taxonomy}
      errorMessage={errorMessage}
    />
  );
}

export default function AdminQuestionDetailPage({ params }: AdminQuestionDetailPageProps) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
          Loading Question Versions...
        </div>
      }
    >
      <AdminQuestionDetailLoader params={params} />
    </Suspense>
  );
}
