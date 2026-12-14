'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { BarChart3, BookOpen, Layers, LayoutDashboard, LogOut, ScrollText, ShieldCheck, Sparkles, UploadCloud } from 'lucide-react';
import type { AdminPrincipalDto } from '@/src/application/dto/admin';

export interface AdminNavShellProps {
  readonly principal: AdminPrincipalDto | null;
  readonly activeTab: 'dashboard' | 'coverage' | 'question-bank' | 'papers' | 'mocks' | 'ingestion' | 'taxonomy';
  readonly children: React.ReactNode;
}

const ROLE_LABELS: Record<string, string> = {
  admin: 'Admin',
  content_manager: 'Content Manager',
  reviewer: 'Reviewer',
};

export default function AdminNavShell({
  principal,
  activeTab,
  children,
}: AdminNavShellProps) {
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);

  async function handleLogout() {
    setSigningOut(true);
    try {
      await fetch('/api/admin/auth/logout', { method: 'POST' });
    } finally {
      router.push('/admin/login');
      router.refresh();
      setSigningOut(false);
    }
  }

  const navItems: readonly {
    readonly key: AdminNavShellProps['activeTab'];
    readonly href: string;
    readonly label: string;
    readonly icon: React.ReactNode;
  }[] = [
    {
      key: 'dashboard',
      href: '/admin',
      label: 'Dashboard',
      icon: <LayoutDashboard className="h-4 w-4" />,
    },
    {
      key: 'coverage',
      href: '/admin/coverage',
      label: 'Coverage & Readiness',
      icon: <BarChart3 className="h-4 w-4" />,
    },
    {
      key: 'question-bank',
      href: '/admin/question-bank',
      label: 'Question Bank',
      icon: <BookOpen className="h-4 w-4" />,
    },
    {
      key: 'papers',
      href: '/admin/papers',
      label: 'Historical Papers',
      icon: <ScrollText className="h-4 w-4" />,
    },
    {
      key: 'mocks',
      href: '/admin/mocks',
      label: 'Mock Generator',
      icon: <Sparkles className="h-4 w-4" />,
    },
    {
      key: 'ingestion',
      href: '/admin/ingestion',
      label: 'PDF Ingestion',
      icon: <UploadCloud className="h-4 w-4" />,
    },
    {
      key: 'taxonomy',
      href: '/admin/taxonomy',
      label: 'Taxonomy',
      icon: <Layers className="h-4 w-4" />,
    },
  ];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex items-center gap-6">
            <Link
              href="/admin"
              className="flex items-center gap-2 text-base font-semibold tracking-tight text-slate-900"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-white">
                <ShieldCheck className="h-4 w-4" />
              </span>
              <span>Exam Portal Admin</span>
            </Link>

            <nav aria-label="Admin Navigation" className="flex flex-wrap items-center gap-1">
              {navItems.map((item) => {
                const isActive = item.key === activeTab;
                return (
                  <Link
                    key={item.key}
                    href={item.href}
                    className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-3">
            {principal ? (
              <>
                <div className="hidden text-right sm:block">
                  <div className="text-sm font-medium text-slate-900">
                    {principal.displayName}
                  </div>
                  <div className="flex items-center justify-end gap-1.5 text-xs text-slate-500">
                    {principal.roles.map((role) => (
                      <span
                        key={role}
                        className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700"
                      >
                        {ROLE_LABELS[role] ?? role}
                      </span>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  disabled={signingOut}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50"
                >
                  <LogOut className="h-4 w-4" />
                  <span>{signingOut ? 'Signing out...' : 'Sign Out'}</span>
                </button>
              </>
            ) : (
              <Link
                href="/admin/login"
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
              >
                Staff Sign In
              </Link>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">{children}</main>
    </div>
  );
}
