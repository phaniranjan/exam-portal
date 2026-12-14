'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Download,
  FileWarning,
  History,
  Pencil,
  RefreshCw,
  ShieldAlert,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import AdminNavShell from '@/components/admin/AdminNavShell';
import type {
  AdminExtractionDraftQueueDto,
  AdminIngestionAuditHistoryDto,
  AdminIngestionBatchDetailDto,
  AdminIngestionOverviewDto,
  AdminIngestionQualityReportDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';
import type {
  ExtractedQuestionDraftRecord,
  IngestionBatchStatus,
  IngestionJobStatus,
  IngestionQualityReportScope,
} from '@/src/domain/admin/ingestion';

export interface AdminIngestionClientProps {
  readonly initialOverview: AdminIngestionOverviewDto | null;
  readonly initialDraftQueue: AdminExtractionDraftQueueDto | null;
  readonly initialQualityReport?: AdminIngestionQualityReportDto | null;
  readonly initialAuditHistory?: AdminIngestionAuditHistoryDto | null;
  readonly taxonomy: AdminTaxonomyOverviewDto | null;
  readonly errorMessage?: string | null;
}

interface DraftEditFormState {
  readonly questionText: string;
  readonly optionA: string;
  readonly optionB: string;
  readonly optionC: string;
  readonly optionD: string;
  readonly suggestedCorrectOption: string;
  readonly suggestedTopicLabel: string;
  readonly reviewNotes: string;
}

const BATCH_STATUS_BADGE: Record<IngestionBatchStatus, string> = {
  QUEUED: 'bg-slate-100 text-slate-800',
  IN_PROGRESS: 'bg-blue-100 text-blue-900',
  COMPLETED: 'bg-emerald-100 text-emerald-900',
  COMPLETED_WITH_FAILURES: 'bg-amber-100 text-amber-900',
  CANCELLED: 'bg-zinc-200 text-zinc-800',
  FAILED: 'bg-rose-100 text-rose-900',
};

const JOB_STATUS_BADGE: Record<IngestionJobStatus, string> = {
  QUEUED: 'bg-slate-100 text-slate-800',
  PROCESSING: 'bg-blue-100 text-blue-900',
  EXTRACTED: 'bg-emerald-100 text-emerald-900',
  FAILED: 'bg-rose-100 text-rose-900',
  CANCELLED: 'bg-zinc-200 text-zinc-800',
  DEAD_LETTER: 'bg-rose-200 text-rose-950',
};

function getDraftValidationParts(draft: ExtractedQuestionDraftRecord) {
  const blocking: Array<{ code: string; message: string }> = [];
  const warnings: Array<{ code: string; message: string }> = [];
  for (const raw of draft.validationErrors) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as { code?: unknown; severity?: unknown; message?: unknown };
    const entry = {
      code: typeof item.code === 'string' && item.code ? item.code : 'VALIDATION_ISSUE',
      message:
        typeof item.message === 'string' && item.message.trim()
          ? item.message.trim()
          : 'Requires reviewer inspection.',
    };
    if (item.severity === 'error') {
      blocking.push(entry);
    } else {
      warnings.push(entry);
    }
  }
  return { blocking, warnings };
}

