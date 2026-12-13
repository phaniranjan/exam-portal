'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Link2,
  Lock,
  Send,
} from 'lucide-react';
import AdminNavShell from '@/components/admin/AdminNavShell';
import type {
  AdminHistoricalPaperDetailDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';
import type { PaperLifecycleAction, PaperLifecycleStatus } from '@/src/domain/admin';

export interface AdminHistoricalPaperDetailClientProps {
  readonly initialDetail: AdminHistoricalPaperDetailDto | null;
  readonly taxonomy: AdminTaxonomyOverviewDto | null;
  readonly errorMessage?: string | null;
}

const STATUS_BADGE: Record<PaperLifecycleStatus, string> = {
  draft: 'bg-slate-100 text-slate-700',
  in_review: 'bg-amber-100 text-amber-800',
  approved: 'bg-blue-100 text-blue-800',
  published: 'bg-emerald-100 text-emerald-800',
  rejected: 'bg-rose-100 text-rose-800',
  archived: 'bg-zinc-200 text-zinc-800',
};

export default function AdminHistoricalPaperDetailClient({
  initialDetail,
  taxonomy,
  errorMessage,
}: AdminHistoricalPaperDetailClientProps) {
  const router = useRouter();
  const principal = initialDetail?.principal ?? taxonomy?.principal ?? null;
  const paper = initialDetail?.paper ?? null;
  const questions = initialDetail?.questions ?? [];
  const roles = principal?.roles ?? [];

  const isAdmin = roles.includes('admin');
  const isContentManager = roles.includes('content_manager');
  const isReviewer = roles.includes('reviewer');
  const canManage = isAdmin || isContentManager;
  const canReview = isAdmin || isReviewer;

  const isEditable =
    canManage &&
    paper !== null &&
    (paper.lifecycleStatus === 'draft' || paper.lifecycleStatus === 'rejected');

  const [title, setTitle] = useState(paper?.title ?? '');
  const [year, setYear] = useState(paper ? String(paper.year) : '2024');
  const [targetClass, setTargetClass] = useState<6 | 9>(paper?.targetClass ?? 6);
  const [sessionLabel, setSessionLabel] = useState(paper?.sessionLabel ?? '');
  const [paperSetCode, setPaperSetCode] = useState(paper?.paperSetCode ?? '');
  const [languageCode, setLanguageCode] = useState<'en' | 'hi' | 'bilingual_en_hi'>(
    paper?.languageCode ?? 'en'
  );
  const [officialSource, setOfficialSource] = useState(paper?.officialSource ?? '');
  const [officialSourceUrl, setOfficialSourceUrl] = useState(paper?.officialSourceUrl ?? '');
  const [provenanceNotes, setProvenanceNotes] = useState(paper?.provenanceNotes ?? '');
  const [durationMinutes, setDurationMinutes] = useState(
    paper ? String(paper.durationMinutes) : '150'
  );
  const [totalMarks, setTotalMarks] = useState(paper ? String(paper.totalMarks) : '300');
  const [sectionsText, setSectionsText] = useState(paper ? paper.sections.join(', ') : '');

  const [reviewNotes, setReviewNotes] = useState('');
  const [linkQuestionId, setLinkQuestionId] = useState('');
  const [linkQuestionNumber, setLinkQuestionNumber] = useState(
    String((questions[questions.length - 1]?.questionNumber ?? 0) + 1)
  );

  const [busy, setBusy] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [feedbackSuccess, setFeedbackSuccess] = useState<string | null>(null);

  async function handleSaveMetadata(e: React.FormEvent) {
    e.preventDefault();
    if (!paper) return;
    setFeedbackError(null);
    setFeedbackSuccess(null);
    setBusy(true);
    try {
      const sections = sectionsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch(`/api/admin/papers/${paper.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          examId: paper.examId,
          targetClass,
          title,
          year: Number(year),
          sessionLabel: sessionLabel || null,
          paperSetCode: paperSetCode || null,
          languageCode,
          officialSource: officialSource || null,
          officialSourceUrl: officialSourceUrl || null,
          provenanceNotes: provenanceNotes || null,
          sourceChecksumSha256: paper.sourceChecksumSha256,
          durationMinutes: Number(durationMinutes),
          totalMarks: Number(totalMarks),
          sections,
          expectedUpdatedAt: paper.updatedAt,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedbackError(body?.error ?? 'Failed to update historical paper metadata.');
        return;
      }
      setFeedbackSuccess('Historical paper metadata updated.');
      router.refresh();
    } catch {
      setFeedbackError('Network error while saving metadata.');
    } finally {
      setBusy(false);
    }
  }

  async function handleLifecycle(action: PaperLifecycleAction) {
    if (!paper) return;
    setFeedbackError(null);
    setFeedbackSuccess(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/papers/${paper.id}/lifecycle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          expectedStatus: paper.lifecycleStatus,
          reviewNotes: reviewNotes.trim() || null,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedbackError(body?.error ?? `Failed to run "${action}" transition.`);
        return;
      }
      setFeedbackSuccess(`Lifecycle updated to "${body?.paper?.lifecycleStatus ?? action}".`);
      setReviewNotes('');
      router.refresh();
    } catch {
      setFeedbackError('Network error while transitioning lifecycle.');
    } finally {
      setBusy(false);
    }
  }

  async function handleLinkQuestion(e: React.FormEvent) {
    e.preventDefault();
    if (!paper) return;
    setFeedbackError(null);
    setFeedbackSuccess(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/papers/${paper.id}/questions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionId: linkQuestionId.trim(),
          questionNumber: Number(linkQuestionNumber),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedbackError(body?.error ?? 'Failed to link question to historical paper.');
        return;
      }
      setFeedbackSuccess('Question linked with historical paper provenance.');
      setLinkQuestionId('');
      router.refresh();
    } catch {
      setFeedbackError('Network error while linking question.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminNavShell principal={principal} activeTab="papers">
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            href="/admin/papers"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back to Historical Papers</span>
          </Link>
        </div>

        {errorMessage || !paper ? (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"
          >
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div>
              <div className="font-semibold">Unable to display historical paper</div>
              <p className="mt-1">{errorMessage ?? 'Historical paper record not found.'}</p>
            </div>
          </div>
        ) : (
          <>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                        STATUS_BADGE[paper.lifecycleStatus]
                      }`}
                    >
                      {paper.lifecycleStatus}
                    </span>
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                      {paper.paperOrigin}
                    </span>
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                      {paper.originProvenanceType}
                    </span>
                  </div>
                  <h1 className="mt-2 text-2xl font-bold text-slate-900">{paper.title}</h1>
                  <p className="mt-1 text-sm text-slate-600">
                    {paper.examName ?? 'Exam'} · Class {paper.targetClass} · Year {paper.year} ·{' '}
                    {paper.durationMinutes} mins · {paper.totalMarks} marks
                  </p>
                </div>

                {paper.officialSourceUrl && (
                  <a
                    href={paper.officialSourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <span>Official Source</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>

              {(feedbackError || feedbackSuccess) && (
                <div className="mt-4">
                  {feedbackError && (
                    <div
                      role="alert"
                      className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
                    >
                      {feedbackError}
                    </div>
                  )}
                  {feedbackSuccess && (
                    <div
                      role="status"
                      className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800"
                    >
                      {feedbackSuccess}
                    </div>
                  )}
                </div>
              )}
            </div>

            <section
              aria-label="Provenance and Lifecycle"
              className="grid gap-6 lg:grid-cols-2"
            >
              <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
                <h2 className="text-base font-semibold text-slate-900">
                  Provenance & Lifecycle
                </h2>
                <dl className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <dt className="text-slate-500">Official Source</dt>
                    <dd className="mt-0.5 font-medium text-slate-900">
                      {paper.officialSource ?? 'Not set'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Language Mode</dt>
                    <dd className="mt-0.5 font-medium text-slate-900">{paper.languageCode}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Session / Set</dt>
                    <dd className="mt-0.5 font-medium text-slate-900">
                      {[paper.sessionLabel, paper.paperSetCode].filter(Boolean).join(' · ') || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Checksum (SHA-256)</dt>
                    <dd className="mt-0.5 truncate font-mono text-slate-700">
                      {paper.sourceChecksumSha256 ?? 'Pending Phase 3.0 PDF'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Prepared By</dt>
                    <dd className="mt-0.5 font-mono text-slate-700">
                      {paper.preparedBy ?? 'System'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Approved By</dt>
                    <dd className="mt-0.5 font-mono text-slate-700">
                      {paper.approvedBy ?? 'Pending'}
                    </dd>
                  </div>
                </dl>

                {paper.reviewNotes && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                    <span className="font-semibold">Review Notes: </span>
                    {paper.reviewNotes}
                  </div>
                )}

                <div className="space-y-3 border-t border-slate-100 pt-3">
                  <label className="block text-xs font-medium text-slate-700">
                    Transition Review Notes
                  </label>
                  <input
                    type="text"
                    value={reviewNotes}
                    onChange={(e) => setReviewNotes(e.target.value)}
                    placeholder="Verification remarks or rejection reason..."
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                  />

                  <div className="flex flex-wrap gap-2">
                    {paper.lifecycleStatus === 'draft' && canManage && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleLifecycle('submit_for_review')}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        <Send className="h-3.5 w-3.5" />
                        <span>Submit for Review</span>
                      </button>
                    )}

                    {paper.lifecycleStatus === 'in_review' && canReview && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleLifecycle('approve')}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>Approve</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleLifecycle('reject')}
                          className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                        >
                          Reject
                        </button>
                      </>
                    )}

                    {paper.lifecycleStatus === 'rejected' && canManage && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleLifecycle('return_to_draft')}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        Return to Draft
                      </button>
                    )}

                    {paper.lifecycleStatus === 'approved' && canReview && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleLifecycle('publish')}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Publish Paper</span>
                      </button>
                    )}

                    {paper.lifecycleStatus === 'published' && isAdmin && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleLifecycle('archive')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 disabled:opacity-50"
                      >
                        <Archive className="h-3.5 w-3.5" />
                        <span>Archive</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <form
                onSubmit={handleSaveMetadata}
                className="space-y-3 rounded-xl border border-slate-200 bg-white p-5"
              >
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-semibold text-slate-900">Paper Metadata</h2>
                  {!isEditable && (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500">
                      <Lock className="h-3.5 w-3.5" />
                      <span>Locked in {paper.lifecycleStatus}</span>
                    </span>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">Title</label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    disabled={!isEditable || busy}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm disabled:bg-slate-50"
                  />
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Class</label>
                    <select
                      value={targetClass}
                      onChange={(e) => setTargetClass(Number(e.target.value) === 9 ? 9 : 6)}
                      disabled={!isEditable || busy}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm disabled:bg-slate-50"
                    >
                      <option value={6}>Class 6</option>
                      <option value={9}>Class 9</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Year</label>
                    <input
                      type="number"
                      value={year}
                      onChange={(e) => setYear(e.target.value)}
                      disabled={!isEditable || busy}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm disabled:bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Language</label>
                    <select
                      value={languageCode}
                      onChange={(e) =>
                        setLanguageCode(e.target.value as 'en' | 'hi' | 'bilingual_en_hi')
                      }
                      disabled={!isEditable || busy}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm disabled:bg-slate-50"
                    >
                      <option value="en">en</option>
                      <option value="hi">hi</option>
                      <option value="bilingual_en_hi">bilingual_en_hi</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Session</label>
                    <input
                      type="text"
                      value={sessionLabel}
                      onChange={(e) => setSessionLabel(e.target.value)}
                      disabled={!isEditable || busy}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm disabled:bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Set Code</label>
                    <input
                      type="text"
                      value={paperSetCode}
                      onChange={(e) => setPaperSetCode(e.target.value)}
                      disabled={!isEditable || busy}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm disabled:bg-slate-50"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Duration (mins)
                    </label>
                    <input
                      type="number"
                      value={durationMinutes}
                      onChange={(e) => setDurationMinutes(e.target.value)}
                      disabled={!isEditable || busy}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm disabled:bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Total Marks</label>
                    <input
                      type="number"
                      step="0.5"
                      value={totalMarks}
                      onChange={(e) => setTotalMarks(e.target.value)}
                      disabled={!isEditable || busy}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm disabled:bg-slate-50"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">Official Source</label>
                  <input
                    type="text"
                    value={officialSource}
                    onChange={(e) => setOfficialSource(e.target.value)}
                    disabled={!isEditable || busy}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Official Source URL
                  </label>
                  <input
                    type="url"
                    value={officialSourceUrl}
                    onChange={(e) => setOfficialSourceUrl(e.target.value)}
                    disabled={!isEditable || busy}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">Sections</label>
                  <input
                    type="text"
                    value={sectionsText}
                    onChange={(e) => setSectionsText(e.target.value)}
                    disabled={!isEditable || busy}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">Provenance Notes</label>
                  <textarea
                    rows={2}
                    value={provenanceNotes}
                    onChange={(e) => setProvenanceNotes(e.target.value)}
                    disabled={!isEditable || busy}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm disabled:bg-slate-50"
                  />
                </div>

                {isEditable && (
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      Save Metadata Changes
                    </button>
                  </div>
                )}
              </form>
            </section>

            <section
              aria-label="Linked Historical Questions"
              className="rounded-xl border border-slate-200 bg-white p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Linked Historical Questions ({questions.length})
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Provenance-ordered question references linked to this historical paper. Answer keys stay isolated from this view.
                  </p>
                </div>
              </div>

              {isEditable && (
                <form
                  onSubmit={handleLinkQuestion}
                  className="mt-4 flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3"
                >
                  <div className="min-w-[240px] flex-1">
                    <label className="block text-xs font-medium text-slate-700">
                      Unattached Question UUID
                    </label>
                    <input
                      type="text"
                      value={linkQuestionId}
                      onChange={(e) => setLinkQuestionId(e.target.value)}
                      placeholder="Logical question UUID"
                      required
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                    />
                  </div>
                  <div className="w-28">
                    <label className="block text-xs font-medium text-slate-700">Q. Number</label>
                    <input
                      type="number"
                      min={1}
                      max={300}
                      value={linkQuestionNumber}
                      onChange={(e) => setLinkQuestionNumber(e.target.value)}
                      required
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    <span>Link Question</span>
                  </button>
                </form>
              )}

              {questions.length === 0 ? (
                <div className="py-8 text-center text-sm text-slate-500">
                  No questions are linked to this historical paper yet.
                </div>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="min-w-full divide-y divide-slate-200 text-sm">
                    <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                      <tr>
                        <th className="px-4 py-2.5">Q#</th>
                        <th className="px-4 py-2.5">Section</th>
                        <th className="px-4 py-2.5">Question Stem</th>
                        <th className="px-4 py-2.5">Origin</th>
                        <th className="px-4 py-2.5">Version</th>
                        <th className="px-4 py-2.5">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {questions.map((q) => (
                        <tr key={q.questionId} className="hover:bg-slate-50">
                          <td className="px-4 py-2.5 font-mono text-xs font-semibold text-slate-700">
                            {q.questionNumber}
                          </td>
                          <td className="px-4 py-2.5 text-slate-700">{q.sectionName}</td>
                          <td className="max-w-md truncate px-4 py-2.5 text-slate-900">
                            <Link
                              href={`/admin/questions/${q.questionId}`}
                              className="hover:text-blue-700 hover:underline"
                            >
                              {q.questionText}
                            </Link>
                          </td>
                          <td className="px-4 py-2.5 text-xs text-slate-600">
                            {q.originSource}
                            {q.originYear ? ` (${q.originYear})` : ''}
                          </td>
                          <td className="px-4 py-2.5 text-xs text-slate-600">
                            v{q.versionNumber}
                          </td>
                          <td className="px-4 py-2.5 text-xs font-medium text-slate-700">
                            {q.lifecycleStatus}
                          </td>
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
