import { Suspense } from 'react';
import StudentLoginClient from '@/components/auth/StudentLoginClient';

interface LoginPageProps {
  searchParams: Promise<{ reason?: string; signedOut?: string }>;
}

async function StudentLoginLoader({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  let notice: string | null = null;

  if (params.signedOut === '1') {
    notice = 'You have been signed out safely.';
  } else if (params.reason === 'session_expired') {
    notice = 'Your study session ended. Sign in again to continue.';
  } else if (params.reason === 'session_required') {
    notice = 'Please sign in with your username and PIN to open your dashboard.';
  }

  return <StudentLoginClient notice={notice} />;
}

export default function StudentLoginPage({ searchParams }: LoginPageProps) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
          <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
        </div>
      }
    >
      <StudentLoginLoader searchParams={searchParams} />
    </Suspense>
  );
}
