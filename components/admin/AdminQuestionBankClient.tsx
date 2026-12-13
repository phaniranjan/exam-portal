'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Filter,
  Plus,
  Search,
  ShieldCheck,
} from 'lucide-react';
import AdminNavShell from '@/components/admin/AdminNavShell';
import MathText from '@/components/exam/MathText';
import type {
  AdminPrincipalDto,
  AdminQuestionBankListDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';
import type {
  QuestionLifecycleAction,
  QuestionLifecycleStatus,
  QuestionOriginSource,
  QuestionVersionRecord,
} from '@/src/domain/admin';

export interface AdminQuestionBankClientProps {
  readonly initialBank: AdminQuestionBankListDto | null;
  readonly taxonomy: AdminTaxonomyOverviewDto | null;
  readonly initialFilters?: {
    readonly searchQuery?: string;
    readonly examId?: string;
    readonly targetClass?: string;
    readonly subjectId?: string;
    readonly sectionId?: string;
    readonly lifecycleStatus?: string;
    readonly originSource?: string;
  };
  readonly errorMessage?: string | null;
}

const STATUS_BADGE: Record<QuestionLifecycleStatus, string> = {
  draft: 'bg-slate-100 text-slate-800 border-slate-300',
  in_review: 'bg-amber-100 text-amber-900 border-amber-300',
  approved: 'bg-sky-100 text-sky-900 border-sky-300',
  published: 'bg-emerald-100 text-emerald-900 border-emerald-300',
  rejected: 'bg-rose-100 text-rose-900 border-rose-300',
  retired: 'bg-zinc-200 text-zinc-700 border-zinc-300',
};

const ORIGIN_BADGE: Record<QuestionOriginSource, string> = {
  AI_EXTRACTED: 'bg-purple-100 text-purple-900',
  MANUAL_AUTHORED: 'bg-indigo-100 text-indigo-900',
  SEED_IMPORT: 'bg-slate-100 text-slate-700',
};

function getAvailableActions(
  item: QuestionVersionRecord,
  principal: AdminPrincipalDto | null
): {
  readonly actions: readonly {
    readonly action: QuestionLifecycleAction;
    readonly label: string;
    readonly variant: 'primary' | 'secondary' | 'danger';
  }[];
  readonly fourEyesLocked: boolean;
} {
  if (!principal) return { actions: [], fourEyesLocked: false };
  const roles = principal.roles;
  const isAdmin = roles.includes('admin');
  const isContentManager = roles.includes('content_manager');
  const isReviewer = roles.includes('reviewer');
  const isPreparer = Boolean(item.preparedBy && item.preparedBy === principal.id);

  switch (item.lifecycleStatus) {
    case 'draft':
      return {
        actions:
          isAdmin || isContentManager
            ? [{ action: 'submit_for_review', label: 'Submit for Review', variant: 'primary' }]
            : [],
        fourEyesLocked: false,
      };
    case 'in_review':
      if (!isAdmin && !isReviewer) {
        return { actions: [], fourEyesLocked: false };
      }
      if (isPreparer) {
        return { actions: [], fourEyesLocked: true };
      }
      return {
        actions: [
          { action: 'approve', label: 'Approve', variant: 'primary' },
          { action: 'reject', label: 'Reject', variant: 'danger' },
        ],
        fourEyesLocked: false,
      };
    case 'rejected':
      return {
        actions:
          isAdmin || isContentManager
            ? [{ action: 'return_to_draft', label: 'Return to Draft', variant: 'secondary' }]
            : [],
        fourEyesLocked: false,
      };
    case 'approved': {
      if (!isAdmin && !isReviewer) {
        return { actions: [], fourEyesLocked: false };
      }
      if (item.originSource !== 'SEED_IMPORT' && isPreparer) {
        return { actions: [], fourEyesLocked: true };
      }
      return {
        actions: [{ action: 'publish', label: 'Publish', variant: 'primary' }],
        fourEyesLocked: false,
      };
    }
    case 'published':
      return {
        actions: isAdmin ? [{ action: 'retire', label: 'Retire', variant: 'danger' }] : [],
        fourEyesLocked: false,
      };
    case 'retired':
      return { actions: [], fourEyesLocked: false };
  }
}

export default function AdminQuestionBankClient({
  initialBank,
  taxonomy,
  initialFilters,
  errorMessage,
}: AdminQuestionBankClientProps) {
  const [bank, setBank] = useState<AdminQuestionBankListDto | null>(initialBank);
  const [loading, setLoading] = useState(false);
  const [busyVersionId, setBusyVersionId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(
    null
  );
  const [notesByVersion, setNotesByVersion] = useState<Record<string, string>>({});

  const [searchQuery, setSearchQuery] = useState(initialFilters?.searchQuery ?? '');
  const [examId, setExamId] = useState(initialFilters?.examId ?? '');
  const [targetClass, setTargetClass] = useState(initialFilters?.targetClass ?? '');
  const [subjectId, setSubjectId] = useState(initialFilters?.subjectId ?? '');
  const [sectionId, setSectionId] = useState(initialFilters?.sectionId ?? '');
  const [lifecycleStatus, setLifecycleStatus] = useState(initialFilters?.lifecycleStatus ?? '');
  const [originSource, setOriginSource] = useState(initialFilters?.originSource ?? '');

  const principal = bank?.principal ?? taxonomy?.principal ?? null;

  async function fetchQuestionBank(page = 1, overrides?: Partial<{
    searchQuery: string;
    examId: string;
    targetClass: string;
    subjectId: string;
    sectionId: string;
    lifecycleStatus: string;
    originSource: string;
  }>) {
    setLoading(true);
    setFeedback(null);

    const q = overrides?.searchQuery ?? searchQuery;
    const ex = overrides?.examId ?? examId;
    const tc = overrides?.targetClass ?? targetClass;
    const sub = overrides?.subjectId ?? subjectId;
    const sec = overrides?.sectionId ?? sectionId;
    const st = overrides?.lifecycleStatus ?? lifecycleStatus;
    const orig = overrides?.originSource ?? originSource;

    const params = new URLSearchParams();
    params.set('page', String(page));
    if (q.trim()) params.set('q', q.trim());
    if (ex) params.set('examId', ex);
    if (tc) params.set('targetClass', tc);
    if (sub) params.set('subjectId', sub);
    if (sec) params.set('sectionId', sec);
    if (st) params.set('status', st);
    if (orig) params.set('originSource', orig);

    try {
      const res = await fetch(`/api/admin/question-bank?${params.toString()}`, {
        cache: 'no-store',
      });
      const payload = (await res.json().catch(() => ({}))) as
        | AdminQuestionBankListDto
        | { error?: string };
      if (!res.ok) {
        setFeedback({
          kind: 'error',
          message: ('error' in payload && payload.error) || 'Failed to load question bank.',
        });
        return;
      }
      setBank(payload as AdminQuestionBankListDto);
    } catch {
      setFeedback({ kind: 'error', message: 'Network error loading question bank.' });
    } finally {
      setLoading(false);
    }
  }

  function handleResetFilters() {
    setSearchQuery('');
    setExamId('');
    setTargetClass('');
    setSubjectId('');
    setSectionId('');
    setLifecycleStatus('');
    setOriginSource('');
    void fetchQuestionBank(1, {
      searchQuery: '',
      examId: '',
      targetClass: '',
      subjectId: '',
      sectionId: '',
      lifecycleStatus: '',
      originSource: '',
    });
  }

  async function handleLifecycleAction(
    versionId: string,
    action: QuestionLifecycleAction
  ) {
    setFeedback(null);
    setBusyVersionId(versionId);
    const reviewNotes = notesByVersion[versionId]?.trim() || undefined;

    try {
      const res = await fetch(
        `/api/admin/question-bank/${encodeURIComponent(versionId)}/lifecycle`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, reviewNotes }),
        }
      );
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setFeedback({
          kind: 'error',
          message: payload.error ?? 'Lifecycle transition failed.',
        });
        return;
      }

      await fetchQuestionBank(bank?.pagination.page ?? 1);
      setFeedback({
        kind: 'success',
        message: `Question version updated (${action.replaceAll('_', ' ')}).`,
      });
    } catch {
      setFeedback({ kind: 'error', message: 'Network error applying lifecycle action.' });
    } finally {
      setBusyVersionId(null);
    }
  }

  return (
    <AdminNavShell principal={principal} activeTab="question-bank">
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Question Bank</h1>
            <p className="mt-1 text-sm text-slate-600">
              Search versioned questions, inspect provenance, and manage draft → review → approved →
              published transitions.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {principal &&
            (principal.roles.includes('admin') ||
              principal.roles.includes('content_manager')) ? (
              <Link
                href="/admin/questions/new"
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-slate-800"
              >
                <Plus className="h-4 w-4" />
                <span>New Question</span>
              </Link>
            ) : null}
            <div className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600">
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              <span>Answer keys and explanations remain hidden in Question Bank listings</span>
            </div>
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void fetchQuestionBank(1);
          }}
          className="rounded-xl border border-slate-200 bg-white p-4"
        >
          <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
            <Filter className="h-3.5 w-3.5" />
            <span>Search &amp; Filters</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="relative sm:col-span-2">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search question text, topic, or section..."
                className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm"
              />
            </div>

            <select
              aria-label="Filter by Exam"
              value={examId}
              onChange={(e) => setExamId(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">All Exams</option>
              {(taxonomy?.exams ?? []).map((exam) => (
                <option key={exam.id} value={exam.id}>
                  {exam.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by Class"
              value={targetClass}
              onChange={(e) => setTargetClass(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">All Classes</option>
              <option value="6">Class 6</option>
              <option value="9">Class 9</option>
            </select>

            <select
              aria-label="Filter by Subject"
              value={subjectId}
              onChange={(e) => setSubjectId(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">All Subjects</option>
              {(taxonomy?.subjects ?? []).map((subj) => (
                <option key={subj.id} value={subj.id}>
                  {subj.name} (Class {subj.targetClass})
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by Section"
              value={sectionId}
              onChange={(e) => setSectionId(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">All Sections</option>
              {(taxonomy?.sections ?? []).map((sec) => (
                <option key={sec.id} value={sec.id}>
                  {sec.name} (Class {sec.targetClass})
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by Lifecycle Status"
              value={lifecycleStatus}
              onChange={(e) => setLifecycleStatus(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">All Statuses</option>
              <option value="draft">draft</option>
              <option value="in_review">in_review</option>
              <option value="approved">approved</option>
              <option value="published">published</option>
              <option value="rejected">rejected</option>
              <option value="retired">retired</option>
            </select>

            <select
              aria-label="Filter by Origin Source"
              value={originSource}
              onChange={(e) => setOriginSource(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">All Origins</option>
              <option value="MANUAL_AUTHORED">MANUAL_AUTHORED</option>
              <option value="AI_EXTRACTED">AI_EXTRACTED</option>
              <option value="SEED_IMPORT">SEED_IMPORT</option>
            </select>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={handleResetFilters}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Reset
            </button>
            <button
              type="submit"
              disabled={loading}
              className="rounded-lg bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {loading ? 'Filtering...' : 'Apply Filters'}
            </button>
          </div>
        </form>

        {feedback ? (
          <div
            role="status"
            className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-sm ${
              feedback.kind === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-900'
            }`}
          >
            {feedback.kind === 'success' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-rose-600" />
            )}
            <span>{feedback.message}</span>
          </div>
        ) : null}

        {errorMessage || !bank ? (
          <div
            role="alert"
            className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"
          >
            {errorMessage ?? 'Question Bank is temporarily unavailable.'}
          </div>
        ) : bank.items.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            No question versions match the selected filters.
          </div>
        ) : (
          <div className="space-y-4">
            {bank.items.map((item) => {
              const { actions, fourEyesLocked } = getAvailableActions(item, principal);
              const isBusy = busyVersionId === item.id;

              return (
                <article
                  key={item.id}
                  className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${STATUS_BADGE[item.lifecycleStatus]}`}
                      >
                        {item.lifecycleStatus}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${ORIGIN_BADGE[item.originSource]}`}
                      >
                        {item.originSource}
                      </span>
                      {item.aiConfidenceScore !== null ? (
                        <span className="rounded bg-purple-50 px-2 py-0.5 text-xs text-purple-800">
                          AI confidence: {(item.aiConfidenceScore * 100).toFixed(0)}% (advisory)
                        </span>
                      ) : null}
                      <span className="text-xs font-medium text-slate-600">
                        {item.examName ?? 'Exam'} • Class {item.targetClass} •{' '}
                        {item.subjectName ?? item.sectionName} • {item.sectionName}
                      </span>
                    </div>

                    <div className="text-xs text-slate-500">
                      v{item.versionNumber} • {item.difficulty}
                      {item.originYear ? ` • ${item.originYear}` : ''}
                    </div>
                  </div>

                  <div className="mt-4 space-y-3">
                    <div className="text-sm leading-relaxed text-slate-900">
                      <MathText text={item.questionText} />
                    </div>

                    <div className="grid gap-2 sm:grid-cols-2">
                      {Object.entries(item.options).map(([optKey, optText]) => (
                        <div
                          key={optKey}
                          className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800"
                        >
                          <span className="mr-2 font-bold text-slate-900">{optKey}.</span>
                          <MathText text={optText} />
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
                    <div className="text-xs text-slate-500">
                      {item.topicLabel ? <span>Topic: {item.topicLabel} • </span> : null}
                      <span>
                        ID: <span className="font-mono">{item.id}</span>
                      </span>
                      {item.reviewNotes ? (
                        <span className="ml-2 text-slate-700">• Note: {item.reviewNotes}</span>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/admin/questions/${encodeURIComponent(item.questionId)}`}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Version History / Key
                      </Link>
                      {fourEyesLocked ? (
                        <span className="rounded bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800">
                          Four-eyes lock: preparer cannot self-approve or self-publish
                        </span>
                      ) : null}

                      {actions.some((a) => a.action === 'reject') ? (
                        <input
                          type="text"
                          value={notesByVersion[item.id] ?? ''}
                          onChange={(e) =>
                            setNotesByVersion((prev) => ({ ...prev, [item.id]: e.target.value }))
                          }
                          placeholder="Review / rejection notes"
                          className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs"
                        />
                      ) : null}

                      {actions.map((act) => (
                        <button
                          key={act.action}
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleLifecycleAction(item.id, act.action)}
                          className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                            act.variant === 'primary'
                              ? 'bg-slate-900 text-white hover:bg-slate-800'
                              : act.variant === 'danger'
                                ? 'border border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100'
                                : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {act.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </article>
              );
            })}

            <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
              <span className="text-slate-600">
                Page {bank.pagination.page} of {bank.pagination.totalPages} (
                {bank.pagination.totalItems} versions)
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={!bank.pagination.hasPreviousPage || loading}
                  onClick={() => fetchQuestionBank(bank.pagination.page - 1)}
                  className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!bank.pagination.hasNextPage || loading}
                  onClick={() => fetchQuestionBank(bank.pagination.page + 1)}
                  className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AdminNavShell>
  );
}
