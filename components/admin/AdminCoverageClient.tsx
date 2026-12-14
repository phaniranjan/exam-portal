'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Download,
  FileSearch,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import AdminNavShell from '@/components/admin/AdminNavShell';
import type {
  AdminContentCoverageMatrixDto,
  AdminPaperReadinessDetailDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';
import type {
  CoverageMetric,
  EvaluatedCoverageMatrixItem,
  HistoricalPlaybackStatus,
  MockGenerationEligibilityStatus,
} from '@/src/domain/admin/coverageReadiness';

export interface AdminCoverageClientProps {
  readonly initialCoverage: AdminContentCoverageMatrixDto | null;
  readonly initialDetail?: AdminPaperReadinessDetailDto | null;
  readonly taxonomy: AdminTaxonomyOverviewDto | null;
  readonly errorMessage?: string | null;
}

const HISTORICAL_BADGE: Record<HistoricalPlaybackStatus, string> = {
  READY: 'bg-emerald-100 text-emerald-900',
  PENDING_FIRST_REVIEW: 'bg-amber-100 text-amber-900',
  PENDING_SECOND_REVIEW: 'bg-sky-100 text-sky-900',
  PENDING_REVIEW: 'bg-amber-100 text-amber-900',
  BLOCKED: 'bg-rose-100 text-rose-900',
  UNMEASURED: 'bg-slate-100 text-slate-700',
};

const MOCK_BADGE: Record<MockGenerationEligibilityStatus, string> = {
  ELIGIBLE_ALL: 'bg-emerald-100 text-emerald-900',
  ELIGIBLE_PARTIAL: 'bg-indigo-100 text-indigo-900',
  NOT_ELIGIBLE: 'bg-rose-100 text-rose-900',
  PENDING_REVIEW: 'bg-amber-100 text-amber-900',
  UNMEASURED: 'bg-slate-100 text-slate-700',
};

function renderMetricValue(metric: CoverageMetric<number>): string {
  return metric.state === 'MEASURED' && metric.value !== null
    ? String(metric.value)
    : metric.state;
}

export default function AdminCoverageClient({
  initialCoverage,
  initialDetail = null,
  taxonomy,
  errorMessage = null,
}: AdminCoverageClientProps) {
  const [coverage, setCoverage] = useState<AdminContentCoverageMatrixDto | null>(initialCoverage);
  const [detail, setDetail] = useState<AdminPaperReadinessDetailDto | null>(initialDetail);
  const [loadError, setLoadError] = useState<string | null>(errorMessage);
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);

  const [examId, setExamId] = useState(initialCoverage?.filters.examId ?? '');
  const [targetClass, setTargetClass] = useState(
    initialCoverage?.filters.targetClass ? String(initialCoverage.filters.targetClass) : ''
  );
  const [yearFrom, setYearFrom] = useState(
    initialCoverage?.filters.yearFrom ? String(initialCoverage.filters.yearFrom) : ''
  );
  const [yearTo, setYearTo] = useState(
    initialCoverage?.filters.yearTo ? String(initialCoverage.filters.yearTo) : ''
  );
  const [pdfKind, setPdfKind] = useState(initialCoverage?.filters.pdfKind ?? '');
  const [ingestionStatus, setIngestionStatus] = useState(
    initialCoverage?.filters.ingestionStatus ?? ''
  );
  const [readinessStatus, setReadinessStatus] = useState(
    initialCoverage?.filters.readinessStatus ?? ''
  );
  const [searchQuery, setSearchQuery] = useState(initialCoverage?.filters.searchQuery ?? '');
  const [sortBy, setSortBy] = useState(initialCoverage?.filters.sortBy ?? 'year_desc');

  const [expectedInput, setExpectedInput] = useState('');
  const [pdfComparedChecked, setPdfComparedChecked] = useState(false);
  const [mutationFeedback, setMutationFeedback] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);

  const principal = coverage?.principal ?? taxonomy?.principal ?? null;
  const roles = principal?.roles ?? [];
  const canManageIngestion = roles.includes('admin') || roles.includes('content_manager');
  const exams = taxonomy?.exams ?? [];

  function buildQueryParams(page = 1): URLSearchParams {
    const sp = new URLSearchParams();
    if (examId) sp.set('examId', examId);
    if (targetClass) sp.set('targetClass', targetClass);
    if (yearFrom) sp.set('yearFrom', yearFrom);
    if (yearTo) sp.set('yearTo', yearTo);
    if (pdfKind) sp.set('pdfKind', pdfKind);
    if (ingestionStatus) sp.set('ingestionStatus', ingestionStatus);
    if (readinessStatus) sp.set('readinessStatus', readinessStatus);
    if (searchQuery.trim()) sp.set('search', searchQuery.trim());
    if (sortBy) sp.set('sortBy', sortBy);
    sp.set('page', String(page));
    sp.set('pageSize', String(coverage?.pagination.pageSize ?? 25));
    return sp;
  }

  async function refreshCoverage(page = 1) {
    setLoading(true);
    setLoadError(null);
    try {
      const sp = buildQueryParams(page);
      const res = await fetch(`/api/admin/coverage?${sp.toString()}`, { cache: 'no-store' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLoadError(body?.error ?? 'Unable to load content coverage matrix.');
        return;
      }
      setCoverage(body as AdminContentCoverageMatrixDto);
    } catch {
      setLoadError('Network error while loading content coverage matrix.');
    } finally {
      setLoading(false);
    }
  }

  async function openDetail(item: EvaluatedCoverageMatrixItem) {
    const targetId = item.targetType === 'test_paper' ? item.paperId : item.sourceDocumentId;
    if (!targetId) return;
    setDetailLoading(true);
    setMutationError(null);
    setMutationFeedback(null);
    try {
      const res = await fetch(
        `/api/admin/coverage/papers/${targetId}?targetType=${encodeURIComponent(item.targetType)}`,
        { cache: 'no-store' }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMutationError(body?.error ?? 'Failed to load paper readiness details.');
        return;
      }
      const loaded = body as AdminPaperReadinessDetailDto;
      setDetail(loaded);
      const firstDoc = loaded.sourceDocuments[0];
      setExpectedInput(
        firstDoc?.expectedQuestionCount !== null && firstDoc?.expectedQuestionCount !== undefined
          ? String(firstDoc.expectedQuestionCount)
          : ''
      );
      setPdfComparedChecked(false);
    } catch {
      setMutationError('Network error while loading readiness details.');
    } finally {
      setDetailLoading(false);
    }
  }

  async function handleSaveExpectedCount(docId: string) {
    setMutationError(null);
    setMutationFeedback(null);
    const trimmed = expectedInput.trim();
    const parsed = trimmed === '' ? null : Number(trimmed);
    if (parsed !== null && (!Number.isInteger(parsed) || parsed < 1 || parsed > 500)) {
      setMutationError('Expected question count must be an integer between 1 and 500.');
      return;
    }
    if (parsed !== null && !pdfComparedChecked) {
      setMutationError(
        'Please confirm you compared the actual source PDF pages before saving the expected question count.'
      );
      return;
    }

    try {
      const res = await fetch(`/api/admin/ingestion/documents/${docId}/expected-questions`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedQuestionCount: parsed,
          sourcePdfCompared: parsed !== null ? pdfComparedChecked : false,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMutationError(body?.error ?? 'Failed to save expected question count.');
        return;
      }
      setMutationFeedback('Verified expected question count updated.');
      await refreshCoverage(coverage?.pagination.page ?? 1);
      if (detail) {
        await openDetail(detail.readiness);
      }
    } catch {
      setMutationError('Network error while updating expected question count.');
    }
  }

  const csvHref = `/api/admin/coverage/export?${buildQueryParams(1).toString()}`;
  const overview = coverage?.overview;
  const yearGaps = coverage?.yearGaps;
  const items = coverage?.items ?? [];
  const pagination = coverage?.pagination;

  return (
    <AdminNavShell principal={principal} activeTab="coverage">
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Content Coverage &amp; Readiness
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Audit verified ingestion, answer keys, classifications, four-eyes approvals,
              historical playback readiness, and mock-generation pool eligibility.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={csvHref}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-4 w-4" />
              <span>Export CSV</span>
            </a>
            <Link
              href="/admin/ingestion"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <BarChart3 className="h-4 w-4" />
              <span>Ingestion Quality Queue</span>
            </Link>
          </div>
        </div>

        {(loadError || mutationError || mutationFeedback) && (
          <div className="space-y-2">
            {(loadError || mutationError) && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-900"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{loadError ?? mutationError}</span>
              </div>
            )}
            {mutationFeedback && (
              <div className="flex items-start gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{mutationFeedback}</span>
              </div>
            )}
          </div>
        )}

        {overview && (
          <section aria-label="Coverage Overview Metrics" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Source Documents
              </div>
              <div className="mt-2 text-2xl font-bold text-slate-900">
                {overview.documents.totalSourceDocuments}
              </div>
              <div className="mt-2 space-y-1 text-xs text-slate-600">
                <div>
                  Ingested: {overview.documents.ingestedDocuments} · Failed:{' '}
                  {overview.documents.failedDocuments}
                </div>
                <div>
                  Awaiting Review: {overview.documents.documentsAwaitingReview} · Validation Fails:{' '}
                  {overview.documents.documentsWithValidationFailures}
                </div>
                <div>
                  PDFs: D {overview.documents.pdfKindDistribution.DIGITAL} / S{' '}
                  {overview.documents.pdfKindDistribution.SCANNED} / M{' '}
                  {overview.documents.pdfKindDistribution.MIXED} / U{' '}
                  {overview.documents.pdfKindDistribution.UNKNOWN}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Questions &amp; Completeness
              </div>
              <div className="mt-2 text-2xl font-bold text-slate-900">
                {overview.questions.extractedQuestions} extracted
              </div>
              <div className="mt-2 space-y-1 text-xs text-slate-600">
                <div>
                  Expected: {renderMetricValue(overview.questions.expectedQuestions)} · Missing:{' '}
                  {renderMetricValue(overview.questions.missingQuestions)}
                </div>
                <div>
                  Near-Dups: {overview.questions.nearDuplicateCandidates} · Confirmed:{' '}
                  {renderMetricValue(overview.questions.confirmedDuplicates)}
                </div>
                <div>
                  Approved: {overview.questions.approvedQuestions} · Awaiting:{' '}
                  {overview.questions.questionsAwaitingReview}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Answer Key &amp; Classification
              </div>
              <div className="mt-2 text-2xl font-bold text-slate-900">
                {overview.verification.answerKeysVerified} keys verified
              </div>
              <div className="mt-2 space-y-1 text-xs text-slate-600">
                <div>
                  Keys Awaiting: {overview.verification.answerKeysAwaitingVerification} ·
                  Discrepancies: {overview.verification.answerKeyDiscrepancies}
                </div>
                <div>
                  Subject Verified: {overview.verification.subjectClassificationVerified} · Topic
                  Verified: {overview.verification.topicClassificationVerified}
                </div>
                <div>
                  Unresolved Classification: {overview.verification.unresolvedClassificationIssues}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Publication &amp; Mock Eligibility
              </div>
              <div className="mt-2 text-2xl font-bold text-emerald-700">
                {overview.readiness.papersEligibleForHistoricalPlayback} ready papers
              </div>
              <div className="mt-2 space-y-1 text-xs text-slate-600">
                <div>
                  1st Review: {overview.readiness.papersAwaitingFirstReview} · 2nd Review:{' '}
                  {overview.readiness.papersAwaitingSecondReview}
                </div>
                <div>
                  Blocked: {overview.readiness.papersBlocked} · Unlinked PDFs:{' '}
                  {overview.readiness.unlinkedIngestedDocuments}
                </div>
                <div className="font-semibold text-indigo-800">
                  Mock-Eligible Questions: {overview.readiness.questionsEligibleForMockGeneration}
                </div>
              </div>
            </div>
          </section>
        )}

        {yearGaps && yearGaps.byYear.length > 0 && (
          <section
            aria-label="Year Coverage Gaps"
            className="rounded-xl border border-slate-200 bg-white p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900">
                Year Coverage ({yearGaps.inspectedRange.yearFrom}–{yearGaps.inspectedRange.yearTo})
              </h2>
              {yearGaps.yearsWithNoPapers.length > 0 && (
                <span className="text-xs font-medium text-rose-700">
                  Years with no papers: {yearGaps.yearsWithNoPapers.join(', ')}
                </span>
              )}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {yearGaps.byYear.map((row) => (
                <div
                  key={row.year}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs"
                >
                  <span className="font-semibold text-slate-900">{row.year}</span>{' '}
                  <span className="text-slate-600">({row.status})</span>
                </div>
              ))}
            </div>
          </section>
        )}

        <section
          aria-label="Coverage Matrix Filters"
          className="rounded-xl border border-slate-200 bg-white p-4"
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <select
              aria-label="Filter by Examination"
              value={examId}
              onChange={(e) => setExamId(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">All Examinations</option>
              {exams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.name}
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
              aria-label="Filter by PDF Type"
              value={pdfKind}
              onChange={(e) => setPdfKind(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">All PDF Types</option>
              <option value="DIGITAL">DIGITAL</option>
              <option value="SCANNED">SCANNED</option>
              <option value="MIXED">MIXED</option>
              <option value="UNKNOWN">UNKNOWN</option>
            </select>

            <select
              aria-label="Filter by Ingestion Status"
              value={ingestionStatus}
              onChange={(e) => setIngestionStatus(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">All Ingestion States</option>
              <option value="NOT_INGESTED">NOT_INGESTED</option>
              <option value="QUEUED">QUEUED</option>
              <option value="PROCESSING">PROCESSING</option>
              <option value="EXTRACTED">EXTRACTED</option>
              <option value="FAILED">FAILED</option>
              <option value="DEAD_LETTER">DEAD_LETTER</option>
            </select>

            <select
              aria-label="Filter by Readiness"
              value={readinessStatus}
              onChange={(e) => setReadinessStatus(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">All Readiness States</option>
              <option value="READY">READY</option>
              <option value="PENDING_FIRST_REVIEW">PENDING_FIRST_REVIEW</option>
              <option value="PENDING_SECOND_REVIEW">PENDING_SECOND_REVIEW</option>
              <option value="PENDING_REVIEW">PENDING_REVIEW</option>
              <option value="BLOCKED">BLOCKED</option>
              <option value="UNMEASURED">UNMEASURED</option>
            </select>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-3">
            <input
              type="number"
              aria-label="Year From"
              placeholder="Year From"
              value={yearFrom}
              onChange={(e) => setYearFrom(e.target.value)}
              className="w-28 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="number"
              aria-label="Year To"
              placeholder="Year To"
              value={yearTo}
              onChange={(e) => setYearTo(e.target.value)}
              className="w-28 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="search"
              aria-label="Search papers or filenames"
              placeholder="Search title, filename, source..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="min-w-52 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <select
              aria-label="Sort Coverage Matrix"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="year_desc">Year (Newest first)</option>
              <option value="year_asc">Year (Oldest first)</option>
              <option value="readiness_asc">Blockers &amp; Pending First</option>
              <option value="title_asc">Title (A-Z)</option>
            </select>
            <button
              type="button"
              disabled={loading}
              onClick={() => refreshCoverage(1)}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              <span>{loading ? 'Loading...' : 'Apply Filters'}</span>
            </button>
          </div>
        </section>

        <section
          aria-label="Coverage Matrix Table"
          className="overflow-hidden rounded-xl border border-slate-200 bg-white"
        >
          {items.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-600">
              No papers or ingested documents match the current filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
                  <tr>
                    <th scope="col" className="px-4 py-3">Exam / Paper</th>
                    <th scope="col" className="px-4 py-3">Source PDF</th>
                    <th scope="col" className="px-4 py-3">Extraction</th>
                    <th scope="col" className="px-4 py-3">Keys &amp; Taxonomy</th>
                    <th scope="col" className="px-4 py-3">Historical Readiness</th>
                    <th scope="col" className="px-4 py-3">Mock Pool</th>
                    <th scope="col" className="px-4 py-3">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {items.map((item) => (
                    <tr key={item.rowKey} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{item.title}</div>
                        <div className="text-xs text-slate-600">
                          {item.examName ?? 'Exam'} · Class {item.targetClass} · {item.year} ·{' '}
                          {item.targetType === 'source_document'
                            ? 'Unlinked PDF'
                            : item.paperLifecycleStatus ?? 'draft'}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        <div>{item.pdfKind ?? 'N/A'} · {item.ingestionStatus}</div>
                        <div>
                          Copyright:{' '}
                          {item.copyrightVerified === null
                            ? 'UNMEASURED'
                            : item.copyrightVerified
                              ? 'Verified'
                              : 'Blocked'}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        <div>
                          Extracted: {item.metrics.extractedQuestions} / Exp:{' '}
                          {renderMetricValue(item.metrics.expectedQuestions)}
                        </div>
                        <div>
                          Missing: {renderMetricValue(item.metrics.missingQuestions)} · Errors:{' '}
                          {item.metrics.unresolvedExtractionIssues}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        <div>
                          Keys: {item.metrics.answerKeysVerified} verified /{' '}
                          {item.metrics.answerKeysAwaiting} awaiting
                        </div>
                        <div>
                          Subject: {item.metrics.subjectVerifiedCount} · Unresolved Class:{' '}
                          {item.metrics.unresolvedClassificationIssues}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 font-semibold ${
                            HISTORICAL_BADGE[item.historicalPlayback.status]
                          }`}
                        >
                          {item.historicalPlayback.status}
                        </span>
                        {item.historicalPlayback.blockerCodes.length > 0 && (
                          <div className="mt-1 text-rose-700">
                            {item.historicalPlayback.blockerCodes.slice(0, 2).join(', ')}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 font-semibold ${
                            MOCK_BADGE[item.mockGeneration.status]
                          }`}
                        >
                          {item.mockGeneration.status}
                        </span>
                        <div className="mt-1 text-slate-700">
                          {item.mockGeneration.eligibleCount} eligible
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => openDetail(item)}
                          disabled={detailLoading}
                          aria-label={`Inspect readiness for ${item.title}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100"
                        >
                          <FileSearch className="h-3.5 w-3.5" />
                          <span>Inspect</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {pagination && pagination.totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-600">
              <span>
                Page {pagination.page} of {pagination.totalPages} ({pagination.totalItems} items)
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={!pagination.hasPreviousPage || loading}
                  onClick={() => refreshCoverage(pagination.page - 1)}
                  className="rounded border border-slate-300 px-2.5 py-1 disabled:opacity-50"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!pagination.hasNextPage || loading}
                  onClick={() => refreshCoverage(pagination.page + 1)}
                  className="rounded border border-slate-300 px-2.5 py-1 disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </section>

        {detail && (
          <section
            aria-label="Paper Readiness Details"
            className="rounded-xl border border-slate-300 bg-white p-6 shadow-sm"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-bold text-slate-900">
                  Readiness Drill-Down: {detail.readiness.title}
                </h2>
                <p className="text-xs text-slate-600">
                  {detail.readiness.examName ?? 'Exam'} · Class {detail.readiness.targetClass} ·{' '}
                  {detail.readiness.year} · Historical: {detail.readiness.historicalPlayback.status}{' '}
                  · Mock Pool: {detail.readiness.mockGeneration.status}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close readiness detail"
                onClick={() => setDetail(null)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {detail.readiness.historicalPlayback.blockers.length > 0 && (
              <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-rose-900">
                  <ShieldAlert className="h-4 w-4" />
                  <span>Readiness Blockers &amp; Pending Actions</span>
                </div>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-rose-900">
                  {detail.readiness.historicalPlayback.blockers.map((b) => (
                    <li key={`${b.gate}:${b.code}`}>
                      <strong>{b.code}:</strong> {b.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              {Object.entries(detail.readiness.gates).map(([gateKey, gateVal]) => (
                <div key={gateKey} className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                  <div className="font-semibold text-slate-800">{gateKey}</div>
                  <div className="mt-1 font-medium text-slate-900">{gateVal.status}</div>
                  <div className="mt-1 text-slate-600">{gateVal.message}</div>
                </div>
              ))}
            </div>

            {detail.sourceDocuments.length > 0 && (
              <div className="mt-5">
                <h3 className="text-sm font-semibold text-slate-900">Linked Source Documents</h3>
                <div className="mt-2 space-y-2">
                  {detail.sourceDocuments.map((doc) => (
                    <div
                      key={doc.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3 text-xs"
                    >
                      <div>
                        <div className="font-semibold text-slate-900">
                          {doc.originalFilename} (rev {doc.reprocessRevision})
                        </div>
                        <div className="text-slate-600">
                          {doc.pdfKind} · {doc.ingestionStatus} · Pages: {doc.pageCount ?? 'N/A'} ·
                          Expected Questions: {doc.expectedQuestionCount ?? 'UNMEASURED'} ·{' '}
                          {doc.expectedQuestionCountPdfCompared
                            ? `PDF Attested${doc.expectedQuestionCountAttestedAt ? ` (${doc.expectedQuestionCountAttestedAt.slice(0, 10)})` : ''}`
                            : doc.expectedQuestionCount !== null
                              ? 'PDF Attestation Missing'
                              : 'Unattested'}{' '}
                          · Copyright: {doc.copyrightVerified ? 'Verified' : 'Unverified'}
                        </div>
                      </div>
                      {canManageIngestion && (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="number"
                            min={1}
                            max={500}
                            aria-label="Verified expected question count"
                            placeholder="Expected count"
                            value={expectedInput}
                            onChange={(e) => {
                              setExpectedInput(e.target.value);
                              setPdfComparedChecked(false);
                            }}
                            className="w-28 rounded border border-slate-300 px-2 py-1 text-xs"
                          />
                          <label className="inline-flex items-center gap-1.5 text-slate-700">
                            <input
                              type="checkbox"
                              checked={pdfComparedChecked}
                              onChange={(e) => setPdfComparedChecked(e.target.checked)}
                              className="h-3.5 w-3.5 rounded border-slate-300"
                            />
                            <span>Compared with source PDF</span>
                          </label>
                          <button
                            type="button"
                            onClick={() => handleSaveExpectedCount(doc.id)}
                            className="rounded bg-slate-900 px-3 py-1 text-xs font-medium text-white hover:bg-slate-800"
                          >
                            Save Count
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {detail.questions.length > 0 && (
              <div className="mt-5">
                <h3 className="text-sm font-semibold text-slate-900">
                  Bank Question Readiness ({detail.questions.length})
                </h3>
                <div className="mt-2 max-h-60 overflow-y-auto rounded-lg border border-slate-200">
                  <table className="min-w-full divide-y divide-slate-200 text-xs">
                    <thead className="bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-3 py-2 text-left">Q#</th>
                        <th className="px-3 py-2 text-left">Section / Topic</th>
                        <th className="px-3 py-2 text-left">Lifecycle</th>
                        <th className="px-3 py-2 text-left">4-Eyes</th>
                        <th className="px-3 py-2 text-left">Current Key</th>
                        <th className="px-3 py-2 text-left">Mock Eligible</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {detail.questions.map((q) => (
                        <tr key={q.questionId}>
                          <td className="px-3 py-2 font-medium">{q.questionNumber ?? '-'}</td>
                          <td className="px-3 py-2">
                            {q.sectionName}
                            {q.topicLabel ? ` · ${q.topicLabel}` : ''}
                          </td>
                          <td className="px-3 py-2">{q.lifecycleStatus}</td>
                          <td className="px-3 py-2">{q.fourEyesSatisfied ? 'Yes' : 'No'}</td>
                          <td className="px-3 py-2">{q.hasCurrentAnswerKey ? 'Bound' : 'Missing'}</td>
                          <td className="px-3 py-2">{q.isMockEligible ? 'Eligible' : 'Excluded'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>
        )}
      </div>
    </AdminNavShell>
  );
}
