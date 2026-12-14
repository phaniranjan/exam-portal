'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  ArrowRight,
  Award,
  BarChart3,
  Clock,
  Compass,
  GraduationCap,
  History,
  LayoutDashboard,
  LogOut,
  Minus,
  RefreshCw,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  beginUnifiedFilterTransition,
  canStartUnifiedPagination,
  resolveUnifiedFailureTransition,
  resolveUnifiedSuccessTransition,
} from '@/lib/unifiedAnalyticsClientState';
import { sanitizeUnifiedDetailHref } from '@/lib/unifiedAnalyticsNavigation';
import { formatDurationTimer, formatTargetClassLabel } from '@/lib/utils';
import type {
  UnifiedActivityKind,
  UnifiedActivitySourceFilter,
  UnifiedProvenanceStatus,
  UnifiedStudentAnalyticsResponseDto,
  UnifiedTrendDirection,
} from '@/src/application/dto/unifiedStudentAnalytics';

export interface UnifiedAnalyticsErrorState {
  readonly kind: 'session_expired' | 'forbidden' | 'unavailable' | 'network';
  readonly message: string;
}

interface StudentUnifiedAnalyticsClientProps {
  readonly initialAnalytics: UnifiedStudentAnalyticsResponseDto | null;
  readonly initialError?: UnifiedAnalyticsErrorState | null;
}

interface SubjectFilterOption {
  readonly id: string;
  readonly name: string;
}

interface UnifiedQueryFilters {
  readonly activityKind: UnifiedActivitySourceFilter;
  readonly examSlug: string;
  readonly subjectId: string;
  readonly fromDate: string;
  readonly toDate: string;
}

const SOURCE_FILTER_OPTIONS: readonly {
  readonly value: UnifiedActivitySourceFilter;
  readonly label: string;
}[] = [
  { value: 'ALL', label: 'All Activities' },
  { value: 'MOCK_ONLY', label: 'Mocks & Papers' },
  { value: 'PRACTICE_ONLY', label: 'Subject Practice' },
];

const EXAM_FILTER_OPTIONS = [
  { value: '', label: 'All Exams' },
  { value: 'aissee', label: 'AISSEE' },
  { value: 'jnvst', label: 'JNVST' },
] as const;

