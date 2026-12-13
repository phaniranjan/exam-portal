import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import SubjectPracticeSessionClient from '@/components/practice/SubjectPracticeSessionClient';
import {
  authenticateStudentRequest,
  STUDENT_SESSION_COOKIE,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertNoAnswerKeyLeak } from '@/src/application/dto/serverAssertions';
import type { PracticeSessionBundleDto } from '@/src/application/dto/studentPracticeSessions';
import {
  StudentAuthForbiddenError,
  StudentPinResetRequiredError,
  StudentSessionInvalidError,
} from '@/src/application/services/studentAuthService';
import {
  InvalidPracticeSessionInputError,
  PracticeSessionNotFoundError,
} from '@/src/application/services/studentPracticeSessionService';
import { AttemptOwnershipError } from '@/src/domain/attempts';
import { createStudentPracticeSessionServiceForUser } from '@/src/infrastructure/supabase/studentPracticeSessionRepository';

interface PracticeSessionPageProps {
  params: Promise<{ sessionId: string }>;
}

async function SubjectPracticeSessionLoader({
  params,
}: PracticeSessionPageProps) {
  const { sessionId } = await params;
  const cookieStore = await cookies();

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return (
      <SubjectPracticeSessionClient
        sessionId={sessionId}
        initialBundle={null}
        initialError={{
          kind: 'unavailable',
          message:
            'Practice sessions are temporarily unavailable while exam services are being configured.',
        }}
      />
    );
  }

  const rawToken = cookieStore.get(STUDENT_SESSION_COOKIE)?.value;
  if (!rawToken || !rawToken.trim()) {
    redirect('/login?reason=session_required');
  }

  let bundle: PracticeSessionBundleDto | null = null;
  let shouldRedirectToLogin = false;
  let forbiddenMessage: string | null = null;
  let notFoundMessage: string | null = null;
  let unavailableMessage: string | null = null;

  try {
    const req = new Request('http://localhost/practice/session', {
      headers: {
        cookie: `${STUDENT_SESSION_COOKIE}=${encodeURIComponent(rawToken)}`,
      },
    });
    const actor = await authenticateStudentRequest(req);
    const loaded = await createStudentPracticeSessionServiceForUser(
      actor.student.id
    ).getSessionBundle(actor.student, sessionId);

    if (loaded.status !== 'EVALUATED') {
      assertNoAnswerKeyLeak(loaded, 'practiceSessionPageBundle');
    }
    bundle = loaded;
  } catch (err) {
    if (err instanceof StudentSessionInvalidError) {
      shouldRedirectToLogin = true;
    } else if (
      err instanceof StudentAuthForbiddenError ||
      err instanceof StudentPinResetRequiredError ||
      err instanceof AttemptOwnershipError
    ) {
      forbiddenMessage = err.message;
    } else if (
      err instanceof PracticeSessionNotFoundError ||
      err instanceof InvalidPracticeSessionInputError
    ) {
      notFoundMessage = err.message;
    } else if (err instanceof StudentAuthConfigurationError) {
      unavailableMessage =
        'Authentication services are temporarily unavailable. Please try again shortly.';
    } else {
      console.error('[practice-session-page] Failed to load practice session:', err);
      unavailableMessage =
        'Unable to load your practice session right now. Please try again.';
    }
  }

  if (shouldRedirectToLogin) {
    redirect('/login?reason=session_expired');
  }

  if (forbiddenMessage) {
    return (
      <SubjectPracticeSessionClient
        initialBundle={null}
        initialError={{ kind: 'forbidden', message: forbiddenMessage }}
      />
    );
  }

  if (notFoundMessage) {
    return (
      <SubjectPracticeSessionClient
        initialBundle={null}
        initialError={{ kind: 'not_found', message: notFoundMessage }}
      />
    );
  }

  if (unavailableMessage || !bundle) {
    return (
      <SubjectPracticeSessionClient
        sessionId={sessionId}
        initialBundle={null}
        initialError={{
          kind: 'unavailable',
          message:
            unavailableMessage ??
            'Unable to load your practice session right now. Please try again.',
        }}
      />
    );
  }

  return <SubjectPracticeSessionClient sessionId={sessionId} initialBundle={bundle} />;
}

export default function SubjectPracticeSessionPage({
  params,
}: PracticeSessionPageProps) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center px-4">
          <div className="text-sm font-medium text-slate-600 dark:text-slate-300">
            Loading your practice session...
          </div>
        </div>
      }
    >
      <SubjectPracticeSessionLoader params={params} />
    </Suspense>
  );
}
