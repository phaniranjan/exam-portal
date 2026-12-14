'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowRight,
  Award,
  CheckCircle2,
  Compass,
  History,
  RefreshCw,
  Target,
  TrendingUp,
} from 'lucide-react';
import { sanitizeUnifiedDetailHref } from '@/lib/unifiedAnalyticsNavigation';
import type {
  StudentLearningPlanPrioritiesDto,
  SubjectLearningPriorityDto,
} from '@/src/application/dto/studentLearningPlan';
import type {
  UnifiedActivityHistoryItemDto,
  UnifiedActivityKind,
  UnifiedProvenanceStatus,
  UnifiedStudentAnalyticsResponseDto,
} from '@/src/application/dto/unifiedStudentAnalytics';

interface DashboardPerformancePanelProps {
  readonly initialUnifiedAnalytics?: UnifiedStudentAnalyticsResponseDto | null;
  readonly initialUnifiedAnalyticsError?: string | null;
  readonly initialLearningPlan?: StudentLearningPlanPrioritiesDto | null;
  readonly initialLearningPlanError?: string | null;
  readonly refreshTrigger?: number;
}

const MAX_RECENT_ACTIVITIES = 5;

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return 'N/A';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'N/A';
  return d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function getActivityKindMeta(kind: UnifiedActivityKind): {
  label: string;
  badgeClass: string;
} {
  switch (kind) {
    case 'GENERATED_MOCK':
      return {
        label: 'Mock Test',
        badgeClass:
          'bg-indigo-100 text-indigo-900 border border-indigo-200 dark:bg-indigo-950/70 dark:text-indigo-200 dark:border-indigo-800',
      };
    case 'HISTORICAL_PAPER':
      return {
        label: 'Official Paper',
        badgeClass:
          'bg-amber-100 text-amber-900 border border-amber-200 dark:bg-amber-950/70 dark:text-amber-200 dark:border-amber-800',
      };
    case 'SUBJECT_PRACTICE':
      return {
        label: 'Subject Practice',
        badgeClass:
          'bg-emerald-100 text-emerald-900 border border-emerald-200 dark:bg-emerald-950/70 dark:text-emerald-200 dark:border-emerald-800',
      };
  }
}

function getProvenanceLabel(status: UnifiedProvenanceStatus): string | null {
  if (status === 'LEGACY_AGGREGATE_ONLY') return 'Legacy Aggregate';
  if (status === 'PARTIAL') return 'Partial Provenance';
  return null;
}

function getPriorityStatusBadge(subject: SubjectLearningPriorityDto): string {
  if (subject.status === 'NEEDS_ATTENTION') {
    return 'bg-amber-100 text-amber-900 border border-amber-300 dark:bg-amber-950/70 dark:text-amber-200 dark:border-amber-800';
  }
  if (subject.status === 'ON_TRACK') {
    return 'bg-emerald-100 text-emerald-900 border border-emerald-300 dark:bg-emerald-950/70 dark:text-emerald-200 dark:border-emerald-800';
  }
  return 'bg-slate-100 text-slate-800 border border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700';
}

