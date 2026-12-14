'use client';

import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  Layers,
  ScrollText,
  ShieldAlert,
  Sparkles,
  UploadCloud,
} from 'lucide-react';
import AdminNavShell from '@/components/admin/AdminNavShell';
import type { AdminDashboardSummaryDto } from '@/src/application/dto/admin';
import type { QuestionLifecycleStatus } from '@/src/domain/admin';

export interface AdminDashboardClientProps {
  readonly initialSummary: AdminDashboardSummaryDto | null;
  readonly errorMessage?: string | null;
}

const LIFECYCLE_META: readonly {
  readonly key: QuestionLifecycleStatus;
  readonly label: string;
  readonly tone: string;
}[] = [
  { key: 'draft', label: 'Draft', tone: 'border-slate-200 bg-white text-slate-900' },
  { key: 'in_review', label: 'In Review', tone: 'border-amber-200 bg-amber-50 text-amber-900' },
  { key: 'approved', label: 'Approved', tone: 'border-sky-200 bg-sky-50 text-sky-900' },
  { key: 'published', label: 'Published', tone: 'border-emerald-200 bg-emerald-50 text-emerald-900' },
  { key: 'rejected', label: 'Rejected', tone: 'border-rose-200 bg-rose-50 text-rose-900' },
  { key: 'retired', label: 'Retired', tone: 'border-zinc-200 bg-zinc-100 text-zinc-700' },
];

export default function AdminDashboardClient({
  initialSummary,
  errorMessage,
}: AdminDashboardClientProps) {
  const principal = initialSummary?.principal ?? null;

  return (
    <AdminNavShell principal={principal} activeTab="dashboard">
      <div className="space-y-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Admin Operations Console
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Manage exam taxonomy, monitor question lifecycle stages, and enforce four-eyes
              verification before publishing.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link
              href="/admin/question-bank"
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              <BookOpen className="h-4 w-4" />
              <span>Open Question Bank</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href="/admin/papers"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <ScrollText className="h-4 w-4" />
              <span>Historical Papers</span>
            </Link>
            <Link
              href="/admin/mocks"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <Sparkles className="h-4 w-4" />
              <span>Mock Generator</span>
            </Link>
            <Link
              href="/admin/coverage"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <BarChart3 className="h-4 w-4" />
              <span>Coverage &amp; Readiness</span>
            </Link>
            <Link
              href="/admin/ingestion"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <UploadCloud className="h-4 w-4" />
              <span>PDF Ingestion</span>
            </Link>
            <Link
              href="/admin/taxonomy"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <Layers className="h-4 w-4" />
              <span>Manage Taxonomy</span>
            </Link>
          </div>
        </div>

        {errorMessage || !initialSummary ? (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"
          >
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div>
              <div className="font-semibold">Admin summary unavailable</div>
              <p className="mt-1">
                {errorMessage ??
                  'Unable to load admin summary. Verify Supabase server configuration and staff permissions.'}
              </p>
            </div>
          </div>
        ) : (
          <>
            <section aria-label="Platform Overview" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <div className="flex items-center justify-between text-xs font-medium uppercase tracking-wide text-slate-500">
                  <span>Configured Exams</span>
                  <FileText className="h-4 w-4 text-slate-400" />
                </div>
                <div className="mt-2 text-3xl font-bold text-slate-900">
                  {initialSummary.totalExams}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <div className="flex items-center justify-between text-xs font-medium uppercase tracking-wide text-slate-500">
                  <span>Active Subjects</span>
                  <Layers className="h-4 w-4 text-slate-400" />
                </div>
                <div className="mt-2 text-3xl font-bold text-slate-900">
                  {initialSummary.activeSubjects}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <div className="flex items-center justify-between text-xs font-medium uppercase tracking-wide text-slate-500">
                  <span>Active Sections</span>
                  <ClipboardCheck className="h-4 w-4 text-slate-400" />
                </div>
                <div className="mt-2 text-3xl font-bold text-slate-900">
                  {initialSummary.activeSections}
                </div>
              </div>

              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-5">
                <div className="flex items-center justify-between text-xs font-medium uppercase tracking-wide text-emerald-700">
                  <span>Published Versions</span>
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                </div>
                <div className="mt-2 text-3xl font-bold text-emerald-900">
                  {initialSummary.lifecycleCounts.published}
                </div>
              </div>
            </section>

            <section aria-label="Question Lifecycle Pipeline" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-slate-900">
                  Question Lifecycle Pipeline
                </h2>
                <span className="text-xs text-slate-500">
                  AI-extracted drafts remain non-public until independent human approval.
                </span>
              </div>
              <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
                {LIFECYCLE_META.map((item) => (
                  <Link
                    key={item.key}
                    href={`/admin/question-bank?status=${item.key}`}
                    className={`rounded-xl border p-4 transition-shadow hover:shadow-sm ${item.tone}`}
                  >
                    <div className="text-xs font-semibold uppercase tracking-wide opacity-80">
                      {item.label}
                    </div>
                    <div className="mt-2 text-2xl font-bold">
                      {initialSummary.lifecycleCounts[item.key]}
                    </div>
                  </Link>
                ))}
              </div>
            </section>

            <section aria-label="Recent Administrative Audit Trail" className="rounded-xl border border-slate-200 bg-white">
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 text-slate-500" />
                  <h2 className="text-base font-semibold text-slate-900">
                    Recent Administrative Audit Log
                  </h2>
                </div>
                <span className="text-xs text-slate-500">Append-only audit trail</span>
              </div>
              {initialSummary.recentAuditLogs.length === 0 ? (
                <div className="px-5 py-8 text-center text-sm text-slate-500">
                  No administrative audit events recorded yet.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-slate-200 text-sm">
                    <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                      <tr>
                        <th className="px-5 py-3">Action</th>
                        <th className="px-5 py-3">Role</th>
                        <th className="px-5 py-3">Target</th>
                        <th className="px-5 py-3">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {initialSummary.recentAuditLogs.map((entry) => (
                        <tr key={entry.id}>
                          <td className="px-5 py-3 font-medium text-slate-900">{entry.action}</td>
                          <td className="px-5 py-3 text-slate-600">{entry.actorRole}</td>
                          <td className="px-5 py-3 text-slate-600">
                            {entry.targetType}: <span className="font-mono text-xs">{entry.targetId}</span>
                          </td>
                          <td className="px-5 py-3 text-slate-500">{entry.createdAt}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </AdminNavShell>
  );
}
