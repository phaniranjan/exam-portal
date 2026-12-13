'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Plus,
  ScrollText,
  Search,
} from 'lucide-react';
import AdminNavShell from '@/components/admin/AdminNavShell';
import type {
  AdminHistoricalPaperListDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';
import type { PaperLifecycleStatus } from '@/src/domain/admin';

export interface AdminHistoricalPapersClientProps {
  readonly initialPapers: AdminHistoricalPaperListDto | null;
  readonly taxonomy: AdminTaxonomyOverviewDto | null;
  readonly initialFilters?: {
    readonly searchQuery?: string;
    readonly examId?: string;
    readonly targetClass?: string;
    readonly year?: string;
    readonly languageCode?: string;
    readonly lifecycleStatus?: string;
  };
  readonly errorMessage?: string | null;
}

const STATUS_STYLES: Record<PaperLifecycleStatus, string> = {
  draft: 'bg-slate-100 text-slate-700',
  in_review: 'bg-amber-100 text-amber-800',
  approved: 'bg-blue-100 text-blue-800',
  published: 'bg-emerald-100 text-emerald-800',
  rejected: 'bg-rose-100 text-rose-800',
  archived: 'bg-zinc-200 text-zinc-800',
};

const LANGUAGE_LABELS: Record<string, string> = {
  en: 'English',
  hi: 'Hindi',
  bilingual_en_hi: 'Bilingual (EN + HI)',
};

export default function AdminHistoricalPapersClient({
  initialPapers,
  taxonomy,
  initialFilters = {},
  errorMessage,
}: AdminHistoricalPapersClientProps) {
  const router = useRouter();
  const principal = initialPapers?.principal ?? taxonomy?.principal ?? null;
  const roles = principal?.roles ?? [];
  const canManage = roles.includes('admin') || roles.includes('content_manager');
  const exams = taxonomy?.exams ?? [];

  const [searchQuery, setSearchQuery] = useState(initialFilters.searchQuery ?? '');
  const [examIdFilter, setExamIdFilter] = useState(initialFilters.examId ?? '');
  const [classFilter, setClassFilter] = useState(initialFilters.targetClass ?? '');
  const [yearFilter, setYearFilter] = useState(initialFilters.year ?? '');
  const [languageFilter, setLanguageFilter] = useState(initialFilters.languageCode ?? '');
  const [statusFilter, setStatusFilter] = useState(initialFilters.lifecycleStatus ?? '');

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [createExamId, setCreateExamId] = useState(exams[0]?.id ?? '');
  const [createClass, setCreateClass] = useState<6 | 9>(6);
  const [createTitle, setCreateTitle] = useState('');
  const [createYear, setCreateYear] = useState('2024');
  const [createSession, setCreateSession] = useState('Annual');
  const [createSetCode, setCreateSetCode] = useState('');
  const [createLanguage, setCreateLanguage] = useState<'en' | 'hi' | 'bilingual_en_hi'>('en');
  const [createOfficialSource, setCreateOfficialSource] = useState('');
  const [createOfficialSourceUrl, setCreateOfficialSourceUrl] = useState('');
  const [createProvenanceNotes, setCreateProvenanceNotes] = useState('');
  const [createDurationMinutes, setCreateDurationMinutes] = useState('150');
  const [createTotalMarks, setCreateTotalMarks] = useState('300');
  const [createSectionsText, setCreateSectionsText] = useState(
    'Mathematics, Intelligence, Language, General Knowledge'
  );
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  function buildFilterUrl(page = 1): string {
    const params = new URLSearchParams();
    if (searchQuery.trim()) params.set('q', searchQuery.trim());
    if (examIdFilter) params.set('examId', examIdFilter);
    if (classFilter) params.set('targetClass', classFilter);
    if (yearFilter.trim()) params.set('year', yearFilter.trim());
    if (languageFilter) params.set('languageCode', languageFilter);
    if (statusFilter) params.set('status', statusFilter);
    if (page > 1) params.set('page', String(page));
    const qs = params.toString();
    return qs ? `/admin/papers?${qs}` : '/admin/papers';
  }

  function handleApplyFilters(e: React.FormEvent) {
    e.preventDefault();
    router.push(buildFilterUrl(1));
  }

  async function handleCreatePaper(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      const sections = createSectionsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch('/api/admin/papers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          examId: createExamId,
          targetClass: createClass,
          title: createTitle,
          year: Number(createYear),
          sessionLabel: createSession || null,
          paperSetCode: createSetCode || null,
          languageCode: createLanguage,
          officialSource: createOfficialSource || null,
          officialSourceUrl: createOfficialSourceUrl || null,
          provenanceNotes: createProvenanceNotes || null,
          durationMinutes: Number(createDurationMinutes),
          totalMarks: Number(createTotalMarks),
          sections,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body?.paper?.id) {
        setFormError(body?.error ?? 'Failed to register historical paper.');
        return;
      }
      router.push(`/admin/papers/${body.paper.id}`);
      router.refresh();
    } catch {
      setFormError('Network error while registering historical paper.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AdminNavShell principal={principal} activeTab="papers">
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Historical Paper Catalogue</h1>
            <p className="mt-1 text-sm text-slate-600">
              Manage official AISSEE and JNVST archival examination papers, provenance metadata, and review states.
            </p>
          </div>
          {canManage && (
            <button
              type="button"
              onClick={() => setShowCreateForm((prev) => !prev)}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              <Plus className="h-4 w-4" />
              <span>Register Historical Paper</span>
            </button>
          )}
        </div>

        {showCreateForm && canManage && (
          <form
            onSubmit={handleCreatePaper}
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">
                New Historical Paper Record (Draft)
              </h2>
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="text-xs font-medium text-slate-500 hover:text-slate-700"
              >
                Cancel
              </button>
            </div>

            {formError && (
              <div
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
              >
                {formError}
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="block text-xs font-medium text-slate-700">Examination</label>
                <select
                  value={createExamId}
                  onChange={(e) => setCreateExamId(e.target.value)}
                  required
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="">Select exam</option>
                  {exams.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      {ex.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Target Class</label>
                <select
                  value={createClass}
                  onChange={(e) => setCreateClass(Number(e.target.value) === 9 ? 9 : 6)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value={6}>Class 6</option>
                  <option value={9}>Class 9</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Exam Year</label>
                <input
                  type="number"
                  min={1990}
                  max={2100}
                  value={createYear}
                  onChange={(e) => setCreateYear(e.target.value)}
                  required
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Language</label>
                <select
                  value={createLanguage}
                  onChange={(e) =>
                    setCreateLanguage(e.target.value as 'en' | 'hi' | 'bilingual_en_hi')
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="en">English (en)</option>
                  <option value="hi">Hindi (hi)</option>
                  <option value="bilingual_en_hi">Bilingual (en + hi)</option>
                </select>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700">Paper Title</label>
                <input
                  type="text"
                  value={createTitle}
                  onChange={(e) => setCreateTitle(e.target.value)}
                  placeholder="AISSEE 2023 Official Question Paper - Class 6 (Set A)"
                  required
                  minLength={5}
                  maxLength={180}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Session Label</label>
                <input
                  type="text"
                  value={createSession}
                  onChange={(e) => setCreateSession(e.target.value)}
                  placeholder="Annual / January"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Paper / Set Code</label>
                <input
                  type="text"
                  value={createSetCode}
                  onChange={(e) => setCreateSetCode(e.target.value)}
                  placeholder="Set A"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700">Official Source</label>
                <input
                  type="text"
                  value={createOfficialSource}
                  onChange={(e) => setCreateOfficialSource(e.target.value)}
                  placeholder="NTA AISSEE Official Information Bulletin Archive"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Duration (mins)</label>
                <input
                  type="number"
                  min={10}
                  max={360}
                  value={createDurationMinutes}
                  onChange={(e) => setCreateDurationMinutes(e.target.value)}
                  required
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Total Marks</label>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  step="0.5"
                  value={createTotalMarks}
                  onChange={(e) => setCreateTotalMarks(e.target.value)}
                  required
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">Official Source URL</label>
                <input
                  type="url"
                  value={createOfficialSourceUrl}
                  onChange={(e) => setCreateOfficialSourceUrl(e.target.value)}
                  placeholder="https://exams.nta.ac.in/AISSEE/"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Sections (comma separated)
                </label>
                <input
                  type="text"
                  value={createSectionsText}
                  onChange={(e) => setCreateSectionsText(e.target.value)}
                  required
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">Provenance Notes</label>
              <textarea
                rows={2}
                value={createProvenanceNotes}
                onChange={(e) => setCreateProvenanceNotes(e.target.value)}
                placeholder="Booklet code, archival source details, or syllabus remarks..."
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {submitting ? 'Registering...' : 'Create Historical Paper Draft'}
              </button>
            </div>
          </form>
        )}

        <form
          onSubmit={handleApplyFilters}
          className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-6"
        >
          <div className="lg:col-span-2">
            <label className="sr-only" htmlFor="paper-search">
              Search papers
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                id="paper-search"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search title, source, session, set..."
                className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm"
              />
            </div>
          </div>

          <select
            value={examIdFilter}
            onChange={(e) => setExamIdFilter(e.target.value)}
            aria-label="Filter by exam"
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          >
            <option value="">All Exams</option>
            {exams.map((ex) => (
              <option key={ex.id} value={ex.id}>
                {ex.name}
              </option>
            ))}
          </select>

          <select
            value={classFilter}
            onChange={(e) => setClassFilter(e.target.value)}
            aria-label="Filter by class"
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          >
            <option value="">All Classes</option>
            <option value="6">Class 6</option>
            <option value="9">Class 9</option>
          </select>

          <input
            type="number"
            min={1990}
            max={2100}
            value={yearFilter}
            onChange={(e) => setYearFilter(e.target.value)}
            placeholder="Year"
            aria-label="Filter by year"
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />

          <div className="flex gap-2">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by lifecycle status"
              className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
            >
              <option value="">All States</option>
              <option value="draft">Draft</option>
              <option value="in_review">In Review</option>
              <option value="approved">Approved</option>
              <option value="published">Published</option>
              <option value="rejected">Rejected</option>
              <option value="archived">Archived</option>
            </select>
            <select
              value={languageFilter}
              onChange={(e) => setLanguageFilter(e.target.value)}
              aria-label="Filter by language"
              className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
            >
              <option value="">All Lang</option>
              <option value="en">EN</option>
              <option value="hi">HI</option>
              <option value="bilingual_en_hi">EN+HI</option>
            </select>
            <button
              type="submit"
              className="shrink-0 rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Filter
            </button>
          </div>
        </form>

        {errorMessage || !initialPapers ? (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"
          >
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div>
              <div className="font-semibold">Historical paper catalogue unavailable</div>
              <p className="mt-1">{errorMessage ?? 'Unable to load historical papers.'}</p>
            </div>
          </div>
        ) : initialPapers.items.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
            <ScrollText className="mx-auto h-8 w-8 text-slate-400" />
            <h2 className="mt-3 text-base font-semibold text-slate-900">
              No historical papers match your filters
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Register a historical exam paper record or clear active filters.
            </p>
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Paper Title</th>
                    <th className="px-4 py-3">Exam &amp; Class</th>
                    <th className="px-4 py-3">Year / Set</th>
                    <th className="px-4 py-3">Language</th>
                    <th className="px-4 py-3">Official Source</th>
                    <th className="px-4 py-3">Questions</th>
                    <th className="px-4 py-3">Lifecycle</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {initialPapers.items.map((paper) => (
                    <tr key={paper.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <Link
                          href={`/admin/papers/${paper.id}`}
                          className="font-medium text-slate-900 hover:text-blue-700 hover:underline"
                        >
                          {paper.title}
                        </Link>
                        <div className="mt-0.5 text-xs text-slate-500">
                          {paper.durationMinutes} min · {paper.totalMarks} marks
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {paper.examName ?? 'Exam'} · Class {paper.targetClass}
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        <div>{paper.year}</div>
                        <div className="text-xs text-slate-500">
                          {[paper.sessionLabel, paper.paperSetCode].filter(Boolean).join(' · ') ||
                            'Standard'}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {LANGUAGE_LABELS[paper.languageCode] ?? paper.languageCode}
                      </td>
                      <td className="px-4 py-3 text-slate-600">
                        <div className="flex items-center gap-1.5">
                          <span>{paper.officialSource ?? 'Unverified source'}</span>
                          {paper.officialSourceUrl && (
                            <a
                              href={paper.officialSourceUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="text-slate-400 hover:text-slate-700"
                              aria-label="Open official source link"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">{paper.questionCount}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                            STATUS_STYLES[paper.lifecycleStatus]
                          }`}
                        >
                          {paper.lifecycleStatus}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {initialPapers.pagination.totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-600">
                <span>
                  Page {initialPapers.pagination.page} of {initialPapers.pagination.totalPages} (
                  {initialPapers.pagination.totalItems} papers)
                </span>
                <div className="flex gap-2">
                  {initialPapers.pagination.hasPreviousPage && (
                    <Link
                      href={buildFilterUrl(initialPapers.pagination.page - 1)}
                      className="rounded border border-slate-300 px-2.5 py-1 hover:bg-slate-50"
                    >
                      Previous
                    </Link>
                  )}
                  {initialPapers.pagination.hasNextPage && (
                    <Link
                      href={buildFilterUrl(initialPapers.pagination.page + 1)}
                      className="rounded border border-slate-300 px-2.5 py-1 hover:bg-slate-50"
                    >
                      Next
                    </Link>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </AdminNavShell>
  );
}
