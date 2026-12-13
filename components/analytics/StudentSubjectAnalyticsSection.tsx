'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  RefreshCw,
  TrendingUp,
} from 'lucide-react';
import type {
  StudentSubjectAnalyticsDto,
  StudentSubjectPerformanceDto,
} from '@/src/application/dto/studentSubjectAnalytics';

interface StudentSubjectAnalyticsSectionProps {
  readonly initialAnalytics?: StudentSubjectAnalyticsDto | null;
  readonly initialError?: string | null;
}

function formatShortDate(iso: string | null): string {
  if (!iso) return 'N/A';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'N/A';
  return d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function getStatusBadge(subj: StudentSubjectPerformanceDto): {
  label: string;
  className: string;
} {
  if (subj.weakSubjectStatus === 'needs_improvement') {
    return {
      label: 'Needs Improvement',
      className:
        'bg-amber-100 text-amber-900 border border-amber-300 dark:bg-amber-950/70 dark:text-amber-200 dark:border-amber-800',
    };
  }
  if (subj.weakSubjectStatus === 'on_track') {
    return {
      label: 'On Track',
      className:
        'bg-emerald-100 text-emerald-900 border border-emerald-300 dark:bg-emerald-950/70 dark:text-emerald-200 dark:border-emerald-800',
    };
  }
  return {
    label: 'Insufficient Data',
    className:
      'bg-slate-100 text-slate-700 border border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  };
}

export default function StudentSubjectAnalyticsSection({
  initialAnalytics,
  initialError = null,
}: StudentSubjectAnalyticsSectionProps) {
  const [analytics, setAnalytics] = useState<StudentSubjectAnalyticsDto | null>(
    initialAnalytics ?? null
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(initialError);
  const [isLoading, setIsLoading] = useState<boolean>(
    initialAnalytics === undefined && !initialError
  );

  const [examFilter, setExamFilter] = useState<string>(
    initialAnalytics?.filters.examSlug ?? ''
  );
  const [fromDate, setFromDate] = useState<string>(
    initialAnalytics?.filters.fromDate?.slice(0, 10) ?? ''
  );
  const [toDate, setToDate] = useState<string>(
    initialAnalytics?.filters.toDate?.slice(0, 10) ?? ''
  );
  const [selectedTrendSubjectId, setSelectedTrendSubjectId] = useState<string>('all');

  const requestSeqRef = useRef(0);
  const didSkipInitialFetchRef = useRef(initialAnalytics !== undefined || Boolean(initialError));

  const loadAnalytics = useCallback(
    async (params: { examSlug: string; fromDate: string; toDate: string }) => {
      const requestId = ++requestSeqRef.current;
      setIsLoading(true);
      setErrorMessage(null);

      try {
        const sp = new URLSearchParams();
        if (params.examSlug) sp.set('examSlug', params.examSlug);
        if (params.fromDate) sp.set('fromDate', params.fromDate);
        if (params.toDate) sp.set('toDate', params.toDate);
        const query = sp.toString();
        const url = query
          ? `/api/student/analytics/subjects?${query}`
          : '/api/student/analytics/subjects';

        const res = await fetch(url, {
          method: 'GET',
          cache: 'no-store',
        });

        if (requestId !== requestSeqRef.current) return;

        if (!res.ok) {
          let serverMsg = 'Unable to load subject-wise analytics right now.';
          try {
            const errJson = (await res.json()) as { error?: string };
            if (errJson?.error) serverMsg = errJson.error;
          } catch {
            // keep default error text
          }
          setErrorMessage(serverMsg);
          return;
        }

        const payload = (await res.json()) as StudentSubjectAnalyticsDto;
        if (requestId !== requestSeqRef.current) return;
        setAnalytics(payload);
      } catch {
        if (requestId !== requestSeqRef.current) return;
        setErrorMessage('Network error while loading subject-wise analytics. Please try again.');
      } finally {
        if (requestId === requestSeqRef.current) {
          setIsLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (didSkipInitialFetchRef.current) {
      didSkipInitialFetchRef.current = false;
      return;
    }

    let cancelled = false;
    void (async () => {
      if (!cancelled) {
        await loadAnalytics({ examSlug: examFilter, fromDate, toDate });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [examFilter, fromDate, toDate, loadAnalytics]);

  const hasActiveFilters = Boolean(examFilter || fromDate || toDate);

  const visibleTrendPoints = useMemo(() => {
    if (!analytics) return [];
    return analytics.trend
      .map((pt) => ({
        ...pt,
        subjects:
          selectedTrendSubjectId === 'all'
            ? pt.subjects
            : pt.subjects.filter((s) => s.subjectId === selectedTrendSubjectId),
      }))
      .filter((pt) => pt.subjects.length > 0);
  }, [analytics, selectedTrendSubjectId]);

  return (
    <section
      id="subject-analytics"
      aria-labelledby="subject-analytics-heading"
      className="space-y-5"
    >
      {/* Header & Filter Controls */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <div className="flex items-center space-x-2">
              <BarChart3 className="w-5 h-5 text-blue-700 dark:text-blue-400" />
              <h2
                id="subject-analytics-heading"
                className="text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100"
              >
                Subject-wise Performance
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-1">
              Subject cards and focus areas summarize all filtered completed evaluations. Accuracy
              excludes skipped questions (correct ÷ attempted), while Average Score uses total
              available marks.
            </p>
          </div>

          {analytics && (
            <span className="inline-flex items-center self-start px-3 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold">
              All filtered attempts summarized: {analytics.totalCompletedAttempts}{' '}
              {analytics.totalCompletedAttempts === 1 ? 'completed test' : 'completed tests'}
            </span>
          )}
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="space-y-1">
            <label
              htmlFor="subject-analytics-exam"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Exam Filter
            </label>
            <select
              id="subject-analytics-exam"
              value={examFilter}
              onChange={(e) => {
                didSkipInitialFetchRef.current = false;
                setExamFilter(e.target.value);
              }}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="">All Exams</option>
              <option value="aissee">AISSEE</option>
              <option value="jnvst">JNVST</option>
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="subject-analytics-from"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              From Date
            </label>
            <input
              id="subject-analytics-from"
              type="date"
              value={fromDate}
              onChange={(e) => {
                didSkipInitialFetchRef.current = false;
                setFromDate(e.target.value);
              }}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="subject-analytics-to"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              To Date
            </label>
            <input
              id="subject-analytics-to"
              type="date"
              value={toDate}
              onChange={(e) => {
                didSkipInitialFetchRef.current = false;
                setToDate(e.target.value);
              }}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div className="flex items-end gap-2">
            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  didSkipInitialFetchRef.current = false;
                  setExamFilter('');
                  setFromDate('');
                  setToDate('');
                }}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-sm font-semibold transition-colors"
              >
                Reset Analytics Filters
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Loading Indicator */}
      {isLoading && (
        <div
          role="status"
          aria-live="polite"
          className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 flex items-center justify-center space-x-3 text-sm text-slate-600 dark:text-slate-400"
        >
          <RefreshCw className="w-4 h-4 animate-spin text-blue-600" />
          <span>Loading subject-wise analytics...</span>
        </div>
      )}

      {/* Error State */}
      {!isLoading && errorMessage && (
        <div
          role="alert"
          className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-sm text-rose-900 dark:text-rose-200"
        >
          <div className="flex items-center space-x-2.5">
            <AlertCircle className="w-5 h-5 shrink-0" />
            <span>{errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadAnalytics({ examSlug: examFilter, fromDate, toDate })}
            className="inline-flex items-center justify-center px-4 py-2 rounded-xl bg-rose-700 hover:bg-rose-800 text-white font-semibold text-xs sm:text-sm transition-colors shrink-0"
          >
            Retry Analytics
          </button>
        </div>
      )}

      {/* Empty State */}
      {!isLoading && !errorMessage && analytics && analytics.subjects.length === 0 && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center space-y-3">
          <BarChart3 className="w-9 h-9 text-slate-400 mx-auto" />
          <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
            No completed assessments yet
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
            {hasActiveFilters
              ? 'No completed subject evaluations match the selected filters.'
              : 'Complete a mock test to view your subject-wise accuracy, marks, weak areas, and progress trends.'}
          </p>
          {!hasActiveFilters && (
            <Link
              href="/mocks"
              className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold transition-colors"
            >
              Explore Mock Tests
            </Link>
          )}
        </div>
      )}

      {/* Weak Subjects Callout */}
      {!isLoading && !errorMessage && analytics && analytics.weakSubjects.length > 0 && (
        <div
          role="region"
          aria-label="Subjects needing improvement"
          className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-5 space-y-2"
        >
          <div className="flex items-center space-x-2 text-amber-900 dark:text-amber-200 font-bold text-sm">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Focus Areas Detected ({analytics.weakSubjects.length})</span>
          </div>
          <p className="text-xs text-amber-800 dark:text-amber-300">
            Identified deterministically for subjects with at least{' '}
            {analytics.thresholds.minCompletedAttempts} completed tests and{' '}
            {analytics.thresholds.minAnsweredQuestions} answered questions where accuracy is below{' '}
            {analytics.thresholds.accuracyThreshold}% or average score is below{' '}
            {analytics.thresholds.scorePercentageThreshold}%.
          </p>
          <ul className="space-y-1 text-xs sm:text-sm text-amber-950 dark:text-amber-100">
            {analytics.weakSubjects.map((weak) => (
              <li key={weak.subjectId} className="font-medium">
                <span className="font-bold">{weak.subjectName}:</span> {weak.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Subject Performance Cards */}
      {!isLoading && !errorMessage && analytics && analytics.subjects.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {analytics.subjects.map((subj) => {
            const badge = getStatusBadge(subj);
            const accWidth = Math.max(0, Math.min(100, subj.accuracyPercentage));
            const scoreWidth = Math.max(0, Math.min(100, subj.averageScorePercentage));

            return (
              <article
                key={subj.subjectId}
                aria-label={`${subj.subjectName} performance`}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs p-5 space-y-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                      {subj.subjectName}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {subj.completedAttemptsCount}{' '}
                      {subj.completedAttemptsCount === 1 ? 'attempt' : 'attempts'} •{' '}
                      {subj.totalQuestions} questions
                    </p>
                    {subj.subjectId === 'legacy:unattributed' && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        Historical items without a pinned question version; curriculum subject is not
                        asserted.
                      </p>
                    )}
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-full text-xs font-bold shrink-0 ${badge.className}`}
                  >
                    {badge.label}
                  </span>
                </div>

                {/* Progress Bars */}
                <div className="space-y-2.5">
                  <div>
                    <div className="flex items-center justify-between text-xs font-semibold mb-1">
                      <span
                        className="text-slate-700 dark:text-slate-300"
                        title="Calculated as correct answers divided by attempted questions; skipped/unanswered questions are excluded from accuracy."
                      >
                        Accuracy (excludes skipped)
                      </span>
                      <span className="text-slate-900 dark:text-slate-100">
                        {subj.accuracyPercentage}%
                      </span>
                    </div>
                    <div className="h-2.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        role="progressbar"
                        aria-label={`${subj.subjectName} accuracy percentage`}
                        aria-valuenow={subj.accuracyPercentage}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        className={`h-full rounded-full ${
                          subj.isWeak ? 'bg-amber-600' : 'bg-emerald-600'
                        }`}
                        style={{ width: `${accWidth}%` }}
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-xs font-semibold mb-1">
                      <span className="text-slate-700 dark:text-slate-300">Average Score</span>
                      <span className="text-slate-900 dark:text-slate-100">
                        {subj.averageScorePercentage}% ({subj.marksObtained} /{' '}
                        {subj.totalMarksAvailable})
                      </span>
                    </div>
                    <div className="h-2.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        role="progressbar"
                        aria-label={`${subj.subjectName} average score percentage`}
                        aria-valuenow={subj.averageScorePercentage}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        className="h-full rounded-full bg-blue-600"
                        style={{ width: `${scoreWidth}%` }}
                      />
                    </div>
                  </div>
                </div>

                {/* Counts */}
                <div className="grid grid-cols-3 gap-2 text-center text-xs">
                  <div className="p-2 rounded-lg bg-emerald-50 dark:bg-emerald-950/30">
                    <div className="font-bold text-emerald-800 dark:text-emerald-300">
                      {subj.correctCount}
                    </div>
                    <div className="text-slate-600 dark:text-slate-400">Correct</div>
                  </div>
                  <div className="p-2 rounded-lg bg-rose-50 dark:bg-rose-950/30">
                    <div className="font-bold text-rose-800 dark:text-rose-300">
                      {subj.incorrectCount}
                    </div>
                    <div className="text-slate-600 dark:text-slate-400">Incorrect</div>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-100 dark:bg-slate-800">
                    <div className="font-bold text-slate-800 dark:text-slate-200">
                      {subj.unansweredCount}
                    </div>
                    <div className="text-slate-600 dark:text-slate-400">Skipped</div>
                  </div>
                </div>

                {/* Latest vs Best */}
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-600 dark:text-slate-400">
                  {subj.latestPerformance && (
                    <div className="flex items-center space-x-1.5">
                      <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      <span className="truncate">
                        Latest: <strong className="text-slate-900 dark:text-slate-100">{subj.latestPerformance.accuracyPercentage}%</strong> ({subj.latestPerformance.marksObtained}/{subj.latestPerformance.totalMarksAvailable})
                      </span>
                    </div>
                  )}
                  {subj.bestPerformance && (
                    <div className="flex items-center space-x-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span className="truncate">
                        Best: <strong className="text-slate-900 dark:text-slate-100">{subj.bestPerformance.scorePercentage}%</strong> ({subj.bestPerformance.marksObtained}/{subj.bestPerformance.totalMarksAvailable})
                      </span>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Chronological Subject Trend Visualization */}
      {!isLoading && !errorMessage && analytics && analytics.trend.length > 0 && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <div className="flex items-center space-x-2">
                <TrendingUp className="w-5 h-5 text-blue-700 dark:text-blue-400" />
                <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100">
                  Recent Subject Performance Trend
                </h3>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                Recent attempts shown: {analytics.trend.length} of{' '}
                {analytics.totalCompletedAttempts} filtered completed{' '}
                {analytics.totalCompletedAttempts === 1 ? 'attempt' : 'attempts'} (latest{' '}
                {analytics.filters.trendLimit} max with evaluated items).
              </p>
            </div>

            <div className="flex items-center gap-2">
              <label
                htmlFor="trend-subject-filter"
                className="text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Trend Subject
              </label>
              <select
                id="trend-subject-filter"
                value={selectedTrendSubjectId}
                onChange={(e) => setSelectedTrendSubjectId(e.target.value)}
                className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="all">All Subjects</option>
                {analytics.subjects.map((s) => (
                  <option key={s.subjectId} value={s.subjectId}>
                    {s.subjectName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div
            role="list"
            aria-label="Chronological subject performance trend"
            className="space-y-3"
          >
            {visibleTrendPoints.map((point) => (
              <div
                key={point.attemptId}
                role="listitem"
                className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm">
                  <Link
                    href={`/results/${point.attemptId}`}
                    className="font-bold text-blue-700 dark:text-blue-400 hover:underline"
                  >
                    {point.paperTitle}
                  </Link>
                  <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                    {formatShortDate(point.completedAt)}
                  </span>
                </div>

                <div className="space-y-2">
                  {point.subjects.map((item) => {
                    const width = Math.max(0, Math.min(100, item.accuracyPercentage));
                    return (
                      <div key={item.subjectId} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            {item.subjectName}
                          </span>
                          <span className="text-slate-700 dark:text-slate-300">
                            {item.marksObtained}/{item.totalMarksAvailable} marks •{' '}
                            {item.accuracyPercentage}% accuracy
                          </span>
                        </div>
                        <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-blue-600"
                            style={{ width: `${width}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