export default function DashboardPerformancePanel({
  initialUnifiedAnalytics,
  initialUnifiedAnalyticsError = null,
  initialLearningPlan,
  initialLearningPlanError = null,
  refreshTrigger = 0,
}: DashboardPerformancePanelProps) {
  const [unified, setUnified] = useState<UnifiedStudentAnalyticsResponseDto | null>(
    initialUnifiedAnalytics ?? null
  );
  const [unifiedError, setUnifiedError] = useState<string | null>(initialUnifiedAnalyticsError);
  const [isLoadingUnified, setIsLoadingUnified] = useState<boolean>(
    initialUnifiedAnalytics === undefined && !initialUnifiedAnalyticsError
  );

  const [learningPlan, setLearningPlan] = useState<StudentLearningPlanPrioritiesDto | null>(
    initialLearningPlan ?? null
  );
  const [learningPlanError, setLearningPlanError] = useState<string | null>(
    initialLearningPlanError
  );
  const [isLoadingPlan, setIsLoadingPlan] = useState<boolean>(
    initialLearningPlan === undefined && !initialLearningPlanError
  );

  const unifiedSeqRef = useRef(0);
  const planSeqRef = useRef(0);
  const skipInitialUnifiedRef = useRef(
    initialUnifiedAnalytics !== undefined || Boolean(initialUnifiedAnalyticsError)
  );
  const skipInitialPlanRef = useRef(
    initialLearningPlan !== undefined || Boolean(initialLearningPlanError)
  );
  const prevRefreshTriggerRef = useRef(refreshTrigger);

  const loadUnified = useCallback(async () => {
    const reqId = ++unifiedSeqRef.current;
    setIsLoadingUnified(true);
    setUnifiedError(null);

    try {
      const res = await fetch('/api/student/analytics/unified?limit=5', {
        method: 'GET',
        cache: 'no-store',
      });
      if (reqId !== unifiedSeqRef.current) return;

      if (!res.ok) {
        let msg = 'We could not load unified performance metrics right now.';
        try {
          const errJson = (await res.json()) as { error?: string };
          if (errJson?.error) msg = errJson.error;
        } catch {
          // keep fallback error message
        }
        setUnifiedError(msg);
        return;
      }

      const payload = (await res.json()) as UnifiedStudentAnalyticsResponseDto;
      if (reqId !== unifiedSeqRef.current) return;
      setUnified(payload);
    } catch {
      if (reqId !== unifiedSeqRef.current) return;
      setUnifiedError('Network error while loading unified performance metrics.');
    } finally {
      if (reqId === unifiedSeqRef.current) {
        setIsLoadingUnified(false);
      }
    }
  }, []);

  const loadLearningPlan = useCallback(async () => {
    const reqId = ++planSeqRef.current;
    setIsLoadingPlan(true);
    setLearningPlanError(null);

    try {
      const res = await fetch('/api/student/learning-plan/priorities?examSlug=aissee', {
        method: 'GET',
        cache: 'no-store',
      });
      if (reqId !== planSeqRef.current) return;

      if (!res.ok) {
        let msg = 'We could not load your top learning priority right now.';
        try {
          const errJson = (await res.json()) as { error?: string };
          if (errJson?.error) msg = errJson.error;
        } catch {
          // keep fallback error message
        }
        setLearningPlanError(msg);
        return;
      }

      const payload = (await res.json()) as StudentLearningPlanPrioritiesDto;
      if (reqId !== planSeqRef.current) return;
      setLearningPlan(payload);
    } catch {
      if (reqId !== planSeqRef.current) return;
      setLearningPlanError('Network error while loading your top learning priority.');
    } finally {
      if (reqId === planSeqRef.current) {
        setIsLoadingPlan(false);
      }
    }
  }, []);

  useEffect(() => {
    if (skipInitialUnifiedRef.current) {
      skipInitialUnifiedRef.current = false;
    } else {
      void loadUnified();
    }

    if (skipInitialPlanRef.current) {
      skipInitialPlanRef.current = false;
    } else {
      void loadLearningPlan();
    }
  }, [loadUnified, loadLearningPlan]);

  useEffect(() => {
    if (refreshTrigger > prevRefreshTriggerRef.current) {
      prevRefreshTriggerRef.current = refreshTrigger;
      void loadUnified();
      void loadLearningPlan();
    }
  }, [refreshTrigger, loadUnified, loadLearningPlan]);

  const topPriority = learningPlan?.subjects[0] ?? null;
  const recentActivities: readonly UnifiedActivityHistoryItemDto[] = unified
    ? unified.history.items.slice(0, MAX_RECENT_ACTIVITIES)
    : [];

  return (
    <section
      aria-labelledby="dashboard-performance-overview-heading"
      className="space-y-4"
    >
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center space-x-2">
              <TrendingUp className="w-5 h-5 text-blue-700 dark:text-blue-400" />
              <h2
                id="dashboard-performance-overview-heading"
                className="text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100"
              >
                Performance &amp; Learning Overview
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
              Combined progress from persisted mock evaluations and completed subject practice
              sessions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Link
              href="/analytics"
              className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/70 text-blue-800 dark:text-blue-200 text-xs sm:text-sm font-semibold transition-colors"
            >
              <TrendingUp className="w-4 h-4" />
              <span>Full Analytics</span>
            </Link>
            <Link
              href="/results"
              className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs sm:text-sm font-semibold transition-colors"
            >
              <Award className="w-4 h-4" />
              <span>All Results</span>
            </Link>
            <Link
              href="/learning-plan"
              className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-semibold transition-colors"
            >
              <Compass className="w-4 h-4" />
              <span>Open Learning Plan</span>
            </Link>
          </div>
        </div>

        {/* Unified KPIs */}
        {isLoadingUnified && (
          <div
            role="status"
            aria-label="Loading unified performance metrics"
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
          >
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4 animate-pulse space-y-2"
              >
                <div className="h-3 w-24 rounded bg-slate-200 dark:bg-slate-800" />
                <div className="h-6 w-16 rounded bg-slate-200 dark:bg-slate-800" />
                <div className="h-3 w-32 rounded bg-slate-200 dark:bg-slate-800" />
              </div>
            ))}
          </div>
        )}

        {!isLoadingUnified && unifiedError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-sm text-rose-900 dark:text-rose-200"
          >
            <div className="flex items-center space-x-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{unifiedError}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadUnified()}
              className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold transition-colors shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry Overview</span>
            </button>
          </div>
        )}

        {!isLoadingUnified && !unifiedError && unified && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <article className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-4 space-y-1">
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                Combined Score Avg
              </p>
              <p className="text-2xl font-extrabold text-slate-900 dark:text-slate-100">
                {unified.summary.combinedCompletedCount > 0
                  ? `${unified.summary.averageScorePercentage}%`
                  : '—'}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {unified.summary.combinedCompletedCount} completed ({unified.summary.mockAttemptsCount}{' '}
                mocks, {unified.summary.practiceSessionsCount} practice)
              </p>
            </article>

            <article className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-4 space-y-1">
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                Overall Accuracy
              </p>
              <p className="text-2xl font-extrabold text-slate-900 dark:text-slate-100">
                {unified.summary.combinedCompletedCount > 0
                  ? `${unified.summary.averageAccuracy}%`
                  : '—'}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {unified.summary.totalAnsweredQuestions} answered questions
              </p>
            </article>

            <article className="rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50/70 dark:bg-indigo-950/30 p-4 space-y-1">
              <p className="text-xs font-semibold text-indigo-900 dark:text-indigo-200">
                Mock &amp; Paper Avg
              </p>
              <p className="text-2xl font-extrabold text-indigo-950 dark:text-indigo-100">
                {unified.summary.mock.completedCount > 0
                  ? `${unified.summary.mock.averageScorePercentage}%`
                  : '—'}
              </p>
              <p className="text-xs text-indigo-800 dark:text-indigo-300">
                {unified.summary.mock.completedCount} completed
                {unified.summary.mock.bestPercentage !== null
                  ? ` • Best ${unified.summary.mock.bestPercentage}%`
                  : ''}
              </p>
            </article>

            <article className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 space-y-1">
              <p className="text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                Subject Practice Avg
              </p>
              <p className="text-2xl font-extrabold text-emerald-950 dark:text-emerald-100">
                {unified.summary.practice.completedCount > 0
                  ? `${unified.summary.practice.averageScorePercentage}%`
                  : '—'}
              </p>
              <p className="text-xs text-emerald-800 dark:text-emerald-300">
                {unified.summary.practice.completedCount} sessions
                {unified.summary.practice.completedCount > 0
                  ? ` • ${unified.summary.practice.accuracy}% accuracy`
                  : ''}
              </p>
            </article>
          </div>
        )}

        {/* Two-column lower row: Top Learning Priority + Recent Activities */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-1">
          {/* Top Learning Priority Spotlight */}
          <div className="lg:col-span-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 sm:p-5 flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center space-x-2">
                  <Target className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    Top Learning Priority
                  </h3>
                </div>
                {topPriority && (
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${getPriorityStatusBadge(
                      topPriority
                    )}`}
                  >
                    {topPriority.recommendationLabel}
                  </span>
                )}
              </div>

              {isLoadingPlan && (
                <p className="text-xs text-slate-600 dark:text-slate-400 animate-pulse">
                  Loading top learning priority...
                </p>
              )}

              {!isLoadingPlan && learningPlanError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 p-3 text-xs text-rose-900 dark:text-rose-200 space-y-2"
                >
                  <p>{learningPlanError}</p>
                  <button
                    type="button"
                    onClick={() => void loadLearningPlan()}
                    className="inline-flex items-center space-x-1 font-semibold underline hover:no-underline"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Retry Priority</span>
                  </button>
                </div>
              )}

              {!isLoadingPlan && !learningPlanError && topPriority && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-extrabold text-slate-900 dark:text-slate-100">
                      {topPriority.subjectName}
                    </span>
                    <span className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                      • {topPriority.availability.freshQuestionsCount} fresh questions
                    </span>
                  </div>
                  <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                    {topPriority.reason}
                  </p>
                  {topPriority.hasBaseline && topPriority.evidence && (
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      Baseline: {topPriority.evidence.accuracyPercentage}% accuracy •{' '}
                      {topPriority.evidence.completedAttempts}{' '}
                      {topPriority.evidence.completedAttempts === 1 ? 'attempt' : 'attempts'}
                    </p>
                  )}
                </div>
              )}

              {!isLoadingPlan && !learningPlanError && !topPriority && (
                <div className="flex items-start space-x-2 text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <p>
                    Open your Learning Plan to explore subject priorities and start targeted practice.
                  </p>
                </div>
              )}
            </div>

            <div className="pt-1">
              <Link
                href="/learning-plan"
                className="inline-flex items-center justify-center space-x-1.5 w-full sm:w-auto px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-white text-white dark:text-slate-900 text-xs sm:text-sm font-semibold transition-colors"
              >
                <span>Go to Learning Plan</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
          </div>

          {/* Recent Completed Activities (3-5 items) */}
          <div className="lg:col-span-7 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center space-x-2">
                <History className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  Recent Completed Activities
                </h3>
              </div>
              {unified && recentActivities.length > 0 && (
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Latest {recentActivities.length}
                </span>
              )}
            </div>

            {isLoadingUnified && (
              <p className="text-xs text-slate-600 dark:text-slate-400 animate-pulse">
                Loading recent activity...
              </p>
            )}

            {!isLoadingUnified && !unifiedError && recentActivities.length === 0 && (
              <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-5 text-center space-y-1.5">
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  No completed mocks or practice sessions yet
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Start an available examination below or visit your Learning Plan to see your
                  recent results here.
                </p>
              </div>
            )}

            {!isLoadingUnified && !unifiedError && recentActivities.length > 0 && (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {recentActivities.map((item) => {
                  const meta = getActivityKindMeta(item.activityKind);
                  const provenanceLabel = getProvenanceLabel(item.provenanceStatus);
                  const safeHref = sanitizeUnifiedDetailHref(item.detailHref);

                  return (
                    <li
                      key={`${item.activityKind}:${item.id}`}
                      className="py-3 first:pt-1 last:pb-1 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${meta.badgeClass}`}
                          >
                            {meta.label}
                          </span>
                          {provenanceLabel && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700">
                              {provenanceLabel}
                            </span>
                          )}
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            {formatShortDate(item.evaluatedAt)}
                          </span>
                        </div>
                        <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {item.title}
                        </p>
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                        <div className="text-left sm:text-right">
                          <p className="text-sm font-extrabold text-slate-900 dark:text-slate-100">
                            {item.percentage}%
                          </p>
                          <p className="text-xs text-slate-600 dark:text-slate-400">
                            {item.totalScore}/{item.maxScore} • {item.accuracy}% acc
                          </p>
                        </div>

                        {safeHref && (
                          <Link
                            href={safeHref}
                            className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/70 text-blue-800 dark:text-blue-200 text-xs font-semibold transition-colors"
                          >
                            <span>Review</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </Link>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
