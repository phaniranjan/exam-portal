'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  ArrowRight,
  Award,
  Bookmark,
  BookOpen,
  CheckCircle2,
  Clock,
  GraduationCap,
  LayoutDashboard,
  LogOut,
  PlayCircle,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { formatDurationTimer, formatTargetClassLabel } from '@/lib/utils';
import type {
  StudentMockAttemptState,
  StudentMockLanguageCode,
  StudentMocksListDto,
} from '@/src/application/dto/studentMocks';

export interface MocksErrorState {
  readonly kind: 'session_expired' | 'forbidden' | 'unavailable' | 'network';
  readonly message: string;
}

interface StudentMocksClientProps {
  readonly initialData: StudentMocksListDto | null;
  readonly initialError?: MocksErrorState | null;
}

interface ActiveFilterSelection {
  readonly examSlug: string;
  readonly languageCode: '' | StudentMockLanguageCode;
  readonly attemptState: '' | StudentMockAttemptState;
  readonly searchQuery: string;
}

function formatLanguageLabel(code: StudentMockLanguageCode): string {
  switch (code) {
    case 'hi':
      return 'Hindi';
    case 'bilingual_en_hi':
      return 'Bilingual (EN + HI)';
    default:
      return 'English';
  }
}

function formatStateBadge(state: StudentMockAttemptState): {
  readonly label: string;
  readonly className: string;
} {
  switch (state) {
    case 'in_progress':
      return {
        label: 'In Progress',
        className: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
      };
    case 'completed':
      return {
        label: 'Completed',
        className: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200',
      };
    default:
      return {
        label: 'Not Started',
        className: 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200',
      };
  }
}

