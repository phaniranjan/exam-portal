import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import AdminQuestionAuthorClient from '@/components/admin/AdminQuestionAuthorClient';
import { AdminAuthConfigurationError, authenticateAdminRequest } from '@/lib/adminAuthServer';
import { AuthenticationError } from '@/lib/authServer';
import { GUARDIAN_ACCESS_COOKIE } from '@/lib/guardianAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import type { AdminTaxonomyOverviewDto } from '@/src/application/dto/admin';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { AdminAuthRequiredError, AdminForbiddenError } from '@/src/domain/admin';
import { createAdminFoundationService } from '@/src/infrastructure/supabase/adminRepository';

async function AdminNewQuestionLoader() {
  const cookieStore = await cookies();

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return (
      <AdminQuestionAuthorClient
        taxonomy={null}
        errorMessage="Question authoring is unavailable until Supabase server credentials are configured."
      />
    );
  }

  const rawAccessToken = cookieStore.get(GUARDIAN_ACCESS_COOKIE)?.value;
  if (!rawAccessToken || !rawAccessToken.trim()) {
    redirect('/admin/login?reason=session_required');
  }

  let taxonomy: AdminTaxonomyOverviewDto | null = null;
  let redirectReason: string | null = null;
  let errorMessage: string | null = null;

  try {
    const req = new Request('http://localhost/admin/questions/new', {
      headers: {
        cookie: `${GUARDIAN_ACCESS_COOKIE}=${encodeURIComponent(rawAccessToken)}`,
      },
    });
    const principal = await authenticateAdminRequest(req, 'author_questions');
    const loaded = await createAdminFoundationService(principal.id).getTaxonomyOverview(principal);
    assertSafeStudentPayload(loaded);
    taxonomy = loaded;
  } catch (err) {
    if (err instanceof AuthenticationError || err instanceof AdminAuthRequiredError) {
      redirectReason = 'session_expired';
    } else if (err instanceof AdminForbiddenError) {
      redirectReason = 'forbidden';
    } else if (err instanceof AdminAuthConfigurationError) {
      errorMessage = 'Admin authentication service is currently unconfigured.';
    } else {
      errorMessage = 'Unable to load question authoring taxonomy right now.';
    }
  }

  if (redirectReason) {
    redirect(`/admin/login?reason=${redirectReason}`);
  }

  return <AdminQuestionAuthorClient taxonomy={taxonomy} errorMessage={errorMessage} />;
}

export default function AdminNewQuestionPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
          Loading Question Authoring...
        </div>
      }
    >
      <AdminNewQuestionLoader />
    </Suspense>
  );
}
