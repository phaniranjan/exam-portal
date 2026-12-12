import { Suspense } from 'react';
import { cookies } from 'next/headers';
import AdminLoginClient from '@/components/admin/AdminLoginClient';

interface AdminLoginPageProps {
  readonly searchParams: Promise<{ readonly reason?: string }>;
}

async function AdminLoginLoader({ searchParams }: AdminLoginPageProps) {
  await cookies();
  const params = await searchParams;
  return <AdminLoginClient initialReason={params.reason ?? null} />;
}

export default function AdminLoginPage({ searchParams }: AdminLoginPageProps) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
          Loading admin sign-in...
        </div>
      }
    >
      <AdminLoginLoader searchParams={searchParams} />
    </Suspense>
  );
}