function formatDurationSeconds(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return 'N/A';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${(seconds / 60).toFixed(1)}m`;
  return `${(seconds / 3600).toFixed(1)}h`;
}

export default function AdminIngestionClient({
  initialOverview,
  initialDraftQueue,
  initialQualityReport = null,
  initialAuditHistory = null,
  taxonomy: initialTaxonomy,
  errorMessage = null,
}: AdminIngestionClientProps) {
  const router = useRouter();

  const [overview, setOverview] = useState<AdminIngestionOverviewDto | null>(initialOverview);
  const [draftQueue, setDraftQueue] = useState<AdminExtractionDraftQueueDto | null>(
    initialDraftQueue
  );
  const [qualityReport, setQualityReport] = useState<AdminIngestionQualityReportDto | null>(
    initialQualityReport
  );
  const [auditHistory, setAuditHistory] = useState<AdminIngestionAuditHistoryDto | null>(
    initialAuditHistory
  );
  const [taxonomy, setTaxonomy] = useState<AdminTaxonomyOverviewDto | null>(initialTaxonomy);
  const [loadError, setLoadError] = useState<string | null>(errorMessage);

  const principal =
    overview?.principal ?? draftQueue?.principal ?? qualityReport?.principal ?? taxonomy?.principal ?? null;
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

  // Quality report & audit filter states
  const [reportScope, setReportScope] = useState<IngestionQualityReportScope>(
    initialQualityReport?.scope ?? 'batch'
  );
  const [filterBatchId, setFilterBatchId] = useState('');
  const [filterExamId, setFilterExamId] = useState('');
  const [filterTargetClass, setFilterTargetClass] = useState<'' | '6' | '9'>('');
  const [auditActionFilter, setAuditActionFilter] = useState('');
  const [queueStatusFilter, setQueueStatusFilter] = useState('');
  const [queueBlockingOnly, setQueueBlockingOnly] = useState(false);

  const [selectedBatchDetail, setSelectedBatchDetail] =
    useState<AdminIngestionBatchDetailDto | null>(null);
  const [promoteSubjectByDraft, setPromoteSubjectByDraft] = useState<Record<string, string>>({});
  const [promoteSectionByDraft, setPromoteSectionByDraft] = useState<Record<string, string>>({});
  const [reviewNotesByDraft, setReviewNotesByDraft] = useState<Record<string, string>>({});
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [editFormsByDraft, setEditFormsByDraft] = useState<Record<string, DraftEditFormState>>({});

  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const buildReportQueryString = useCallback(
    (overrides?: { readonly scope?: IngestionQualityReportScope }) => {
      const sp = new URLSearchParams();
      sp.set('scope', overrides?.scope ?? reportScope);
      if (filterBatchId) sp.set('batchId', filterBatchId);
      if (filterExamId) sp.set('examId', filterExamId);
      if (filterTargetClass) sp.set('targetClass', filterTargetClass);
      return sp.toString();
    },
    [filterBatchId, filterExamId, filterTargetClass, reportScope]
  );

  const fetchQualityAndAudit = useCallback(
    async (opts?: {
      readonly scope?: IngestionQualityReportScope;
      readonly auditAction?: string;
      readonly statusFilter?: string;
      readonly blockingOnly?: boolean;
    }) => {
      const reportQuery = buildReportQueryString({ scope: opts?.scope });
      const auditSp = new URLSearchParams();
      auditSp.set('limit', '25');
      if (filterBatchId) auditSp.set('batchId', filterBatchId);
      if (filterExamId) auditSp.set('examId', filterExamId);
      if (filterTargetClass) auditSp.set('targetClass', filterTargetClass);
      const effAuditAction = opts?.auditAction ?? auditActionFilter;
      if (effAuditAction) auditSp.set('action', effAuditAction);

      const draftsSp = new URLSearchParams();
      draftsSp.set('limit', '100');
      if (filterBatchId) draftsSp.set('batchId', filterBatchId);
      if (filterExamId) draftsSp.set('examId', filterExamId);
      if (filterTargetClass) draftsSp.set('targetClass', filterTargetClass);
      const effStatus = opts?.statusFilter ?? queueStatusFilter;
      if (effStatus) draftsSp.set('reviewStatus', effStatus);
      const effBlocking = opts?.blockingOnly ?? queueBlockingOnly;
      if (effBlocking) draftsSp.set('hasBlockingErrors', 'true');

      const [reportRes, auditRes, queueRes] = await Promise.all([
        fetch(`/api/admin/ingestion/quality-report?${reportQuery}`, { cache: 'no-store' }),
        fetch(`/api/admin/ingestion/audit-history?${auditSp.toString()}`, { cache: 'no-store' }),
        fetch(`/api/admin/ingestion/drafts?${draftsSp.toString()}`, { cache: 'no-store' }),
      ]);

      if (reportRes.ok) {
        const body = (await reportRes.json()) as AdminIngestionQualityReportDto;
        setQualityReport(body);
      }
      if (auditRes.ok) {
        const body = (await auditRes.json()) as AdminIngestionAuditHistoryDto;
        setAuditHistory(body);
      }
      if (queueRes.ok) {
        const body = (await queueRes.json()) as AdminExtractionDraftQueueDto;
        setDraftQueue(body);
      }
    },
    [
      auditActionFilter,
      buildReportQueryString,
      filterBatchId,
      filterExamId,
      filterTargetClass,
      queueBlockingOnly,
      queueStatusFilter,
    ]
  );

  // Supports client-side hydration cleanly when rendered in browser E2E or partial SSR environments
  useEffect(() => {
    if (initialOverview) return;
    let cancelled = false;

    async function hydrateClientState() {
      try {
        const [taxRes, batchesRes, draftsRes, reportRes, auditRes] = await Promise.all([
          fetch('/api/admin/taxonomy', { cache: 'no-store' }),
          fetch('/api/admin/ingestion/batches', { cache: 'no-store' }),
          fetch('/api/admin/ingestion/drafts?limit=100', { cache: 'no-store' }),
          fetch('/api/admin/ingestion/quality-report?scope=batch', { cache: 'no-store' }),
          fetch('/api/admin/ingestion/audit-history?limit=25', { cache: 'no-store' }),
        ]);

        if (cancelled) return;
        if (!batchesRes.ok || !draftsRes.ok) return;

        const [batchesBody, draftsBody] = await Promise.all([
          batchesRes.json(),
          draftsRes.json(),
        ]);
        const taxBody = taxRes.ok ? await taxRes.json() : null;
        const reportBody = reportRes.ok ? await reportRes.json() : null;
        const auditBody = auditRes.ok ? await auditRes.json() : null;

        if (cancelled) return;
        setOverview(batchesBody as AdminIngestionOverviewDto);
        setDraftQueue(draftsBody as AdminExtractionDraftQueueDto);
        if (taxBody) setTaxonomy(taxBody as AdminTaxonomyOverviewDto);
        if (reportBody) setQualityReport(reportBody as AdminIngestionQualityReportDto);
        if (auditBody) setAuditHistory(auditBody as AdminIngestionAuditHistoryDto);
        setLoadError(null);
      } catch {
        // Preserve SSR message when backend APIs are intentionally unavailable
      }
    }

    void hydrateClientState();
    return () => {
      cancelled = true;
    };
  }, [initialOverview]);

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
        examId: uploadExamId || exams[0]?.id || '',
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
      await fetchQualityAndAudit();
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
      const res = await fetch(`/api/admin/ingestion/batches/${encodeURIComponent(batchId)}`, {
        cache: 'no-store',
      });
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
      await fetchQualityAndAudit();
      router.refresh();
    } catch {
      setActionError(`Network error while attempting job ${action}.`);
    } finally {
      setBusy(false);
    }
  }

  function startEditingDraft(draft: ExtractedQuestionDraftRecord) {
    setActionError(null);
    setActionSuccess(null);
    setEditFormsByDraft((prev) => ({
      ...prev,
      [draft.id]: {
        questionText: draft.questionText,
        optionA: draft.options.A ?? '',
        optionB: draft.options.B ?? '',
        optionC: draft.options.C ?? '',
        optionD: draft.options.D ?? '',
        suggestedCorrectOption: draft.suggestedCorrectOption ?? '',
        suggestedTopicLabel: draft.suggestedTopicLabel ?? '',
        reviewNotes: reviewNotesByDraft[draft.id] ?? '',
      },
    }));
    setEditingDraftId(draft.id);
  }

  async function handleSaveDraftEdit(draft: ExtractedQuestionDraftRecord) {
    const form = editFormsByDraft[draft.id];
    if (!form) return;
    setActionError(null);
    setActionSuccess(null);
    setBusy(true);

    try {
      const res = await fetch(`/api/admin/ingestion/drafts/${encodeURIComponent(draft.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedUpdatedAt: draft.updatedAt,
          questionText: form.questionText,
          options: {
            A: form.optionA,
            B: form.optionB,
            C: form.optionC,
            D: form.optionD,
          },
          suggestedCorrectOption: form.suggestedCorrectOption || null,
          suggestedTopicLabel: form.suggestedTopicLabel.trim() || null,
          reviewNotes: form.reviewNotes.trim() || null,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionError(body?.error ?? 'Failed to save draft edits.');
        return;
      }

      setEditingDraftId(null);
      setActionSuccess(
        `Saved edits on Q#${draft.questionNumber}; server validation state reconciled.`
      );
      await fetchQualityAndAudit();
      router.refresh();
    } catch {
      setActionError('Network error while saving draft edits.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDraftReviewAction(
    draft: ExtractedQuestionDraftRecord,
    action: 'submit_for_review' | 'approve' | 'reject' | 'promote'
  ) {
    setActionError(null);
    setActionSuccess(null);
    setBusy(true);
    try {
      const subjectId = promoteSubjectByDraft[draft.id] ?? draft.suggestedSubjectId ?? subjects[0]?.id ?? '';
      const sectionId = promoteSectionByDraft[draft.id] ?? draft.suggestedSectionId ?? sections[0]?.id ?? '';
      const reviewNotes = reviewNotesByDraft[draft.id] ?? '';

      const res = await fetch(
        `/api/admin/ingestion/drafts/${encodeURIComponent(draft.id)}/review`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action,
            expectedUpdatedAt: action === 'promote' ? undefined : draft.updatedAt,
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
      await fetchQualityAndAudit();
      router.refresh();
    } catch {
      setActionError('Network error while reviewing extracted draft.');
    } finally {
      setBusy(false);
    }
  }

  async function handleLoadMoreAuditEvents() {
    if (!auditHistory?.nextCursor) return;
    setActionError(null);
    setBusy(true);
    try {
      const sp = new URLSearchParams();
      sp.set('limit', '25');
      sp.set('cursor', auditHistory.nextCursor);
      if (filterBatchId) sp.set('batchId', filterBatchId);
      if (filterExamId) sp.set('examId', filterExamId);
      if (filterTargetClass) sp.set('targetClass', filterTargetClass);
      if (auditActionFilter) sp.set('action', auditActionFilter);

      const res = await fetch(`/api/admin/ingestion/audit-history?${sp.toString()}`, {
        cache: 'no-store',
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body) {
        setActionError(body?.error ?? 'Unable to load additional audit events.');
        return;
      }
      const nextPage = body as AdminIngestionAuditHistoryDto;
      setAuditHistory((prev) =>
        prev
          ? {
              ...nextPage,
              items: [...prev.items, ...nextPage.items],
            }
          : nextPage
      );
    } catch {
      setActionError('Network error while loading audit events.');
    } finally {
      setBusy(false);
    }
  }

  const quality = overview?.qualitySummary ?? draftQueue?.qualitySummary ?? null;
  const detailedSummary = qualityReport?.summary ?? null;
  const breakdowns = qualityReport?.breakdowns ?? [];
  const batches = overview?.batches ?? [];
  const draftItems = draftQueue?.items ?? [];
  const auditItems = auditHistory?.items ?? [];
  const csvExportHref = `/api/admin/ingestion/quality-report/export?${buildReportQueryString()}`;

  return (
    <AdminNavShell principal={principal} activeTab="ingestion">
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">PDF Ingestion Pipeline</h1>
            <p className="mt-1 text-sm text-slate-700">
              Private PDF upload with SHA-256 duplicate checks, asynchronous Python/Gemini extraction, quality &amp; audit reporting, and mandatory four-eyes human review before Question Bank promotion.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/admin/coverage"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
            >
              <BarChart3 className="h-4 w-4" />
              <span>Coverage &amp; Readiness Matrix</span>
            </Link>
            <div className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-950">
              <ShieldAlert className="h-4 w-4 text-amber-800" />
              <span>Zero Auto-Publication: AI drafts always require 4-eyes approval</span>
            </div>
          </div>
        </div>

        {(loadError || actionError || actionSuccess) && (
          <div className="space-y-2">
            {(loadError || actionError) && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-900"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{loadError ?? actionError}</span>
              </div>
            )}
            {actionSuccess && (
              <div
                role="status"
                className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
              >
                {actionSuccess}
              </div>
            )}
          </div>
        )}

        {quality && (
          <section aria-label="Extraction Quality Metrics" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium uppercase text-slate-700">Extracted Drafts</div>
              <div className="mt-1 text-2xl font-bold text-slate-900">{quality.totalDrafts}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium uppercase text-slate-700">Pending Review</div>
              <div className="mt-1 text-2xl font-bold text-slate-900">{quality.pendingCount}</div>
            </div>
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
              <div className="text-xs font-medium uppercase text-amber-900">Low Confidence (&lt;0.85)</div>
              <div className="mt-1 text-2xl font-bold text-amber-950">{quality.lowConfidenceCount}</div>
            </div>
            <div className="rounded-xl border border-blue-200 bg-blue-50 p-4">
              <div className="text-xs font-medium uppercase text-blue-900">4-Eyes Approved</div>
              <div className="mt-1 text-2xl font-bold text-blue-950">{quality.approvedCount}</div>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
              <div className="text-xs font-medium uppercase text-emerald-900">Promoted (Draft Bank)</div>
              <div className="mt-1 text-2xl font-bold text-emerald-950">{quality.promotedCount}</div>
            </div>
          </section>
        )}

        {detailedSummary && (
          <section
            aria-label="Quality Metrics & Reconciliation Report"
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <BarChart3 className="h-5 w-5 text-slate-800" />
                <h2 className="text-base font-semibold text-slate-900">
                  Quality &amp; Answer-Key Reconciliation Report
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void fetchQualityAndAudit()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Apply Report Filters</span>
                </button>
                <a
                  href={csvExportHref}
                  download
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Export Quality CSV</span>
                </a>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label htmlFor="report-scope" className="block text-xs font-medium text-slate-700">
                  Report Grouping Scope
                </label>
                <select
                  id="report-scope"
                  value={reportScope}
                  onChange={(e) => {
                    const nextScope = e.target.value as IngestionQualityReportScope;
                    setReportScope(nextScope);
                    void fetchQualityAndAudit({ scope: nextScope });
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
                >
                  <option value="batch">By Ingestion Batch</option>
                  <option value="document">By Source Document</option>
                  <option value="exam">By Exam &amp; Class</option>
                </select>
              </div>
              <div>
                <label htmlFor="report-batch" className="block text-xs font-medium text-slate-700">
                  Filter by Batch
                </label>
                <select
                  id="report-batch"
                  value={filterBatchId}
                  onChange={(e) => setFilterBatchId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
                >
                  <option value="">All Batches</option>
                  {batches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="report-exam" className="block text-xs font-medium text-slate-700">
                  Filter by Exam
                </label>
                <select
                  id="report-exam"
                  value={filterExamId}
                  onChange={(e) => setFilterExamId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
                >
                  <option value="">All Exams</option>
                  {exams.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      {ex.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="report-class" className="block text-xs font-medium text-slate-700">
                  Filter by Class
                </label>
                <select
                  id="report-class"
                  value={filterTargetClass}
                  onChange={(e) => setFilterTargetClass(e.target.value as '' | '6' | '9')}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
                >
                  <option value="">All Classes</option>
                  <option value="6">Class 6</option>
                  <option value="9">Class 9</option>
                </select>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                <div className="font-semibold text-slate-800">Extraction Throughput</div>
                <div className="mt-1 text-slate-700">
                  Pages Processed: <strong>{detailedSummary.totalPagesProcessed}</strong> · Questions/Page:{' '}
                  <strong>{detailedSummary.questionsPerPage ?? 'N/A'}</strong>
                </div>
                <div className="mt-0.5 text-slate-700">
                  Deduplicated Docs: <strong>{detailedSummary.deduplicatedDocumentCount}</strong>/
                  {detailedSummary.totalSourceDocuments} (Superseded:{' '}
                  {detailedSummary.supersededReprocessCount})
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                <div className="font-semibold text-slate-800">Validation &amp; Scans</div>
                <div className="mt-1 text-slate-700">
                  Blocking Errors: <strong>{detailedSummary.blockingErrorCount}</strong> · Advisory Warnings:{' '}
                  <strong>{detailedSummary.advisoryWarningCount}</strong>
                </div>
                <div className="mt-0.5 text-slate-700">
                  Low-Legibility Pages: <strong>{detailedSummary.lowLegibilityPageCount}</strong> · Diagram Review:{' '}
                  <strong>{detailedSummary.diagramReviewRequiredCount}</strong>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                <div className="font-semibold text-slate-800">Answer-Key Reconciliation</div>
                <div className="mt-1 text-slate-700">
                  Human-Verified Keys: <strong>{detailedSummary.humanVerifiedAnswerKeyCount}</strong>/
                  {detailedSummary.totalExtractedQuestions} (Suggested: {detailedSummary.withSuggestedAnswerCount})
                </div>
                <div className="mt-0.5 text-slate-700">
                  AI vs Human Mismatches: <strong>{detailedSummary.answerKeyMismatchCount}</strong>/
                  {detailedSummary.aiSuggestedAnswerEligibleCount} · Unresolved:{' '}
                  <strong>{detailedSummary.unresolvedAnswerKeyReviewCount}</strong>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                <div className="font-semibold text-slate-800">Review Efficiency &amp; Duplicates</div>
                <div className="mt-1 text-slate-700">
                  4-Eyes Rate:{' '}
                  <strong>
                    {detailedSummary.fourEyesCompletionRate !== null
                      ? `${Math.round(detailedSummary.fourEyesCompletionRate * 100)}%`
                      : 'N/A'}
                  </strong>{' '}
                  · Blocked: <strong>{detailedSummary.draftsBlockedByValidationCount}</strong>
                </div>
                <div className="mt-0.5 text-slate-700">
                  Turnaround (Avg / Median):{' '}
                  <strong>
                    {formatDurationSeconds(detailedSummary.averageReviewTurnaroundSeconds)} /{' '}
                    {formatDurationSeconds(detailedSummary.medianReviewTurnaroundSeconds)}
                  </strong>
                </div>
                <div className="mt-0.5 text-slate-700">
                  Near-Dup Candidates: <strong>{detailedSummary.nearDuplicateCandidateCount}</strong> (Confirmed/Rate unavailable)
                </div>
              </div>
            </div>

            <p className="text-xs text-slate-700">
              <strong>Lineage &amp; Duplicate Note:</strong> {detailedSummary.lineageLimitationNote}{' '}
              {detailedSummary.duplicateMetricsLimitationNote}
            </p>

            {breakdowns.length > 0 && (
              <div
                tabIndex={0}
                role="region"
                aria-label="Quality report breakdown table"
                className="overflow-x-auto"
              >
                <table className="min-w-full divide-y divide-slate-200 text-xs">
                  <thead className="bg-slate-50 text-left font-semibold uppercase text-slate-700">
                    <tr>
                      <th className="px-3 py-2">Scope Group</th>
                      <th className="px-3 py-2">Docs</th>
                      <th className="px-3 py-2">Pages</th>
                      <th className="px-3 py-2">Questions</th>
                      <th className="px-3 py-2">Blocking Drafts</th>
                      <th className="px-3 py-2">Human-Verified Keys</th>
                      <th className="px-3 py-2">Approved/Promoted</th>
                      <th className="px-3 py-2">Rejected</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-800">
                    {breakdowns.map((row) => (
                      <tr key={row.scopeKey}>
                        <td className="px-3 py-2 font-medium">{row.label}</td>
                        <td className="px-3 py-2">{row.documentCount}</td>
                        <td className="px-3 py-2">{row.totalPagesProcessed}</td>
                        <td className="px-3 py-2">{row.totalExtractedQuestions}</td>
                        <td className="px-3 py-2">{row.draftsWithBlockingErrorsCount}</td>
                        <td className="px-3 py-2">{row.humanVerifiedAnswerKeyCount}</td>
                        <td className="px-3 py-2">{row.approvedOrPromotedCount}</td>
                        <td className="px-3 py-2">{row.rejectedCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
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
                <label htmlFor="upload-batch-name" className="block text-xs font-medium text-slate-700">
                  Batch Name
                </label>
                <input
                  id="upload-batch-name"
                  type="text"
                  value={batchName}
                  onChange={(e) => setBatchName(e.target.value)}
                  placeholder="AISSEE 2022–2023 Class 6 Official PDFs"
                  required
                  minLength={3}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
              </div>
              <div>
                <label htmlFor="upload-exam" className="block text-xs font-medium text-slate-700">
                  Examination
                </label>
                <select
                  id="upload-exam"
                  value={uploadExamId || exams[0]?.id || ''}
                  onChange={(e) => setUploadExamId(e.target.value)}
                  required
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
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
                  <label htmlFor="upload-class" className="block text-xs font-medium text-slate-700">
                    Class
                  </label>
                  <select
                    id="upload-class"
                    value={uploadClass}
                    onChange={(e) => setUploadClass(Number(e.target.value) === 9 ? 9 : 6)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm text-slate-900"
                  >
                    <option value={6}>Class 6</option>
                    <option value={9}>Class 9</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="upload-year" className="block text-xs font-medium text-slate-700">
                    Year
                  </label>
                  <input
                    id="upload-year"
                    type="number"
                    min={1990}
                    max={2100}
                    value={uploadYear}
                    onChange={(e) => setUploadYear(e.target.value)}
                    required
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm text-slate-900"
                  />
                </div>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label htmlFor="upload-language" className="block text-xs font-medium text-slate-700">
                  Language
                </label>
                <select
                  id="upload-language"
                  value={uploadLanguage}
                  onChange={(e) =>
                    setUploadLanguage(e.target.value as 'en' | 'hi' | 'bilingual_en_hi')
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                >
                  <option value="en">English (en)</option>
                  <option value="hi">Hindi (hi)</option>
                  <option value="bilingual_en_hi">Bilingual (en+hi)</option>
                </select>
              </div>
              <div>
                <label htmlFor="upload-source" className="block text-xs font-medium text-slate-700">
                  Official Source
                </label>
                <input
                  id="upload-source"
                  type="text"
                  value={uploadSource}
                  onChange={(e) => setUploadSource(e.target.value)}
                  required
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
              </div>
              <div>
                <label htmlFor="upload-dup-action" className="block text-xs font-medium text-slate-700">
                  Duplicate SHA-256 Policy
                </label>
                <select
                  id="upload-dup-action"
                  value={uploadDuplicateAction}
                  onChange={(e) =>
                    setUploadDuplicateAction(
                      e.target.value as '' | 'EXPLICIT_REPROCESS' | 'RESOLVE_METADATA_CONFLICT'
                    )
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                >
                  <option value="">Reject Duplicates (Default)</option>
                  <option value="EXPLICIT_REPROCESS">Explicit Reprocess Revision</option>
                  <option value="RESOLVE_METADATA_CONFLICT">Resolve Metadata Conflict</option>
                </select>
              </div>
              <div>
                <label htmlFor="upload-pdf-files" className="block text-xs font-medium text-slate-700">
                  PDF File(s)
                </label>
                <input
                  id="upload-pdf-files"
                  type="file"
                  accept=".pdf,application/pdf"
                  multiple
                  onChange={(e) => setSelectedFiles(e.target.files)}
                  className="mt-1 block w-full text-xs text-slate-700"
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
            <div className="px-5 py-8 text-center text-sm text-slate-700">
              No PDF ingestion batches registered yet.
            </div>
          ) : (
            <div
              tabIndex={0}
              role="region"
              aria-label="Ingestion batches table"
              className="overflow-x-auto"
            >
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-700">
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
                      <td className="px-4 py-3 text-xs text-slate-700">{b.updatedAt}</td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => handleInspectBatch(b.id)}
                          className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50"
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
            <div className="space-y-3 border-t border-slate-200 bg-slate-50 p-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  Batch Jobs: {selectedBatchDetail.batch.name}
                </h3>
                <button
                  type="button"
                  onClick={() => setSelectedBatchDetail(null)}
                  className="text-xs font-medium text-slate-700 hover:text-slate-900"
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
                        <div className="text-slate-700">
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
                              className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-slate-800 hover:bg-slate-50"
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
                              className="inline-flex items-center gap-1 rounded border border-rose-300 px-2 py-1 text-rose-800 hover:bg-rose-50"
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
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                Prioritized Side-by-Side Review Queue ({draftItems.length})
              </h2>
              <p className="text-xs text-slate-700">
                Flagged and lower-confidence (&lt; 0.85) drafts appear first. Blocking validation errors prevent approval and promotion until fixed; independent four-eyes approval and copyright verification are required before promotion.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="queue-status-filter" className="sr-only">
                Filter review queue by status
              </label>
              <select
                id="queue-status-filter"
                value={queueStatusFilter}
                onChange={(e) => {
                  const val = e.target.value;
                  setQueueStatusFilter(val);
                  void fetchQualityAndAudit({ statusFilter: val });
                }}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
              >
                <option value="">All Statuses</option>
                <option value="PENDING">PENDING</option>
                <option value="EDITED">EDITED</option>
                <option value="IN_REVIEW">IN_REVIEW</option>
                <option value="APPROVED">APPROVED</option>
                <option value="REJECTED">REJECTED</option>
                <option value="PROMOTED">PROMOTED</option>
              </select>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-800">
                <input
                  type="checkbox"
                  checked={queueBlockingOnly}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setQueueBlockingOnly(checked);
                    void fetchQualityAndAudit({ blockingOnly: checked });
                  }}
                />
                <span>Blocking errors only</span>
              </label>
            </div>
          </div>

          {draftItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center text-sm text-slate-700">
              No extracted drafts match the current filter.
            </div>
          ) : (
            <div className="space-y-4">
              {draftItems.map(({ draft, lowConfidence, signedPageImageUrl, signedDiagramUrl }) => {
                const { blocking, warnings } = getDraftValidationParts(draft);
                const isSamePreparer = Boolean(principal && draft.preparedBy === principal.id);
                const isEditing = editingDraftId === draft.id;
                const editForm = editFormsByDraft[draft.id];
                const isAnswerVerified = Boolean(draft.answerKeyVerifiedAt && draft.answerKeyVerifiedBy);
                const canPromoteDraft =
                  canReview && draft.reviewStatus === 'APPROVED' && blocking.length === 0;

                return (
                  <article
                    key={draft.id}
                    aria-label={`Draft Q${draft.questionNumber} Page ${draft.sourcePage}`}
                    className="grid gap-5 rounded-xl border border-slate-200 bg-white p-5 lg:grid-cols-2"
                  >
                    <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-slate-800">
                          Page {draft.sourcePage} · Q#{draft.questionNumber} ({draft.extractionOrigin})
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 font-semibold ${
                            lowConfidence
                              ? 'bg-amber-100 text-amber-950'
                              : 'bg-slate-200 text-slate-800'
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
                              className="inline-flex items-center gap-1 rounded bg-rose-100 px-2 py-0.5 text-xs font-medium text-rose-900"
                            >
                              <FileWarning className="h-3 w-3" />
                              <span>{flag}</span>
                            </span>
                          ))}
                        </div>
                      )}

                      {blocking.length > 0 && (
                        <div
                          role="region"
                          aria-label="Blocking validation errors"
                          className="space-y-1 rounded-lg border border-rose-300 bg-rose-50 p-2.5 text-xs text-rose-900"
                        >
                          <div className="font-semibold">Blocking Validation Errors ({blocking.length})</div>
                          <ul className="list-disc space-y-0.5 pl-4">
                            {blocking.map((err, idx) => (
                              <li key={`${err.code}-${idx}`}>
                                <span className="font-mono font-semibold">{err.code}</span>: {err.message}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {warnings.length > 0 && (
                        <div
                          role="region"
                          aria-label="Advisory validation warnings"
                          className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-950"
                        >
                          <div className="font-semibold">Advisory Warnings ({warnings.length})</div>
                          <ul className="list-disc space-y-0.5 pl-4">
                            {warnings.map((err, idx) => (
                              <li key={`${err.code}-w-${idx}`}>
                                <span className="font-mono font-semibold">{err.code}</span>: {err.message}
                              </li>
                            ))}
                          </ul>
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
                        <div className="text-xs text-slate-700">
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
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-slate-200 px-2.5 py-0.5 text-xs font-semibold text-slate-900">
                            {draft.reviewStatus}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                              isAnswerVerified
                                ? 'bg-emerald-100 text-emerald-900'
                                : 'bg-slate-100 text-slate-800'
                            }`}
                          >
                            {isAnswerVerified ? 'Answer Key Human-Verified' : 'Answer Key Unverified'}
                          </span>
                        </div>
                        <span className="text-xs text-slate-700">
                          Suggested Option: {draft.suggestedCorrectOption ?? 'Unverified'}
                        </span>
                      </div>

                      {isSamePreparer && draft.reviewStatus !== 'PROMOTED' && (
                        <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-950">
                          Four-Eyes Guardrail: You prepared this draft; an independent reviewer must approve it.
                        </div>
                      )}

                      {isEditing && editForm ? (
                        <div className="space-y-2.5 rounded-lg border border-blue-200 bg-blue-50/40 p-3">
                          <div>
                            <label
                              htmlFor={`edit-stem-${draft.id}`}
                              className="block text-xs font-medium text-slate-800"
                            >
                              Question Text
                            </label>
                            <textarea
                              id={`edit-stem-${draft.id}`}
                              rows={3}
                              value={editForm.questionText}
                              onChange={(e) =>
                                setEditFormsByDraft((prev) => ({
                                  ...prev,
                                  [draft.id]: { ...editForm, questionText: e.target.value },
                                }))
                              }
                              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                            />
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            {(['A', 'B', 'C', 'D'] as const).map((optKey) => {
                              const fieldKey = `option${optKey}` as
                                | 'optionA'
                                | 'optionB'
                                | 'optionC'
                                | 'optionD';
                              return (
                                <div key={optKey}>
                                  <label
                                    htmlFor={`edit-opt-${optKey}-${draft.id}`}
                                    className="block text-xs font-medium text-slate-800"
                                  >
                                    Option {optKey}
                                  </label>
                                  <input
                                    id={`edit-opt-${optKey}-${draft.id}`}
                                    type="text"
                                    value={editForm[fieldKey]}
                                    onChange={(e) =>
                                      setEditFormsByDraft((prev) => ({
                                        ...prev,
                                        [draft.id]: { ...editForm, [fieldKey]: e.target.value },
                                      }))
                                    }
                                    className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                                  />
                                </div>
                              );
                            })}
                          </div>
                          <div className="grid gap-2 sm:grid-cols-2">
                            <div>
                              <label
                                htmlFor={`edit-answer-${draft.id}`}
                                className="block text-xs font-medium text-slate-800"
                              >
                                Verified Correct Option
                              </label>
                              <select
                                id={`edit-answer-${draft.id}`}
                                value={editForm.suggestedCorrectOption}
                                onChange={(e) =>
                                  setEditFormsByDraft((prev) => ({
                                    ...prev,
                                    [draft.id]: {
                                      ...editForm,
                                      suggestedCorrectOption: e.target.value,
                                    },
                                  }))
                                }
                                className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                              >
                                <option value="">Unverified</option>
                                <option value="A">A</option>
                                <option value="B">B</option>
                                <option value="C">C</option>
                                <option value="D">D</option>
                              </select>
                            </div>
                            <div>
                              <label
                                htmlFor={`edit-topic-${draft.id}`}
                                className="block text-xs font-medium text-slate-800"
                              >
                                Topic Label
                              </label>
                              <input
                                id={`edit-topic-${draft.id}`}
                                type="text"
                                value={editForm.suggestedTopicLabel}
                                onChange={(e) =>
                                  setEditFormsByDraft((prev) => ({
                                    ...prev,
                                    [draft.id]: {
                                      ...editForm,
                                      suggestedTopicLabel: e.target.value,
                                    },
                                  }))
                                }
                                className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                              />
                            </div>
                          </div>
                          <div>
                            <label
                              htmlFor={`edit-notes-${draft.id}`}
                              className="block text-xs font-medium text-slate-800"
                            >
                              Edit Notes
                            </label>
                            <input
                              id={`edit-notes-${draft.id}`}
                              type="text"
                              value={editForm.reviewNotes}
                              onChange={(e) =>
                                setEditFormsByDraft((prev) => ({
                                  ...prev,
                                  [draft.id]: { ...editForm, reviewNotes: e.target.value },
                                }))
                              }
                              placeholder="Describe correction applied..."
                              className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                            />
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleSaveDraftEdit(draft)}
                              className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                            >
                              Save Edits
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setEditingDraftId(null)}
                              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                            >
                              Cancel Edit
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <p className="text-sm font-medium text-slate-900">{draft.questionText}</p>
                          <div className="grid grid-cols-2 gap-2 text-xs text-slate-800">
                            {Object.entries(draft.options).map(([key, val]) => (
                              <div key={key} className="rounded border border-slate-200 px-2.5 py-1.5">
                                <span className="font-semibold">{key}:</span> {val}
                              </div>
                            ))}
                          </div>
                        </>
                      )}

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
                          className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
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
                          className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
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
                        aria-label={`Reviewer remarks for draft Q${draft.questionNumber}`}
                        value={reviewNotesByDraft[draft.id] ?? ''}
                        onChange={(e) =>
                          setReviewNotesByDraft((prev) => ({ ...prev, [draft.id]: e.target.value }))
                        }
                        placeholder="Reviewer verification or rejection remarks..."
                        className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
                      />

                      <div className="flex flex-wrap gap-2">
                        {canManage && draft.reviewStatus !== 'PROMOTED' && !isEditing && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => startEditingDraft(draft)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            <span>Edit Draft</span>
                          </button>
                        )}

                        {canManage &&
                          (draft.reviewStatus === 'PENDING' ||
                            draft.reviewStatus === 'EDITED' ||
                            draft.reviewStatus === 'REJECTED') && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleDraftReviewAction(draft, 'submit_for_review')}
                              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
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
                                onClick={() => void handleDraftReviewAction(draft, 'approve')}
                                className="inline-flex items-center gap-1 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>Approve (4-Eyes)</span>
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleDraftReviewAction(draft, 'reject')}
                                className="rounded-lg border border-rose-300 px-3 py-1.5 text-xs font-medium text-rose-800 hover:bg-rose-50"
                              >
                                Reject
                              </button>
                            </>
                          )}

                        {canPromoteDraft && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDraftReviewAction(draft, 'promote')}
                            className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                          >
                            Promote Draft to Bank
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <section
          aria-label="Ingestion Audit History"
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <History className="h-5 w-5 text-slate-800" />
              <h2 className="text-base font-semibold text-slate-900">
                Lifecycle &amp; Operational Audit Timeline
              </h2>
            </div>
            <div>
              <label htmlFor="audit-action-filter" className="sr-only">
                Filter audit timeline by action
              </label>
              <select
                id="audit-action-filter"
                value={auditActionFilter}
                onChange={(e) => {
                  const val = e.target.value;
                  setAuditActionFilter(val);
                  void fetchQualityAndAudit({ auditAction: val });
                }}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
              >
                <option value="">All Audit Actions</option>
                <option value="AUTO_EXTRACTED">AUTO_EXTRACTED</option>
                <option value="EDITED">EDITED</option>
                <option value="SUBMITTED_FOR_REVIEW">SUBMITTED_FOR_REVIEW</option>
                <option value="APPROVED">APPROVED</option>
                <option value="REJECTED">REJECTED</option>
                <option value="PROMOTED">PROMOTED</option>
                <option value="INGESTION_DOCUMENT_REGISTERED">INGESTION_DOCUMENT_REGISTERED</option>
              </select>
            </div>
          </div>

          {auditItems.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-700">
              No ingestion audit events recorded for the selected filters.
            </div>
          ) : (
            <div
              tabIndex={0}
              role="region"
              aria-label="Audit history table"
              className="overflow-x-auto"
            >
              <table className="min-w-full divide-y divide-slate-200 text-xs">
                <thead className="bg-slate-50 text-left font-semibold uppercase text-slate-700">
                  <tr>
                    <th className="px-3 py-2">Timestamp (UTC)</th>
                    <th className="px-3 py-2">Action</th>
                    <th className="px-3 py-2">Actor</th>
                    <th className="px-3 py-2">Target</th>
                    <th className="px-3 py-2">Details / Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-800">
                  {auditItems.map((evt) => (
                    <tr key={evt.eventId}>
                      <td className="px-3 py-2 font-mono">{evt.createdAt}</td>
                      <td className="px-3 py-2 font-semibold">{evt.action}</td>
                      <td className="px-3 py-2">
                        {evt.actorDisplayName} ({evt.actorRole})
                      </td>
                      <td className="px-3 py-2">
                        {evt.documentFilename ?? evt.targetType}
                        {evt.questionNumber !== null ? ` · Q#${evt.questionNumber}` : ''}
                      </td>
                      <td className="px-3 py-2">{evt.notes ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {auditHistory?.hasMore && auditHistory.nextCursor && (
            <div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleLoadMoreAuditEvents()}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
              >
                Load More Audit Events
              </button>
            </div>
          )}
        </section>
      </div>
    </AdminNavShell>
  );
}
