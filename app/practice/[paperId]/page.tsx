import { Suspense } from 'react';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import PracticePaperClient from '@/components/practice/PracticePaperClient';
import { ExamCatalogError, getTestPaperBySlug } from '@/lib/examService';
import {
  authenticateStudentRequest,
  STUDENT_SESSION_COOKIE,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import type { PublicExamPaperBundle } from '@/src/application/dto/exam';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  StudentAuthForbiddenError,
  StudentPinResetRequiredError,
  StudentSessionInvalidError,
} from '@/src/application/services/studentAuthService';
import { createStudentBookmarksServiceForUser } from '@/src/infrastructure/supabase/studentBookmarksRepository';

interface PracticePageProps {
  readonly params: Promise<{ paperId: string }>;
  readonly searchParams: Promise<{ questionId?: string }>;
}

async function PracticePaperLoader({ params, searchParams }: PracticePageProps) {
  const cookieStore = await cookies();
  const [{ paperId }, query] = await Promise.all([params, searchParams]);

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-4">
        <div className="max-w-md w-full bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 text-center space-y-4">
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            Practice Mode Unavailable
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Practice services are temporarily unavailable while exam services are being configured.
          </p>
          <Link
            href="/dashboard"
            className="inline-flex items-center px-5 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold"
          >
            Back to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  const rawToken = cookieStore.get(STUDENT_SESSION_COOKIE)?.value;
  if (!rawToken || !rawToken.trim()) {
    redirect('/login?reason=session_required');
  }

  let bundle: PublicExamPaperBundle | null = null;
  let bookmarkedIds: readonly string[] = [];
  let shouldRedirectToLogin = false;
  let shouldNotFound = false;
  let errorMessage: string | null = null;

  try {
    const req = new Request(`http://localhost/practice/${encodeURIComponent(paperId)}`, {
      headers: {
        cookie: `${STUDENT_SESSION_COOKIE}=${encodeURIComponent(rawToken)}`,
      },
    });
    const actor = await authenticateStudentRequest(req);
    const loadedBundle = await getTestPaperBySlug(paperId);
    if (!loadedBundle) {
      shouldNotFound = true;
    } else {
      assertSafeStudentPayload(loadedBundle);
      const ids = await createStudentBookmarksServiceForUser(
        actor.student.id
      ).listBookmarkedQuestionIdsForPaper(actor.student, loadedBundle.paper.id);
      bundle = loadedBundle;
      bookmarkedIds = ids;
    }
  } catch (err) {
    if (err instanceof StudentSessionInvalidError) {
      shouldRedirectToLogin = true;
    } else if (
      err instanceof StudentAuthForbiddenError ||
      err instanceof StudentPinResetRequiredError
    ) {
      errorMessage =
        'Your student account access is currently paused. Please ask your parent or guardian to review consent or reset your PIN.';
    } else if (err instanceof ExamCatalogError || err instanceof StudentAuthConfigurationError) {
      errorMessage = 'We could not load this practice paper right now. Please try again later.';
    } else {
      errorMessage = 'We could not open Practice Mode right now. Please try again in a moment.';
    }
  }

  if (shouldRedirectToLogin) {
    redirect('/login?reason=session_expired');
  }

  if (shouldNotFound) {
    notFound();
  }

  if (errorMessage || !bundle) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-4">
        <div className="max-w-md w-full bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 text-center space-y-4">
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            Unable to Open Practice Mode
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {errorMessage ?? 'Practice paper could not be loaded.'}
          </p>
          <Link
            href="/dashboard"
            className="inline-flex items-center px-5 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold"
          >
            Back to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  return (
    <PracticePaperClient
      bundle={bundle}
      initialBookmarkedIds={bookmarkedIds}
      initialQuestionId={query.questionId ?? null}
    />
  );
}

export default function PracticePaperPage({
  params,
  searchParams,
}: PracticePageProps) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
          <div className="flex flex-col items-center space-y-3">
            <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
            <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
              Loading practice workspace...
            </p>
          </div>
        </div>
      }
    >
      <PracticePaperLoader params={params} searchParams={searchParams} />
    </Suspense>
  );
}