function formatShortDateTime(iso: string | null | undefined): string {
  if (!iso) return 'N/A';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'N/A';
  return d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function getActivityMeta(kind: UnifiedActivityKind): {
  label: string;
  badgeClass: string;
  ctaLabel: string;
} {
  switch (kind) {
    case 'GENERATED_MOCK':
      return {
        label: 'Mock Test',
        badgeClass:
          'bg-indigo-100 text-indigo-900 border border-indigo-200 dark:bg-indigo-950/70 dark:text-indigo-200 dark:border-indigo-800',
        ctaLabel: 'Review Result',
      };
    case 'HISTORICAL_PAPER':
      return {
        label: 'Official Paper',
        badgeClass:
          'bg-amber-100 text-amber-900 border border-amber-200 dark:bg-amber-950/70 dark:text-amber-200 dark:border-amber-800',
        ctaLabel: 'Review Result',
      };
    case 'SUBJECT_PRACTICE':
      return {
        label: 'Subject Practice',
        badgeClass:
          'bg-emerald-100 text-emerald-900 border border-emerald-200 dark:bg-emerald-950/70 dark:text-emerald-200 dark:border-emerald-800',
        ctaLabel: 'Review Practice',
      };
  }
}

function getProvenanceLabel(status: UnifiedProvenanceStatus): string | null {
  if (status === 'LEGACY_AGGREGATE_ONLY') return 'Legacy Aggregate';
  if (status === 'PARTIAL') return 'Partial Provenance';
  return null;
}

function getTrendBadgeMeta(trend: UnifiedTrendDirection): {
  label: string;
  badgeClass: string;
  Icon: typeof TrendingUp;
} {
  switch (trend) {
    case 'IMPROVING':
      return {
        label: 'Improving',
        badgeClass:
          'bg-emerald-100 text-emerald-900 border border-emerald-300 dark:bg-emerald-950/70 dark:text-emerald-200 dark:border-emerald-800',
        Icon: TrendingUp,
      };
    case 'DECLINING':
      return {
        label: 'Declining',
        badgeClass:
          'bg-amber-100 text-amber-900 border border-amber-300 dark:bg-amber-950/70 dark:text-amber-200 dark:border-amber-800',
        Icon: TrendingDown,
      };
    case 'STEADY':
      return {
        label: 'Steady',
        badgeClass:
          'bg-blue-100 text-blue-900 border border-blue-300 dark:bg-blue-950/70 dark:text-blue-200 dark:border-blue-800',
        Icon: Minus,
      };
    default:
      return {
        label: 'Insufficient Data',
        badgeClass:
          'bg-slate-100 text-slate-800 border border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700',
        Icon: BarChart3,
      };
  }
}

function buildUnifiedQueryUrl(filters: UnifiedQueryFilters, cursor?: string | null): string {
  const sp = new URLSearchParams();
  if (filters.activityKind && filters.activityKind !== 'ALL') {
    sp.set('activityKind', filters.activityKind);
  }
  if (filters.examSlug) sp.set('examSlug', filters.examSlug);
  if (filters.subjectId) sp.set('subjectId', filters.subjectId);
  if (filters.fromDate) sp.set('fromDate', filters.fromDate);
  if (filters.toDate) sp.set('toDate', filters.toDate);
  sp.set('limit', '20');
  if (cursor) sp.set('cursor', cursor);
  const query = sp.toString();
  return query ? `/api/student/analytics/unified?${query}` : '/api/student/analytics/unified';
}

export default function StudentUnifiedAnalyticsClient({
  initialAnalytics,
  initialError = null,
}: StudentUnifiedAnalyticsClientProps) {
  const router = useRouter();
  const [analytics, setAnalytics] = useState<UnifiedStudentAnalyticsResponseDto | null>(
    initialAnalytics
  );
  const [errorState, setErrorState] = useState<UnifiedAnalyticsErrorState | null>(initialError);
  const [filters, setFilters] = useState<UnifiedQueryFilters>({
    activityKind: initialAnalytics?.filters.activityKind ?? 'ALL',
    examSlug: initialAnalytics?.filters.examSlug ?? '',
    subjectId: initialAnalytics?.filters.subjectId ?? '',
    fromDate: initialAnalytics?.filters.fromDate?.slice(0, 10) ?? '',
    toDate: initialAnalytics?.filters.toDate?.slice(0, 10) ?? '',
  });
  const [knownSubjects, setKnownSubjects] = useState<readonly SubjectFilterOption[]>(() =>
    (initialAnalytics?.subjectTrends ?? []).map((s) => ({
      id: s.subjectId,
      name: s.subjectName,
    }))
  );
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);

  const requestSeqRef = useRef(0);
  const activeRequestSeqRef = useRef<number | null>(null);

  const mergeKnownSubjects = useCallback(
    (payload: UnifiedStudentAnalyticsResponseDto) => {
      setKnownSubjects((prev) => {
        const map = new Map<string, string>();
        for (const item of prev) {
          map.set(item.id, item.name);
        }
        for (const subj of payload.subjectTrends) {
          map.set(subj.subjectId, subj.subjectName);
        }
        return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
      });
    },
    []
  );

  const fetchAnalytics = useCallback(
    async (nextFilters: UnifiedQueryFilters, appendCursor?: string | null) => {
      const reqId = ++requestSeqRef.current;
      activeRequestSeqRef.current = reqId;
      const isPagination = Boolean(appendCursor);
      if (isPagination) {
        setIsLoadingMore(true);
      } else {
        setIsLoading(true);
      }
      setErrorState(null);

      try {
        const res = await fetch(buildUnifiedQueryUrl(nextFilters, appendCursor), {
          method: 'GET',
          cache: 'no-store',
        });

        if (reqId !== requestSeqRef.current) return;

        if (res.status === 401) {
          setAnalytics(null);
          setErrorState({
            kind: 'session_expired',
            message:
              'Your study session has ended. Please sign in again with your username and PIN.',
          });
          return;
        }

        if (res.status === 403) {
          setAnalytics(null);
          setErrorState({
            kind: 'forbidden',
            message:
              'Your student account access is currently paused. Ask your parent or guardian to review consent and account status.',
          });
          return;
        }

        if (!res.ok) {
          let errMsg = 'We could not load unified analytics right now. Please try again.';
          try {
            const errJson = (await res.json()) as { error?: string };
            if (errJson?.error) errMsg = errJson.error;
          } catch {
            // preserve default fallback
          }
          setAnalytics(
            (prev) =>
              resolveUnifiedFailureTransition({
                currentAnalytics: prev,
                isPagination,
                requestSeq: reqId,
                latestSeq: requestSeqRef.current,
              }).analytics
          );
          setErrorState({
            kind: 'unavailable',
            message: errMsg,
          });
          return;
        }

        const payload = (await res.json()) as UnifiedStudentAnalyticsResponseDto;
        if (reqId !== requestSeqRef.current) return;

        mergeKnownSubjects(payload);

        setAnalytics(
          (prev) =>
            resolveUnifiedSuccessTransition({
              currentAnalytics: prev,
              incomingPayload: payload,
              isPagination,
              requestSeq: reqId,
              latestSeq: requestSeqRef.current,
            }).analytics
        );
      } catch {
        if (reqId !== requestSeqRef.current) return;
        setAnalytics(
          (prev) =>
            resolveUnifiedFailureTransition({
              currentAnalytics: prev,
              isPagination,
              requestSeq: reqId,
              latestSeq: requestSeqRef.current,
            }).analytics
        );
        setErrorState({
          kind: 'network',
          message:
            'We could not reach the exam server. Check your internet connection and try again.',
        });
      } finally {
        if (reqId === requestSeqRef.current) {
          activeRequestSeqRef.current = null;
          setIsLoading(false);
          setIsLoadingMore(false);
        }
      }
    },
    [mergeKnownSubjects]
  );

  const handleFilterChange = (partial: Partial<UnifiedQueryFilters>) => {
    const nextFilters: UnifiedQueryFilters = {
      ...filters,
      ...partial,
    };
    setFilters(nextFilters);
    setAnalytics((prev) => beginUnifiedFilterTransition(prev));
    void fetchAnalytics(nextFilters, null);
  };

  const handleResetFilters = () => {
    const clean: UnifiedQueryFilters = {
      activityKind: 'ALL',
      examSlug: '',
      subjectId: '',
      fromDate: '',
      toDate: '',
    };
    setFilters(clean);
    setAnalytics((prev) => beginUnifiedFilterTransition(prev));
    void fetchAnalytics(clean, null);
  };

  const handleLoadMore = () => {
    const nextCursor = analytics?.history.nextCursor;
    if (
      !canStartUnifiedPagination({
        nextCursor,
        isLoading,
        isLoadingMore,
        hasActiveInFlightRequest: activeRequestSeqRef.current !== null,
      })
    ) {
      return;
    }
    void fetchAnalytics(filters, nextCursor);
  };

  const handleLogout = async () => {
    setIsSigningOut(true);
    try {
      await fetch('/api/auth/student/logout', { method: 'POST' });
    } catch {
      // Redirect cleanly even if network fails
    } finally {
      setIsSigningOut(false);
      router.push('/login?signedOut=1');
      router.refresh();
    }
  };

  const hasActiveFilters = useMemo(
    () =>
      filters.activityKind !== 'ALL' ||
      Boolean(filters.examSlug || filters.subjectId || filters.fromDate || filters.toDate),
    [filters]
  );

  if (errorState && !analytics) {
    const isAuthPaused = errorState.kind === 'forbidden';
    const isExpired = errorState.kind === 'session_expired';

    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
        <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
            <Link href="/dashboard" className="flex items-center space-x-2.5">
              <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-xs">
                <GraduationCap className="w-5 h-5" />
              </div>
              <span className="font-extrabold text-slate-900 dark:text-slate-100 text-lg">
                ExamPortal
              </span>
            </Link>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-4">
          <div
            role="alert"
            className="max-w-md w-full bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-6 sm:p-8 text-center space-y-4"
          >
            <div
              className={`w-12 h-12 rounded-2xl mx-auto flex items-center justify-center ${
                isAuthPaused
                  ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300'
                  : 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
              }`}
            >
              {isAuthPaused ? (
                <ShieldAlert className="w-6 h-6" />
              ) : (
                <AlertCircle className="w-6 h-6" />
              )}
            </div>

            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              {isExpired
                ? 'Please Sign In Again'
                : isAuthPaused
                  ? 'Account Access Paused'
                  : 'Analytics Unavailable'}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {errorState.message}
            </p>

            <div className="pt-2 flex flex-col sm:flex-row gap-3 justify-center">
              {isExpired ? (
                <Link
                  href="/login"
                  className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors"
                >
                  Sign In Again
                </Link>
              ) : !isAuthPaused ? (
                <>
                  <button
                    type="button"
                    onClick={() => void fetchAnalytics(filters, null)}
                    disabled={isLoading}
                    className="inline-flex items-center justify-center space-x-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors"
                  >
                    <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
                    <span>{isLoading ? 'Checking...' : 'Try Again'}</span>
                  </button>
                  {hasActiveFilters && (
                    <button
                      type="button"
                      onClick={handleResetFilters}
                      disabled={isLoading}
                      className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60 text-sm font-semibold transition-colors"
                    >
                      Reset Filters
                    </button>
                  )}
                </>
              ) : null}

              <Link
                href="/dashboard"
                className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-semibold transition-colors"
              >
                Back to Dashboard
              </Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  if (!analytics) {
    return null;
  }

  const { profile, summary, history, subjectTrends, trendConfig, populationScope } = analytics;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
      {/* Header Navigation */}
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center space-x-3">
            <Link
              href="/dashboard"
              className="flex items-center space-x-2.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded-lg"
            >
              <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-xs">
                <GraduationCap className="w-6 h-6" />
              </div>
              <div>
                <span className="font-extrabold text-slate-900 dark:text-slate-100 text-lg tracking-tight block leading-none">
                  ExamPortal
                </span>
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Unified Analytics
                </span>
              </div>
            </Link>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <Link
              href="/dashboard"
              className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-semibold transition-colors"
            >
              <LayoutDashboard className="w-4 h-4" />
              <span>Dashboard</span>
            </Link>

            <Link
              href="/learning-plan"
              className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/70 text-emerald-800 dark:text-emerald-200 text-xs sm:text-sm font-semibold transition-colors"
            >
              <Compass className="w-4 h-4" />
              <span>Learning Plan</span>
            </Link>

            <Link
              href="/results"
              className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/70 text-blue-700 dark:text-blue-200 text-xs sm:text-sm font-semibold transition-colors"
            >
              <Award className="w-4 h-4" />
              <span>Results</span>
            </Link>

            <button
              type="button"
              onClick={() => void handleLogout()}
              disabled={isSigningOut}
              className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-white text-white dark:text-slate-900 text-xs sm:text-sm font-semibold transition-colors disabled:opacity-60"
            >
              <LogOut className="w-4 h-4" />
              <span>{isSigningOut ? 'Signing Out...' : 'Sign Out'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-10 space-y-8">
        {errorState && (
          <div
            role="alert"
            className="rounded-2xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 px-4 py-3 text-sm text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3"
          >
            <span>{errorState.message}</span>
            <button
              type="button"
              onClick={() => void fetchAnalytics(filters, null)}
              className="shrink-0 font-semibold underline hover:no-underline"
            >
              Try Again
            </button>
          </div>
        )}

        {/* Title & Population Scope Banner */}
        <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="space-y-1">
              <p className="text-xs font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
                {profile.displayName} • {formatTargetClassLabel(profile.targetClass)}
              </p>
              <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-slate-100">
                Unified Performance Analytics
              </h1>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                Complete history and subject progression across formal mock tests, official historical
                papers, and subject-focused practice sessions.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void fetchAnalytics(filters, null)}
              disabled={isLoading}
              className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs sm:text-sm font-semibold transition-colors disabled:opacity-60 shrink-0"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
              <span>{isLoading ? 'Updating...' : 'Refresh Analytics'}</span>
            </button>
          </div>

          <p className="text-xs text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2.5 leading-relaxed">
            {populationScope.practiceKpisFilteredBySubject
              ? 'Subject filter active: subject practice KPIs and subject trends reflect the chosen subject, while full-paper mock KPIs retain complete multi-subject exam totals.'
              : 'Persisted evaluations are shown without recalculating historical scores. Full-paper mocks keep full multi-subject totals alongside subject-focused practice totals.'}
          </p>

          {/* Summary KPI Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <article className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-4 space-y-1">
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                Combined Score Avg
              </p>
              <p className="text-2xl font-extrabold text-slate-900 dark:text-slate-100">
                {summary.combinedCompletedCount > 0 ? `${summary.averageScorePercentage}%` : '—'}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {summary.combinedCompletedCount} completed ({summary.mockAttemptsCount} mocks,{' '}
                {summary.practiceSessionsCount} practice)
              </p>
            </article>

            <article className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-4 space-y-1">
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                Overall Accuracy
              </p>
              <p className="text-2xl font-extrabold text-slate-900 dark:text-slate-100">
                {summary.combinedCompletedCount > 0 ? `${summary.averageAccuracy}%` : '—'}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {summary.totalAnsweredQuestions} answered questions
              </p>
            </article>

            <article className="rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50/70 dark:bg-indigo-950/30 p-4 space-y-1">
              <p className="text-xs font-semibold text-indigo-900 dark:text-indigo-200">
                Mock &amp; Paper Avg
              </p>
              <p className="text-2xl font-extrabold text-indigo-950 dark:text-indigo-100">
                {summary.mock.completedCount > 0 ? `${summary.mock.averageScorePercentage}%` : '—'}
              </p>
              <p className="text-xs text-indigo-800 dark:text-indigo-300">
                {summary.mock.completedCount} completed
                {summary.mock.bestPercentage !== null
                  ? ` • Best ${summary.mock.bestPercentage}%`
                  : ''}
              </p>
            </article>

            <article className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 space-y-1">
              <p className="text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                Subject Practice Avg
              </p>
              <p className="text-2xl font-extrabold text-emerald-950 dark:text-emerald-100">
                {summary.practice.completedCount > 0
                  ? `${summary.practice.averageScorePercentage}%`
                  : '—'}
              </p>
              <p className="text-xs text-emerald-800 dark:text-emerald-300">
                {summary.practice.completedCount} sessions
                {summary.practice.bestPercentage !== null
                  ? ` • Best ${summary.practice.bestPercentage}%`
                  : ''}
              </p>
            </article>
          </div>
        </section>

        {/* Source & Dimension Filters */}
        <section
          aria-labelledby="unified-filters-heading"
          className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs p-5 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <h2
              id="unified-filters-heading"
              className="text-sm font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300"
            >
              Filter Timeline &amp; Trends
            </h2>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="text-xs font-semibold text-blue-700 dark:text-blue-400 underline hover:no-underline self-start sm:self-auto"
              >
                Reset Unified Filters
              </button>
            )}
          </div>

          <div
            role="group"
            aria-label="Activity source filter"
            className="flex flex-wrap gap-2"
          >
            {SOURCE_FILTER_OPTIONS.map((option) => {
              const selected = filters.activityKind === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => handleFilterChange({ activityKind: option.value })}
                  className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold border transition-colors ${
                    selected
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50 dark:bg-slate-950 dark:text-slate-200 dark:border-slate-700 dark:hover:bg-slate-800'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
            <div className="space-y-1">
              <label
                htmlFor="unified-filter-exam"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Exam
              </label>
              <select
                id="unified-filter-exam"
                value={filters.examSlug}
                onChange={(e) => handleFilterChange({ examSlug: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                {EXAM_FILTER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="unified-filter-subject"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Subject
              </label>
              <select
                id="unified-filter-subject"
                value={filters.subjectId}
                onChange={(e) => handleFilterChange({ subjectId: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="">All Subjects</option>
                {knownSubjects.map((subj) => (
                  <option key={subj.id} value={subj.id}>
                    {subj.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="unified-filter-from"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                From Date
              </label>
              <input
                id="unified-filter-from"
                type="date"
                value={filters.fromDate}
                onChange={(e) => handleFilterChange({ fromDate: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="unified-filter-to"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                To Date
              </label>
              <input
                id="unified-filter-to"
                type="date"
                value={filters.toDate}
                onChange={(e) => handleFilterChange({ toDate: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>
        </section>

        {/* Subject-wise Trends Section */}
        <section aria-labelledby="unified-subject-trends-heading" className="space-y-4">
          <div className="space-y-1">
            <h2
              id="unified-subject-trends-heading"
              className="text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100"
            >
              Subject-wise Trends
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
              Classifications compare the latest {trendConfig.windowSize} evaluations against the
              preceding {trendConfig.windowSize} evaluations (±{trendConfig.movementThresholdPoints}{' '}
              percentage points threshold, minimum {trendConfig.minEvaluations} completed
              evaluations).
            </p>
          </div>

          {subjectTrends.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 text-sm text-slate-600 dark:text-slate-400">
              No subject trend data matches the active filters yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {subjectTrends.map((subj) => {
                const badge = getTrendBadgeMeta(subj.trend);
                const TrendIcon = badge.Icon;

                return (
                  <article
                    key={subj.subjectId}
                    aria-label={`${subj.subjectName} trend`}
                    className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs p-5 space-y-4"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-1">
                        <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                          {subj.subjectName}
                        </h3>
                        <p className="text-xs text-slate-600 dark:text-slate-400">
                          {subj.completedEvaluationsCount} evaluations ({subj.mockEvaluationsCount}{' '}
                          mock, {subj.practiceEvaluationsCount} practice)
                        </p>
                      </div>
                      <span
                        className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-full text-xs font-bold shrink-0 ${badge.badgeClass}`}
                      >
                        <TrendIcon className="w-3.5 h-3.5" />
                        <span>{badge.label}</span>
                      </span>
                    </div>

                    {subj.trend !== 'INSUFFICIENT_DATA' &&
                    subj.latestWindowAverage !== null &&
                    subj.previousWindowAverage !== null &&
                    subj.deltaPercentagePoints !== null ? (
                      <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="text-slate-700 dark:text-slate-300">
                          Latest {trendConfig.windowSize}:{' '}
                          <strong className="text-slate-900 dark:text-slate-100">
                            {subj.latestWindowAverage}%
                          </strong>{' '}
                          vs Previous {trendConfig.windowSize}:{' '}
                          <strong className="text-slate-900 dark:text-slate-100">
                            {subj.previousWindowAverage}%
                          </strong>
                        </span>
                        <span className="font-bold text-slate-900 dark:text-slate-100">
                          {subj.deltaPercentagePoints > 0
                            ? `+${subj.deltaPercentagePoints}`
                            : subj.deltaPercentagePoints}{' '}
                          pts
                        </span>
                      </div>
                    ) : (
                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        Needs at least {trendConfig.minEvaluations} completed evaluations to
                        classify trend direction.
                      </p>
                    )}

                    {subj.points.length > 0 && (
                      <ul
                        aria-label={`${subj.subjectName} chronological evaluations`}
                        className="space-y-2"
                      >
                        {subj.points.map((pt) => {
                          const isPractice = pt.sourceCategory === 'PRACTICE';
                          const widthPct = Math.max(0, Math.min(100, pt.scorePercentage));
                          return (
                            <li key={`${pt.activityKind}:${pt.id}`} className="space-y-1">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <div className="flex items-center space-x-2 min-w-0">
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-[11px] font-bold shrink-0 ${
                                      isPractice
                                        ? 'bg-emerald-100 text-emerald-900 border border-emerald-200 dark:bg-emerald-950/70 dark:text-emerald-200 dark:border-emerald-800'
                                        : 'bg-indigo-100 text-indigo-900 border border-indigo-200 dark:bg-indigo-950/70 dark:text-indigo-200 dark:border-indigo-800'
                                    }`}
                                  >
                                    {isPractice ? 'Practice' : 'Mock / Paper'}
                                  </span>
                                  <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                                    {pt.title}
                                  </span>
                                </div>
                                <span className="text-slate-600 dark:text-slate-400 shrink-0">
                                  <strong className="text-slate-900 dark:text-slate-100">
                                    {pt.scorePercentage}%
                                  </strong>{' '}
                                  • {pt.accuracyPercentage}% acc • {formatShortDateTime(pt.evaluatedAt)}
                                </span>
                              </div>
                              <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${
                                    isPractice ? 'bg-emerald-600' : 'bg-indigo-600'
                                  }`}
                                  style={{ width: `${widthPct}%` }}
                                />
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Combined Timeline with Cursor Pagination */}
        <section aria-labelledby="unified-timeline-heading" className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center space-x-2">
              <History className="w-5 h-5 text-blue-700 dark:text-blue-400" />
              <h2
                id="unified-timeline-heading"
                className="text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100"
              >
                Unified Activity Timeline
              </h2>
            </div>
            <span className="text-xs sm:text-sm font-medium text-slate-500 dark:text-slate-400">
              Showing {history.items.length} {history.items.length === 1 ? 'activity' : 'activities'}
            </span>
          </div>

          {history.items.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-8 text-center space-y-2">
              <p className="font-bold text-slate-900 dark:text-slate-100">
                No completed activities match these filters
              </p>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Try clearing your filters or complete a mock test or subject practice session.
              </p>
            </div>
          ) : (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs divide-y divide-slate-100 dark:divide-slate-800">
              {history.items.map((item) => {
                const meta = getActivityMeta(item.activityKind);
                const provenanceLabel = getProvenanceLabel(item.provenanceStatus);
                const safeHref = sanitizeUnifiedDetailHref(item.detailHref);

                return (
                  <article
                    key={`${item.activityKind}:${item.id}`}
                    className="p-4 sm:p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-4"
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                        {provenanceLabel && (
                          <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-800 border border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700">
                            {provenanceLabel}
                          </span>
                        )}
                        {item.submissionReason === 'TIME_EXPIRED' && (
                          <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-900 border border-amber-200 dark:bg-amber-950/70 dark:text-amber-200 dark:border-amber-800">
                            Auto-submitted at expiry
                          </span>
                        )}
                        {item.examName && (
                          <span className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                            {item.examName}
                          </span>
                        )}
                      </div>

                      <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 truncate">
                        {item.title}
                      </h3>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
                        <span className="inline-flex items-center space-x-1">
                          <Clock className="w-3.5 h-3.5" />
                          <span>
                            {formatShortDateTime(item.evaluatedAt)} •{' '}
                            {formatDurationTimer(item.timeTakenSeconds)}
                          </span>
                        </span>
                        <span>
                          {item.correctCount} correct • {item.incorrectCount} incorrect •{' '}
                          {item.unansweredCount} skipped
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between md:justify-end gap-4 shrink-0">
                      <div className="text-left md:text-right">
                        <p className="text-lg font-extrabold text-slate-900 dark:text-slate-100">
                          {item.percentage}%
                        </p>
                        <p className="text-xs text-slate-600 dark:text-slate-400">
                          {item.totalScore}/{item.maxScore} • {item.accuracy}% accuracy
                        </p>
                      </div>

                      {safeHref && (
                        <Link
                          href={safeHref}
                          className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/70 text-blue-800 dark:text-blue-200 text-xs sm:text-sm font-semibold transition-colors"
                        >
                          <span>{meta.ctaLabel}</span>
                          <ArrowRight className="w-4 h-4" />
                        </Link>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {history.hasMore && history.nextCursor && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={handleLoadMore}
                disabled={isLoading || isLoadingMore}
                className="inline-flex items-center space-x-2 px-5 py-2.5 rounded-xl bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-white text-white dark:text-slate-900 text-sm font-semibold transition-colors disabled:opacity-60"
              >
                <RefreshCw className={`w-4 h-4 ${isLoadingMore ? 'animate-spin' : ''}`} />
                <span>{isLoadingMore ? 'Loading Older Activities...' : 'Load Older Activities'}</span>
              </button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