export default function StudentMocksClient({
  initialData,
  initialError = null,
}: StudentMocksClientProps) {
  const router = useRouter();
  const [data, setData] = useState<StudentMocksListDto | null>(initialData);
  const [errorState, setErrorState] = useState<MocksErrorState | null>(initialError);
  const [isLoading, setIsLoading] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const [filters, setFilters] = useState<ActiveFilterSelection>({
    examSlug: initialData?.filters.examSlug ?? '',
    languageCode: initialData?.filters.languageCode ?? '',
    attemptState: initialData?.filters.attemptState ?? '',
    searchQuery: initialData?.filters.searchQuery ?? '',
  });
  const [searchInput, setSearchInput] = useState(initialData?.filters.searchQuery ?? '');

  // Preserve discovered exam filter choices across narrowed API filter calls
  const [knownExams, setKnownExams] = useState<Array<{ slug: string; name: string }>>(() => {
    const map = new Map<string, string>();
    for (const m of initialData?.mocks ?? []) {
      if (m.examSlug) {
        map.set(m.examSlug, m.examName ?? m.examSlug.toUpperCase());
      }
    }
    return Array.from(map.entries()).map(([slug, name]) => ({ slug, name }));
  });

  const fetchMocks = useCallback(async (nextFilters: ActiveFilterSelection) => {
    setIsLoading(true);
    try {
      const qs = new URLSearchParams();
      if (nextFilters.examSlug) qs.set('examSlug', nextFilters.examSlug);
      if (nextFilters.languageCode) qs.set('languageCode', nextFilters.languageCode);
      if (nextFilters.attemptState) qs.set('attemptState', nextFilters.attemptState);
      if (nextFilters.searchQuery.trim()) qs.set('q', nextFilters.searchQuery.trim());

      const queryString = qs.toString();
      const url = queryString ? `/api/student/mocks?${queryString}` : '/api/student/mocks';

      const res = await fetch(url, {
        method: 'GET',
        cache: 'no-store',
      });

      if (res.status === 401) {
        setData(null);
        setKnownExams([]);
        setErrorState({
          kind: 'session_expired',
          message:
            'Your study session has ended. Please sign in again with your username and PIN.',
        });
        router.replace('/login?reason=session_expired');
        router.refresh();
        return;
      }

      if (res.status === 403) {
        setData(null);
        setKnownExams([]);
        setErrorState({
          kind: 'forbidden',
          message:
            'Your student account access is currently paused. Ask your parent or guardian to check consent and account status.',
        });
        return;
      }

      if (!res.ok) {
        setErrorState({
          kind: 'unavailable',
          message: 'We could not load mock tests right now. Please try again in a moment.',
        });
        return;
      }

      const nextData = (await res.json()) as StudentMocksListDto;
      setData(nextData);
      setElapsedSeconds(0);
      setErrorState(null);
      setKnownExams((prev) => {
        const map = new Map(prev.map((e) => [e.slug, e.name]));
        for (const m of nextData.mocks) {
          if (m.examSlug) {
            map.set(m.examSlug, m.examName ?? m.examSlug.toUpperCase());
          }
        }
        return Array.from(map.entries()).map(([slug, name]) => ({ slug, name }));
      });
    } catch {
      setErrorState({
        kind: 'network',
        message: 'We could not reach the exam server. Check your internet connection and try again.',
      });
    } finally {
      setIsLoading(false);
    }
  }, [router]);

  const hasActiveTimers = useMemo(
    () => (data?.mocks ?? []).some((m) => m.attemptState === 'in_progress' && m.activeAttempt),
    [data?.mocks]
  );

  const minRemainingSeconds = useMemo(() => {
    const active = (data?.mocks ?? [])
      .map((m) => m.activeAttempt?.remainingSeconds)
      .filter((sec): sec is number => typeof sec === 'number');
    return active.length > 0 ? Math.min(...active) : 0;
  }, [data?.mocks]);

  useEffect(() => {
    if (!hasActiveTimers) return;
    const startedWallMs = Date.now();
    const expiryMs = minRemainingSeconds * 1000;

    const timer = window.setInterval(() => {
      const nextElapsed = Math.floor((Date.now() - startedWallMs) / 1000);
      setElapsedSeconds(nextElapsed);
      if (Date.now() - startedWallMs >= expiryMs) {
        window.clearInterval(timer);
        void fetchMocks(filters);
      }
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [hasActiveTimers, minRemainingSeconds, fetchMocks, filters]);

  // Proactively re-validate when the student's server session expiration arrives while /mocks stays open
  useEffect(() => {
    const serverTime = data?.serverTime;
    const sessionExpiresAt = data?.profile.sessionExpiresAt;
    if (!serverTime || !sessionExpiresAt) return;

    const serverMs = Date.parse(serverTime);
    const expiryMs = Date.parse(sessionExpiresAt);
    if (!Number.isFinite(serverMs) || !Number.isFinite(expiryMs)) return;

    const remainingSessionMs = Math.max(0, expiryMs - serverMs);
    const delayMs = Math.min(remainingSessionMs + 250, 2_147_483_647);
    const sessionTimer = window.setTimeout(() => {
      void fetchMocks(filters);
    }, delayMs);

    return () => {
      window.clearTimeout(sessionTimer);
    };
  }, [data?.serverTime, data?.profile.sessionExpiresAt, fetchMocks, filters]);

  const handleLogout = async () => {
    setIsSigningOut(true);
    try {
      await fetch('/api/auth/student/logout', { method: 'POST' });
    } catch {
      // Clear navigation cleanly
    } finally {
      setIsSigningOut(false);
      router.push('/login?signedOut=1');
      router.refresh();
    }
  };

  const applyFilterChange = (partial: Partial<ActiveFilterSelection>) => {
    const next: ActiveFilterSelection = { ...filters, ...partial };
    setFilters(next);
    void fetchMocks(next);
  };

  const handleResetFilters = () => {
    const cleared: ActiveFilterSelection = {
      examSlug: '',
      languageCode: '',
      attemptState: '',
      searchQuery: '',
    };
    setFilters(cleared);
    setSearchInput('');
    void fetchMocks(cleared);
  };

  if (errorState && !data) {
    const isAuthPaused = errorState.kind === 'forbidden';
    const isExpired = errorState.kind === 'session_expired';

    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
        <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
            <Link href="/dashboard" className="flex items-center space-x-2.5">
              <div className="w-9 h-9 rounded-xl bg-blue-700 text-white flex items-center justify-center shadow-xs">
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
                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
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
                  : 'Mock Tests Unavailable'}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {errorState.message}
            </p>

            <div className="pt-2 flex flex-col sm:flex-row gap-3 justify-center">
              {isExpired ? (
                <Link
                  href="/login"
                  className="inline-flex items-center justify-center px-5 py-2.5 min-h-[44px] rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold transition-colors"
                >
                  Sign In Again
                </Link>
              ) : !isAuthPaused ? (
                <button
                  type="button"
                  onClick={() => void fetchMocks(filters)}
                  disabled={isLoading}
                  className="inline-flex items-center justify-center space-x-2 px-5 py-2.5 min-h-[44px] rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-semibold transition-colors"
                >
                  <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
                  <span>{isLoading ? 'Loading...' : 'Try Again'}</span>
                </button>
              ) : null}

              <Link
                href="/dashboard"
                className="inline-flex items-center justify-center px-5 py-2.5 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-semibold transition-colors"
              >
                Dashboard
              </Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  if (!data) {
    return null;
  }

  const { profile, summary, mocks } = data;
  const hasActiveFilters = Boolean(
    filters.examSlug || filters.languageCode || filters.attemptState || filters.searchQuery
  );

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-3 flex flex-wrap items-center justify-between gap-3">
          <Link
            href="/dashboard"
            className="flex items-center space-x-2.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-700 rounded-lg"
          >
            <div className="w-10 h-10 rounded-xl bg-blue-700 text-white flex items-center justify-center shadow-xs">
              <GraduationCap className="w-6 h-6" />
            </div>
            <div>
              <span className="font-extrabold text-slate-900 dark:text-slate-100 text-lg tracking-tight block leading-none">
                ExamPortal
              </span>
              <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                Mock Tests Practice Hub
              </span>
            </div>
          </Link>

          <nav aria-label="Student navigation" className="flex flex-wrap items-center gap-2">
            <Link
              href="/dashboard"
              className="inline-flex items-center space-x-1.5 px-3 py-2 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs sm:text-sm font-semibold transition-colors"
            >
              <LayoutDashboard className="w-4 h-4" />
              <span>Dashboard</span>
            </Link>

            <Link
              href="/bookmarks"
              className="inline-flex items-center space-x-1.5 px-3 py-2 min-h-[44px] rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 hover:bg-amber-100 dark:hover:bg-amber-900/70 text-amber-900 dark:text-amber-200 text-xs sm:text-sm font-semibold transition-colors"
            >
              <Bookmark className="w-4 h-4" />
              <span>Bookmarks</span>
            </Link>

            <Link
              href="/results"
              className="inline-flex items-center space-x-1.5 px-3 py-2 min-h-[44px] rounded-xl border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/70 text-blue-900 dark:text-blue-200 text-xs sm:text-sm font-semibold transition-colors"
            >
              <Award className="w-4 h-4" />
              <span>My Results</span>
            </Link>

            <button
              type="button"
              onClick={() => void fetchMocks(filters)}
              disabled={isLoading}
              aria-label="Refresh mock tests"
              className="inline-flex items-center space-x-1.5 px-3 py-2 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs sm:text-sm font-semibold transition-colors disabled:opacity-60"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
              <span>{isLoading ? 'Updating' : 'Refresh'}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleLogout()}
              disabled={isSigningOut}
              className="inline-flex items-center space-x-1.5 px-3.5 py-2 min-h-[44px] rounded-xl bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-white text-white dark:text-slate-900 text-xs sm:text-sm font-semibold transition-colors disabled:opacity-60"
            >
              <LogOut className="w-4 h-4" />
              <span>{isSigningOut ? 'Signing Out...' : 'Sign Out'}</span>
            </button>
          </nav>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        {errorState && (
          <div
            role="alert"
            className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 flex flex-wrap items-center justify-between gap-3"
          >
            <span>{errorState.message}</span>
            <button
              type="button"
              onClick={() => void fetchMocks(filters)}
              className="font-semibold underline hover:no-underline"
            >
              Try Again
            </button>
          </div>
        )}

        {/* Student Context & Summary Banner */}
        <section
          aria-labelledby="student-mocks-heading"
          className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs p-5 sm:p-6 space-y-5"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="space-y-1">
              <div className="inline-flex items-center space-x-1.5 text-xs font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
                <Sparkles className="w-3.5 h-3.5" />
                <span>Mock Tests</span>
              </div>
              <h1
                id="student-mocks-heading"
                className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-slate-100"
              >
                {profile.displayName}
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center px-3 py-1 rounded-full text-xs sm:text-sm font-bold bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-200">
                {formatTargetClassLabel(profile.targetClass)}
              </span>
              <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs sm:text-sm font-semibold bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">
                <ShieldCheck className="w-4 h-4" />
                <span>Active Session</span>
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 p-3">
              <div className="text-xs font-medium text-slate-600 dark:text-slate-400">
                Total Available
              </div>
              <div className="mt-1 text-xl font-extrabold text-slate-900 dark:text-slate-100">
                {summary.totalAvailable}
              </div>
            </div>
            <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 p-3">
              <div className="text-xs font-medium text-amber-900 dark:text-amber-300">
                In Progress
              </div>
              <div className="mt-1 text-xl font-extrabold text-amber-900 dark:text-amber-200">
                {summary.inProgressCount}
              </div>
            </div>
            <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 p-3">
              <div className="text-xs font-medium text-emerald-900 dark:text-emerald-300">
                Completed
              </div>
              <div className="mt-1 text-xl font-extrabold text-emerald-900 dark:text-emerald-200">
                {summary.completedCount}
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 p-3">
              <div className="text-xs font-medium text-slate-600 dark:text-slate-400">
                Not Started
              </div>
              <div className="mt-1 text-xl font-extrabold text-slate-900 dark:text-slate-100">
                {summary.notStartedCount}
              </div>
            </div>
          </div>
        </section>

        {/* Filters Bar (Server-driven via GET /api/student/mocks) */}
        <section
          aria-label="Filter mock tests"
          className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs p-4 sm:p-5 space-y-4"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="space-y-1">
              <label
                htmlFor="mock-exam-filter"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Exam
              </label>
              <select
                id="mock-exam-filter"
                value={filters.examSlug}
                onChange={(e) => applyFilterChange({ examSlug: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
              >
                <option value="">All Exams</option>
                {knownExams.map((exam) => (
                  <option key={exam.slug} value={exam.slug}>
                    {exam.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="mock-language-filter"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Language
              </label>
              <select
                id="mock-language-filter"
                value={filters.languageCode}
                onChange={(e) =>
                  applyFilterChange({
                    languageCode: e.target.value as '' | StudentMockLanguageCode,
                  })
                }
                className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
              >
                <option value="">All Languages</option>
                <option value="en">English</option>
                <option value="hi">Hindi</option>
                <option value="bilingual_en_hi">Bilingual (EN + HI)</option>
              </select>
            </div>

            <form
              className="sm:col-span-2 flex flex-col sm:flex-row sm:items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                applyFilterChange({ searchQuery: searchInput });
              }}
            >
              <div className="flex-1 space-y-1">
                <label
                  htmlFor="mock-search-input"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Search Mock Title or Subject
                </label>
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="mock-search-input"
                    type="search"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="e.g., AISSEE Mock 1, Mathematics"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 pl-9 pr-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold transition-colors"
                >
                  Search
                </button>
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="inline-flex items-center space-x-1 min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-semibold transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset filters</span>
                  </button>
                )}
              </div>
            </form>
          </div>

          <div
            role="group"
            aria-label="Filter by attempt status"
            className="flex flex-wrap items-center gap-2 pt-1"
          >
            {(
              [
                { value: '', label: `All (${summary.totalAvailable})` },
                { value: 'not_started', label: `Not Started (${summary.notStartedCount})` },
                { value: 'in_progress', label: `In Progress (${summary.inProgressCount})` },
                { value: 'completed', label: `Completed (${summary.completedCount})` },
              ] as const
            ).map((tab) => {
              const isSelected = filters.attemptState === tab.value;
              return (
                <button
                  key={tab.value || 'all'}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => applyFilterChange({ attemptState: tab.value })}
                  className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold border transition-colors ${
                    isSelected
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100'
                      : 'bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </section>

        {/* Mock Catalog Grid */}
        <section aria-labelledby="mocks-catalog-heading" className="space-y-4">
          <div className="flex items-center justify-between">
            <h2
              id="mocks-catalog-heading"
              className="text-lg font-bold text-slate-900 dark:text-slate-100"
            >
              Available Mock Tests
            </h2>
            <span className="text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-400">
              Showing {mocks.length} {mocks.length === 1 ? 'mock' : 'mocks'}
            </span>
          </div>

          {mocks.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-8 text-center space-y-3">
              <BookOpen className="w-8 h-8 text-slate-500 mx-auto" />
              <p className="font-semibold text-slate-900 dark:text-slate-100">
                No mock tests match your filters
              </p>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Try clearing a filter or check back when new mocks are published for{' '}
                {formatTargetClassLabel(profile.targetClass)}.
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="inline-flex items-center justify-center px-4 py-2 min-h-[44px] rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold"
                >
                  Reset filters
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {mocks.map((mock) => {
                const stateBadge = formatStateBadge(mock.attemptState);
                const liveRemaining = mock.activeAttempt
                  ? Math.max(0, mock.activeAttempt.remainingSeconds - elapsedSeconds)
                  : 0;

                return (
                  <article
                    key={mock.id}
                    className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs p-5 flex flex-col justify-between space-y-4"
                  >
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold uppercase tracking-wider px-2.5 py-1 rounded-md bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-200">
                          {mock.examName ?? 'Mock Test'}
                        </span>
                        <span
                          className={`text-xs font-bold px-2.5 py-1 rounded-full ${stateBadge.className}`}
                        >
                          {stateBadge.label}
                        </span>
                      </div>

                      <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 leading-snug">
                        {mock.title}
                      </h3>

                      <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                        <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                          {formatTargetClassLabel(mock.targetClass)}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                          {formatLanguageLabel(mock.languageCode)}
                        </span>
                        {mock.negativeMarkingEnabled && (
                          <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-900 dark:bg-rose-950 dark:text-rose-200">
                            Negative Marking
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-3 gap-2 text-center text-xs">
                        <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800">
                          <div className="font-bold text-slate-900 dark:text-slate-100">
                            {mock.questionCount}
                          </div>
                          <div className="text-slate-600 dark:text-slate-400">Questions</div>
                        </div>
                        <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800">
                          <div className="font-bold text-slate-900 dark:text-slate-100">
                            {mock.durationMinutes}m
                          </div>
                          <div className="text-slate-600 dark:text-slate-400">Duration</div>
                        </div>
                        <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800">
                          <div className="font-bold text-slate-900 dark:text-slate-100">
                            {mock.totalMarks}
                          </div>
                          <div className="text-slate-600 dark:text-slate-400">Marks</div>
                        </div>
                      </div>

                      {mock.sections.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {mock.sections.map((section) => (
                            <span
                              key={section}
                              className="text-xs px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                            >
                              {section}
                            </span>
                          ))}
                        </div>
                      )}

                      {mock.attemptState === 'in_progress' && mock.activeAttempt && (
                        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                          <div className="flex items-center justify-between font-bold">
                            <span className="inline-flex items-center gap-1">
                              <Clock className="w-3.5 h-3.5" />
                              <span>Time left: {formatDurationTimer(liveRemaining)}</span>
                            </span>
                            <span>
                              {mock.activeAttempt.answeredCount}{' '}
                              {mock.activeAttempt.answeredCount === 1
                                ? 'question saved'
                                : 'questions saved'}
                            </span>
                          </div>
                        </div>
                      )}

                      {mock.attemptState === 'completed' && mock.latestResult && (
                        <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 p-3 text-xs text-emerald-950 dark:text-emerald-100 space-y-2">
                          <div className="flex items-center justify-between font-semibold">
                            <span className="inline-flex items-center gap-1">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-300" />
                              <span>
                                {mock.completedAttemptCount}{' '}
                                {mock.completedAttemptCount === 1 ? 'attempt' : 'attempts'}
                              </span>
                            </span>
                            <span>Accuracy {mock.latestResult.accuracy}%</span>
                          </div>
                          <div className="grid grid-cols-2 gap-2 pt-1 border-t border-emerald-200 dark:border-emerald-800">
                            <div>
                              <div className="text-emerald-800 dark:text-emerald-300">
                                Best Score
                              </div>
                              <div className="font-extrabold text-sm">
                                {mock.bestPercentage !== null ? `${mock.bestPercentage}%` : '—'}
                              </div>
                            </div>
                            <div>
                              <div className="text-emerald-800 dark:text-emerald-300">
                                Latest Score
                              </div>
                              <div className="font-extrabold text-sm">
                                {mock.latestResult.totalScore}/{mock.latestResult.maxScore} (
                                {mock.latestResult.percentage}%)
                              </div>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Action Footer */}
                    <div className="flex flex-col sm:flex-row gap-2 pt-1">
                      {mock.attemptState === 'in_progress' ? (
                        <Link
                          href={`/mocks/${mock.id}`}
                          className="flex-1 inline-flex items-center justify-center space-x-2 px-4 py-2.5 min-h-[44px] rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-sm transition-colors"
                        >
                          <PlayCircle className="w-4 h-4" />
                          <span>Resume Mock</span>
                        </Link>
                      ) : mock.attemptState === 'completed' && mock.latestResult ? (
                        <>
                          <Link
                            href={`/results/${mock.latestResult.attemptId}`}
                            className="flex-1 inline-flex items-center justify-center space-x-2 px-4 py-2.5 min-h-[44px] rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-bold text-sm transition-colors"
                          >
                            <Award className="w-4 h-4" />
                            <span>View Result</span>
                          </Link>
                          <Link
                            href={`/mocks/${mock.id}`}
                            className="inline-flex items-center justify-center space-x-1.5 px-3.5 py-2.5 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 font-semibold text-sm transition-colors"
                          >
                            <span>Retake Mock</span>
                          </Link>
                        </>
                      ) : (
                        <Link
                          href={`/mocks/${mock.id}`}
                          className="flex-1 inline-flex items-center justify-center space-x-2 px-4 py-2.5 min-h-[44px] rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-bold text-sm transition-colors"
                        >
                          <span>Start Mock</span>
                          <ArrowRight className="w-4 h-4" />
                        </Link>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
