'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileWarning,
  RefreshCw,
  ShieldAlert,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import AdminNavShell from '@/components/admin/AdminNavShell';
import type {
  AdminExtractionDraftQueueDto,
  AdminIngestionBatchDetailDto,
  AdminIngestionOverviewDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';
import type { IngestionBatchStatus, IngestionJobStatus } from '@/src/domain/admin/ingestion';

export interface AdminIngestionClientProps {
  readonly initialOverview: AdminIngestionOverviewDto | null;
  readonly initialDraftQueue: AdminExtractionDraftQueueDto | null;
  readonly taxonomy: AdminTaxonomyOverviewDto | null;
  readonly errorMessage?: string | null;
}

const BATCH_STATUS_BADGE: Record<IngestionBatchStatus, string> = {
  QUEUED: 'bg-slate-100 text-slate-700',
  IN_PROGRESS: 'bg-blue-100 text-blue-800',
  COMPLETED: 'bg-emerald-100 text-emerald-800',
  COMPLETED_WITH_FAILURES: 'bg-amber-100 text-amber-800',
  CANCELLED: 'bg-zinc-200 text-zinc-700',
  FAILED: 'bg-rose-100 text-rose-800',
};

const JOB_STATUS_BADGE: Record<IngestionJobStatus, string> = {
  QUEUED: 'bg-slate-100 text-slate-700',
  PROCESSING: 'bg-blue-100 text-blue-800',
  EXTRACTED: 'bg-emerald-100 text-emerald-800',
  FAILED: 'bg-rose-100 text-rose-800',
  CANCELLED: 'bg-zinc-200 text-zinc-700',
  DEAD_LETTER: 'bg-rose-200 text-rose-900',
};

export default function AdminIngestionClient({
  initialOverview,
  initialDraftQueue,
  taxonomy,
  errorMessage,
}: AdminIngestionClientProps) {
  const router = useRouter();
  const principal = initialOverview?.principal ?? taxonomy?.principal ?? null;
  const roles = principal?.roles ?? [];
  const canManage = roles.includes('admin') || roles.includes('content_manager');
  const canReview = roles.includes('admin') || roles.includes('reviewer');

  const exams = taxonomy?.exams ?? [];
  const subjects = taxonomy?.subjects ?? [];
  const sections = taxonomy?.sections ?? [];

  const [batchName, setBatchName] = useState('');
  const [uploadExamId, setUploadExamId] = useState(exams[0]?.id ?? '');
  const [uploadClass, setUploadClass] = useState<6 | 9>(6);
  const [uploadYear, setUploadYear] = useState('2024');
  const [uploadLanguage, setUploadLanguage] = useState<'en' | 'hi' | 'bilingual_en_hi'>('en');
  const [uploadSource, setUploadSource] = useState('NTA AISSEE Official Archive');
  const [uploadCopyrightVerified, setUploadCopyrightVerified] = useState(false);
  const [uploadDuplicateAction, setUploadDuplicateAction] = useState<
    '' | 'EXPLICIT_REPROCESS' | 'RESOLVE_METADATA_CONFLICT'
  >('');
  const [selectedFiles, setSelectedFiles] = useState<FileList | null>(null);

  const [selectedBatchDetail, setSelectedBatchDetail] =
    useState<AdminIngestionBatchDetailDto | null>(null);
  const [promoteSubjectByDraft, setPromoteSubjectByDraft] = useState<Record<string, string>>({});
  const [promoteSectionByDraft, setPromoteSectionByDraft] = useState<Record<string, string>>({});
  const [reviewNotesByDraft, setReviewNotesByDraft] = useState<Record<string, string>>({});

  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  async function handleBatchUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedFiles || selectedFiles.length === 0) {
      setActionError('Select at least one .pdf file before queueing ingestion.');
      return;
    }
    setActionError(null);
    setActionSuccess(null);
    setBusy(true);

    try {
      const formData = new FormData();
      formData.set('batchName', batchName.trim());
      const manifest = Array.from(selectedFiles).map(() => ({
        examId: uploadExamId,
        targetClass: uploadClass,
        year: Number(uploadYear),
        languageCode: uploadLanguage,
        officialSource: uploadSource.trim(),
        copyrightVerified: uploadCopyrightVerified,
        duplicateAction: uploadDuplicateAction || undefined,
      }));
      formData.set('manifest', JSON.stringify(manifest));
      for (const f of Array.from(selectedFiles)) {
        formData.append('files', f);
      }

      const res = await fetch('/api/admin/ingestion/batches', {
        method: 'POST',
        body: formData,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionError(body?.error ?? 'Failed to upload PDF batch.');
        return;
      }

      setActionSuccess(
        `Queued ${body?.jobs?.length ?? 0} asynchronous extraction job(s) inside batch "${body?.batch?.name ?? batchName}".`
      );
      setBatchName('');
      setSelectedFiles(null);
      router.refresh();
    } catch {
      setActionError('Network error while uploading PDF batch.');
    } finally {
      setBusy(false);
    }
  }

  async function handleInspectBatch(batchId: string) {
    setActionError(null);
    try {
      const res = await fetch(`/api/admin/ingestion/batches/${encodeURIComponent(batchId)}`);
      const body = await res.json().catch(() => null);
      if (!res.ok || !body) {
        setActionError(body?.error ?? 'Unable to load batch details.');
        return;
      }
      setSelectedBatchDetail(body as AdminIngestionBatchDetailDto);
    } catch {
      setActionError('Network error while loading batch detail.');
    }
  }

  async function handleJobControl(jobId: string, action: 'retry' | 'cancel', batchId: string) {
    setActionError(null);
    setActionSuccess(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/ingestion/jobs/${encodeURIComponent(jobId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionError(body?.error ?? `Failed to ${action} job.`);
        return;
      }
      setActionSuccess(`Job ${action} succeeded (${body?.job?.status ?? action}).`);
      await handleInspectBatch(batchId);
      router.refresh();
    } catch {
      setActionError(`Network error while attempting job ${action}.`);
    } finally {
      setBusy(false);
    }
  }

  async function handleDraftReviewAction(
    draftId: string,
    action: 'submit_for_review' | 'approve' | 'reject' | 'promote',
    fallbackSubjectId?: string | null,
    fallbackSectionId?: string | null
  ) {
    setActionError(null);
    setActionSuccess(null);
    setBusy(true);
    try {
      const subjectId = promoteSubjectByDraft[draftId] ?? fallbackSubjectId ?? subjects[0]?.id ?? '';
      const sectionId = promoteSectionByDraft[draftId] ?? fallbackSectionId ?? sections[0]?.id ?? '';
      const reviewNotes = reviewNotesByDraft[draftId] ?? '';

      const res = await fetch(
        `/api/admin/ingestion/drafts/${encodeURIComponent(draftId)}/review`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action,
            reviewNotes: reviewNotes.trim() || null,
            subjectId: action === 'promote' ? subjectId : undefined,
            sectionId: action === 'promote' ? sectionId : undefined,
          }),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionError(body?.error ?? `Failed to run "${action}" on draft.`);
        return;
      }
      setActionSuccess(
        action === 'promote'
          ? 'Approved draft promoted to Question Bank as a non-published draft version.'
          : `Draft updated (${body?.draft?.reviewStatus ?? action}).`
      );
      router.refresh();
    } catch {
      setActionError('Network error while reviewing extracted draft.');
    } finally {
      setBusy(false);
    }
  }

  const quality = initialOverview?.qualitySummary ?? initialDraftQueue?.qualitySummary ?? null;
  const batches = initialOverview?.batches ?? [];
  const draftItems = initialDraftQueue?.items ?? [];

  return (
    <AdminNavShell principal={principal} activeTab="ingestion">
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">PDF Ingestion Pipeline</h1>
            <p className="mt-1 text-sm text-slate-600">
              Private PDF upload with SHA-256 duplicate checks, asynchronous Python/Gemini extraction, and mandatory four-eyes human review before Question Bank promotion.
            </p>
          </div>
          <div className="inline-flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900">
            <ShieldAlert className="h-4 w-4 text-amber-700" />
            <span>Zero Auto-Publication: AI drafts always require 4-eyes approval</span>
          </div>
        </div>

        {(errorMessage || actionError || actionSuccess) && (
          <div className="space-y-2">
            {(errorMessage || actionError) && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{errorMessage ?? actionError}</span>
              </div>
            )}
            {actionSuccess && (
              <div
                role="status"
                className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
              >
                {actionSuccess}
              </div>
            )}
          </div>
        )}

        {quality && (
          <section aria-label="Extraction Quality Metrics" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium uppercase text-slate-500">Extracted Drafts</div>
              <div className="mt-1 text-2xl font-bold text-slate-900">{quality.totalDrafts}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium uppercase text-slate-500">Pending Review</div>
              <div className="mt-1 text-2xl font-bold text-slate-900">{quality.pendingCount}</div>
            </div>
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
              <div className="text-xs font-medium uppercase text-amber-700">Low Confidence (&lt;0.85)</div>
              <div className="mt-1 text-2xl font-bold text-amber-900">{quality.lowConfidenceCount}</div>
            </div>
            <div className="rounded-xl border border-blue-200 bg-blue-50 p-4">
              <div className="text-xs font-medium uppercase text-blue-700">4-Eyes Approved</div>
              <div className="mt-1 text-2xl font-bold text-blue-900">{quality.approvedCount}</div>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
              <div className="text-xs font-medium uppercase text-emerald-700">Promoted (Draft Bank)</div>
              <div className="mt-1 text-2xl font-bold text-emerald-900">{quality.promotedCount}</div>
            </div>
          </section>
        )}

        {canManage && (
          <form
            onSubmit={handleBatchUpload}
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
          >
            <div className="flex items-center gap-2">
              <UploadCloud className="h-5 w-5 text-slate-700" />
              <h2 className="text-base font-semibold text-slate-900">
                Upload PDF Batch (Asynchronous Worker Queue)
              </h2>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700">Batch Name</label>
                <input
                  type="text"
                  value={batchName}
                  onChange={(e) => setBatchName(e.target.value)}
                  placeholder="AISSEE 2022–2023 Class 6 Official PDFs"
                  required
                  minLength={3}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Examination</label>
                <select
                  value={uploadExamId}
                  onChange={(e) => setUploadExamId(e.target.value)}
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
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Class</label>
                  <select
                    value={uploadClass}
                    onChange={(e) => setUploadClass(Number(e.target.value) === 9 ? 9 : 6)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                  >
                    <option value={6}>Class 6</option>
                    <option value={9}>Class 9</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Year</label>
                  <input
                    type="number"
                    min={1990}
                    max={2100}
                    value={uploadYear}
                    onChange={(e) => setUploadYear(e.target.value)}
                    required
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                  />
                </div>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="block text-xs font-medium text-slate-700">Language</label>
                <select
                  value={uploadLanguage}
                  onChange={(e) =>
                    setUploadLanguage(e.target.value as 'en' | 'hi' | 'bilingual_en_hi')
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="en">English (en)</option>
                  <option value="hi">Hindi (hi)</option>
                  <option value="bilingual_en_hi">Bilingual (en+hi)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Official Source</label>
                <input
                  type="text"
                  value={uploadSource}
                  onChange={(e) => setUploadSource(e.target.value)}
                  required
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Duplicate SHA-256 Policy
                </label>
                <select
                  value={uploadDuplicateAction}
                  onChange={(e) =>
                    setUploadDuplicateAction(
                      e.target.value as '' | 'EXPLICIT_REPROCESS' | 'RESOLVE_METADATA_CONFLICT'
                    )
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="">Reject Duplicates (Default)</option>
                  <option value="EXPLICIT_REPROCESS">Explicit Reprocess Revision</option>
                  <option value="RESOLVE_METADATA_CONFLICT">Resolve Metadata Conflict</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">PDF File(s)</label>
                <input
                  type="file"
                  accept=".pdf,application/pdf"
                  multiple
                  onChange={(e) => setSelectedFiles(e.target.files)}
                  className="mt-1 block w-full text-xs text-slate-600"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={uploadCopyrightVerified}
                  onChange={(e) => setUploadCopyrightVerified(e.target.checked)}
                />
                <span>Official archive / usage rights verified (`copyright_verified`)</span>
              </label>

              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {busy ? 'Queueing PDFs...' : 'Validate, Upload & Enqueue'}
              </button>
            </div>
          </form>
        )}

        <section aria-label="Ingestion Batches" className="rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="text-base font-semibold text-slate-900">Ingestion Batches &amp; Worker Jobs</h2>
          </div>

          {batches.length === 0 ? (
            <div className="px-5 py-8 text-center text-sm text-slate-500">
              No PDF ingestion batches registered yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Batch Name</th>
                    <th className="px-4 py-3">Documents</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Updated</th>
                    <th className="px-4 py-3">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {batches.map((b) => (
                    <tr key={b.id}>
                      <td className="px-4 py-3 font-medium text-slate-900">{b.name}</td>
                      <td className="px-4 py-3 text-slate-700">{b.totalDocuments}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                            BATCH_STATUS_BADGE[b.status]
                          }`}
                        >
                          {b.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500">{b.updatedAt}</td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => handleInspectBatch(b.id)}
                          className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          View Jobs
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {selectedBatchDetail && (
            <div className="border-t border-slate-200 bg-slate-50 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  Batch Jobs: {selectedBatchDetail.batch.name}
                </h3>
                <button
                  type="button"
                  onClick={() => setSelectedBatchDetail(null)}
                  className="text-xs text-slate-500 hover:text-slate-700"
                >
                  Close
                </button>
              </div>
              <div className="space-y-2">
                {selectedBatchDetail.jobs.map((job) => {
                  const doc = selectedBatchDetail.documents.find(
                    (d) => d.id === job.sourceDocumentId
                  );
                  return (
                    <div
                      key={job.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-xs"
                    >
                      <div>
                        <div className="font-medium text-slate-900">
                          {doc?.originalFilename ?? job.sourceDocumentId} (rev {doc?.reprocessRevision ?? 1})
                        </div>
                        <div className="text-slate-500">
                          SHA-256: <span className="font-mono">{doc?.sha256Checksum.slice(0, 16) ?? '—'}...</span> ·
                          Attempts: {job.attemptCount}/{job.maxAttempts}
                          {job.errorMessage ? ` · Error: ${job.errorMessage}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 font-semibold ${
                            JOB_STATUS_BADGE[job.status]
                          }`}
                        >
                          {job.status}
                        </span>
                        {canManage &&
                          (job.status === 'FAILED' ||
                            job.status === 'DEAD_LETTER' ||
                            job.status === 'CANCELLED') && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleJobControl(job.id, 'retry', job.batchId)}
                              className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 hover:bg-slate-50"
                            >
                              <RefreshCw className="h-3 w-3" />
                              <span>Retry</span>
                            </button>
                          )}
                        {canManage &&
                          (job.status === 'QUEUED' || job.status === 'PROCESSING') && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleJobControl(job.id, 'cancel', job.batchId)}
                              className="inline-flex items-center gap-1 rounded border border-rose-300 px-2 py-1 text-rose-700 hover:bg-rose-50"
                            >
                              <XCircle className="h-3 w-3" />
                              <span>Cancel</span>
                            </button>
                          )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        <section aria-label="Extracted Question Review Queue" className="space-y-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Prioritized Side-by-Side Review Queue ({draftItems.length})
            </h2>
            <p className="text-xs text-slate-500">
              Flagged and lower-confidence (&lt; 0.85) drafts appear first. Confidence scores are advisory only; independent four-eyes approval and copyright verification are required before promotion.
            </p>
          </div>

          {draftItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center text-sm text-slate-500">
              No extracted drafts are waiting in the review queue.
            </div>
          ) : (
            <div className="space-y-4">
              {draftItems.map(({ draft, lowConfidence, signedPageImageUrl, signedDiagramUrl }) => (
                <div
                  key={draft.id}
                  className="grid gap-5 rounded-xl border border-slate-200 bg-white p-5 lg:grid-cols-2"
                >
                  <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-700">
                        Page {draft.sourcePage} · Q#{draft.questionNumber} ({draft.extractionOrigin})
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 font-semibold ${
                          lowConfidence
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        Advisory Confidence:{' '}
                        {draft.confidenceScore !== null ? draft.confidenceScore.toFixed(2) : 'N/A'}
                      </span>
                    </div>

                    {draft.extractionFlags.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {draft.extractionFlags.map((flag) => (
                          <span
                            key={flag}
                            className="inline-flex items-center gap-1 rounded bg-rose-100 px-2 py-0.5 text-xs font-medium text-rose-800"
                          >
                            <FileWarning className="h-3 w-3" />
                            <span>{flag}</span>
                          </span>
                        ))}
                      </div>
                    )}

                    {signedPageImageUrl ? (
                      <a
                        href={signedPageImageUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="block text-xs font-medium text-blue-700 hover:underline"
                      >
                        Inspect Private Page {draft.sourcePage} PNG (Signed URL)
                      </a>
                    ) : (
                      <div className="text-xs text-slate-500">
                        Page artifact path: {draft.pageImagePath ?? 'Pending worker render'}
                      </div>
                    )}

                    {signedDiagramUrl && (
                      <a
                        href={signedDiagramUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="block text-xs font-medium text-blue-700 hover:underline"
                      >
                        Inspect Cropped Diagram Crop (Signed URL)
                      </a>
                    )}
                  </div>

                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                        {draft.reviewStatus}
                      </span>
                      <span className="text-xs text-slate-500">
                        Suggested Option: {draft.suggestedCorrectOption ?? 'Unverified'}
                      </span>
                    </div>

                    <p className="text-sm font-medium text-slate-900">{draft.questionText}</p>

                    <div className="grid grid-cols-2 gap-2 text-xs text-slate-700">
                      {Object.entries(draft.options).map(([key, val]) => (
                        <div key={key} className="rounded border border-slate-200 px-2.5 py-1.5">
                          <span className="font-semibold">{key}:</span> {val}
                        </div>
                      ))}
                    </div>

                    <div className="grid gap-2 sm:grid-cols-2">
                      <select
                        value={
                          promoteSubjectByDraft[draft.id] ??
                          draft.suggestedSubjectId ??
                          subjects[0]?.id ??
                          ''
                        }
                        onChange={(e) =>
                          setPromoteSubjectByDraft((prev) => ({
                            ...prev,
                            [draft.id]: e.target.value,
                          }))
                        }
                        aria-label="Select Subject"
                        className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                      >
                        {subjects.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} (Class {s.targetClass})
                          </option>
                        ))}
                      </select>
                      <select
                        value={
                          promoteSectionByDraft[draft.id] ??
                          draft.suggestedSectionId ??
                          sections[0]?.id ??
                          ''
                        }
                        onChange={(e) =>
                          setPromoteSectionByDraft((prev) => ({
                            ...prev,
                            [draft.id]: e.target.value,
                          }))
                        }
                        aria-label="Select Section"
                        className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                      >
                        {sections.map((sec) => (
                          <option key={sec.id} value={sec.id}>
                            {sec.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <input
                      type="text"
                      value={reviewNotesByDraft[draft.id] ?? ''}
                      onChange={(e) =>
                        setReviewNotesByDraft((prev) => ({ ...prev, [draft.id]: e.target.value }))
                      }
                      placeholder="Reviewer verification or rejection remarks..."
                      className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                    />

                    <div className="flex flex-wrap gap-2">
                      {canManage &&
                        (draft.reviewStatus === 'PENDING' ||
                          draft.reviewStatus === 'EDITED' ||
                          draft.reviewStatus === 'REJECTED') && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleDraftReviewAction(draft.id, 'submit_for_review')}
                            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            Submit for Review
                          </button>
                        )}

                      {canReview &&
                        (draft.reviewStatus === 'PENDING' ||
                          draft.reviewStatus === 'EDITED' ||
                          draft.reviewStatus === 'IN_REVIEW') && (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleDraftReviewAction(draft.id, 'approve')}
                              className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>Approve (4-Eyes)</span>
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleDraftReviewAction(draft.id, 'reject')}
                              className="rounded-lg border border-rose-300 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50"
                            >
                              Reject
                            </button>
                          </>
                        )}

                      {canReview && draft.reviewStatus === 'APPROVED' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            handleDraftReviewAction(
                              draft.id,
                              'promote',
                              draft.suggestedSubjectId,
                              draft.suggestedSectionId
                            )
                          }
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
                        >
                          Promote Draft to Bank
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </AdminNavShell>
  );
}
