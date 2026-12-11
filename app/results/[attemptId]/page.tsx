import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import AttemptResultDetailClient from '@/components/results/AttemptResultDetailClient';
import {
  authenticateStudentRequest,
  STUDENT_SESSION_COOKIE,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertNoSessionTokenLeak } from '@/src/application/dto/serverAssertions';
import type { StudentResultDetailDto } from '@/src/application/dto/studentResults';
import {
  AttemptNotEvaluatedError,
} from '@/src/application/services/studentResultsService';
import {
  StudentAuthForbiddenError,
  StudentPinResetRequiredError,
  StudentSessionInvalidError,
} from '@/src/application/services/studentAuthService';
import { AttemptNotFoundError } from '@/src/application/services/attemptSubmissionService';
import { AttemptOwnershipError } from '@/src/domain/attempts';
import { createStudentResultsServiceForUser } from '@/src/infrastructure/supabase/studentResultsRepository';

interface AttemptResultDetailPageProps {
  readonly params: Promise<{ attemptId: string }>;
}

async function AttemptResultDetailLoader({
  params,
}: AttemptResultDetailPageProps) {
  const cookieStore = await cookies();
  const { attemptId } = await params;

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return (
      <AttemptResultDetailClient
        initialDetail={null}
        errorState={{
          title: 'Service unavailable',
          message: 'Results service is temporarily unavailable while exam services are being configured.',
        }}
      />
    );
  }

  const rawToken = cookieStore.get(STUDENT_SESSION_COOKIE)?.value;
  if (!rawToken || !rawToken.trim()) {
    redirect('/login?reason=session_required');
  }

  let detail: StudentResultDetailDto | null = null;
  let shouldRedirectToLogin = false;
  let errorState: { title: string; message: string } | null = null;

  try {
    const req = new Request(`http://localhost/results/${encodeURIComponent(attemptId)}`, {
      headers: {
        cookie: `${STUDENT_SESSION_COOKIE}=${encodeURIComponent(rawToken)}`,
      },
    });
    const actor = await authenticateStudentRequest(req);
    const loaded = await createStudentResultsServiceForUser(actor.student.id).getAttemptResultDetail(
      actor.student,
      attemptId
    );
    assertNoSessionTokenLeak(loaded);
    detail = loaded;
  } catch (err) {
    if (err instanceof StudentSessionInvalidError) {
      shouldRedirectToLogin = true;
    } else if (
      err instanceof StudentAuthForbiddenError ||
      err instanceof StudentPinResetRequiredError
    ) {
      errorState = {
        title: 'Access paused',
        message:
          'Your student account access is currently paused. Please ask your parent or guardian to review consent or reset your PIN.',
      };
    } else if (err instanceof AttemptOwnershipError) {
      errorState = {
        title: 'Result not accessible',
        message: 'You do not have permission to view this exam result.',
      };
    } else if (err instanceof AttemptNotFoundError) {
      errorState = {
        title: 'Attempt not found',
        message: 'We could not find an exam result with that reference.',
      };
    } else if (err instanceof AttemptNotEvaluatedError) {
      errorState = {
        title: 'Result not ready yet',
        message: 'This attempt has not been evaluated yet. Please check back shortly.',
      };
    } else if (err instanceof StudentAuthConfigurationError) {
      errorState = {
        title: 'Service unavailable',
        message: 'Results service is temporarily unavailable right now. Please try again later.',
      };
    } else {
      errorState = {
        title: 'Unable to load result',
        message: 'We could not load this exam result right now. Please try again in a moment.',
      };
    }
  }

  if (shouldRedirectToLogin) {
    redirect('/login?reason=session_expired');
  }

  if (errorState || !detail) {
    return (
      <AttemptResultDetailClient
        initialDetail={null}
        errorState={
          errorState ?? {
            title: 'Unable to load result',
            message: 'We could not load this exam result right now. Please try again in a moment.',
          }
        }
      />
    );
  }

  return <AttemptResultDetailClient initialDetail={detail} />;
}

export default function AttemptResultDetailPage({
  params,
}: AttemptResultDetailPageProps) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
          <div className="flex flex-col items-center space-y-3">
            <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
            <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
              Loading your attempt scorecard...
            </p>
          </div>
        </div>
      }
    >
      <AttemptResultDetailLoader params={params} />
    </Suspense>
  );
}
