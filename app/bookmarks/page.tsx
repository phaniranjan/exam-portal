import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import BookmarksClient from '@/components/bookmarks/BookmarksClient';
import {
  authenticateStudentRequest,
  STUDENT_SESSION_COOKIE,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import type { StudentBookmarksListDto } from '@/src/application/dto/studentBookmarks';
import {
  StudentAuthForbiddenError,
  StudentPinResetRequiredError,
  StudentSessionInvalidError,
} from '@/src/application/services/studentAuthService';
import { createStudentBookmarksServiceForUser } from '@/src/infrastructure/supabase/studentBookmarksRepository';

async function StudentBookmarksLoader() {
  const cookieStore = await cookies();

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return (
      <BookmarksClient
        initialData={null}
        errorMessage="Bookmarks service is temporarily unavailable while exam services are being configured."
      />
    );
  }

  const rawToken = cookieStore.get(STUDENT_SESSION_COOKIE)?.value;
  if (!rawToken || !rawToken.trim()) {
    redirect('/login?reason=session_required');
  }

  let data: StudentBookmarksListDto | null = null;
  let shouldRedirectToLogin = false;
  let errorMessage: string | null = null;

  try {
    const req = new Request('http://localhost/bookmarks', {
      headers: {
        cookie: `${STUDENT_SESSION_COOKIE}=${encodeURIComponent(rawToken)}`,
      },
    });
    const actor = await authenticateStudentRequest(req);
    const loaded = await createStudentBookmarksServiceForUser(actor.student.id).listBookmarks(
      actor.student
    );
    assertSafeStudentPayload(loaded);
    data = loaded;
  } catch (err) {
    if (err instanceof StudentSessionInvalidError) {
      shouldRedirectToLogin = true;
    } else if (
      err instanceof StudentAuthForbiddenError ||
      err instanceof StudentPinResetRequiredError
    ) {
      errorMessage =
        'Your student account access is currently paused. Please ask your parent or guardian to review consent or reset your PIN.';
    } else if (err instanceof StudentAuthConfigurationError) {
      errorMessage = 'Bookmarks service is temporarily unavailable right now. Please try again later.';
    } else {
      errorMessage = 'We could not load your saved bookmarks right now. Please try again in a moment.';
    }
  }

  if (shouldRedirectToLogin) {
    redirect('/login?reason=session_expired');
  }

  if (errorMessage || !data) {
    return (
      <BookmarksClient
        initialData={null}
        errorMessage={
          errorMessage ??
          'We could not load your saved bookmarks right now. Please try again in a moment.'
        }
      />
    );
  }

  return <BookmarksClient initialData={data} />;
}

export default function StudentBookmarksPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
          <div className="flex flex-col items-center space-y-3">
            <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
            <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
              Loading your saved bookmarks...
            </p>
          </div>
        </div>
      }
    >
      <StudentBookmarksLoader />
    </Suspense>
  );
}
