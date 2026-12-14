'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  ArrowRight,
  Award,
  Bookmark,
  BookOpen,
  Clock,
  Compass,
  GraduationCap,
  LogOut,
  PlayCircle,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import StudentSubjectAnalyticsSection from '@/components/analytics/StudentSubjectAnalyticsSection';
import DashboardPerformancePanel from '@/components/dashboard/DashboardPerformancePanel';
import { formatDurationTimer, formatTargetClassLabel } from '@/lib/utils';
import type { StudentDashboardDto } from '@/src/application/dto/studentDashboard';
import type { StudentLearningPlanPrioritiesDto } from '@/src/application/dto/studentLearningPlan';
import type { StudentSubjectAnalyticsDto } from '@/src/application/dto/studentSubjectAnalytics';
import type { UnifiedStudentAnalyticsResponseDto } from '@/src/application/dto/unifiedStudentAnalytics';

export interface DashboardErrorState {
  readonly kind: 'session_expired' | 'forbidden' | 'unavailable' | 'network';
  readonly message: string;
}

interface StudentDashboardClientProps {
  readonly initialDashboard: StudentDashboardDto | null;
  readonly initialError?: DashboardErrorState | null;
  readonly initialSubjectAnalytics?: StudentSubjectAnalyticsDto | null;
  readonly initialSubjectAnalyticsError?: string | null;
  readonly initialUnifiedAnalytics?: UnifiedStudentAnalyticsResponseDto | null;
  readonly initialUnifiedAnalyticsError?: string | null;
  readonly initialLearningPlan?: StudentLearningPlanPrioritiesDto | null;
  readonly initialLearningPlanError?: string | null;
}

export default function StudentDashboardClient({
  initialDashboard,
  initialError = null,
  initialSubjectAnalytics,
  initialSubjectAnalyticsError = null,
  initialUnifiedAnalytics,
  initialUnifiedAnalyticsError = null,
  initialLearningPlan,
  initialLearningPlanError = null,
}: StudentDashboardClientProps) {
  const router = useRouter();
  const [dashboard, setDashboard] = useState<StudentDashboardDto | null>(initialDashboard);
  const [errorState, setErrorState] = useState<DashboardErrorState | null>(initialError);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [panelRefreshCount, setPanelRefreshCount] = useState(0);
  const hasLoadedDashboardRef = useRef(Boolean(initialDashboard));

  const serverRemainingSeconds = dashboard?.activeAttempt?.remainingSeconds ?? 0;
  const remainingSeconds = dashboard?.activeAttempt
    ? Math.max(0, serverRemainingSeconds - elapsedSeconds)
    : 0;

  const refreshDashboard = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const res = await fetch('/api/student/dashboard', {
        method: 'GET',
        cache: 'no-store',
      });

      if (res.status === 401) {
        setDashboard(null);
        setErrorState({
          kind: 'session_expired',
          message:
            'Your study session has ended. Please sign in again with your username and PIN.',
        });
        return;
      }

      if (res.status === 403) {
        setDashboard(null);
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
          message:
            'We could not refresh your examinations right now. Please try again in a moment.',
        });
        return;
      }

      const nextData = (await res.json()) as StudentDashboardDto;
      const wasMounted = hasLoadedDashboardRef.current;
      hasLoadedDashboardRef.current = true;
      setDashboard(nextData);
      setElapsedSeconds(0);
      setErrorState(null);
      if (wasMounted) {
        setPanelRefreshCount((count) => count + 1);
      }
    } catch {
      setErrorState({
        kind: 'network',
        message:
          'We could not reach the exam server. Check your internet connection and try again.',
      });
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const activeAttempt = dashboard?.activeAttempt;
    if (!activeAttempt) return;

    const startedWallMs = Date.now();
    const durationRemainingMs = activeAttempt.remainingSeconds * 1000;
    const timer = window.setInterval(() => {
      const elapsedSec = Math.floor((Date.now() - startedWallMs) / 1000);
      setElapsedSeconds(elapsedSec);
      if (Date.now() - startedWallMs >= durationRemainingMs) {
        window.clearInterval(timer);
        void refreshDashboard();
      }
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [dashboard?.activeAttempt, refreshDashboard]);

  const handleLogout = async () => {
    setIsSigningOut(true);
    try {
      await fetch('/api/auth/student/logout', {
        method: 'POST',
      });
    } catch {
      // Redirect to login cleanly even if network drops during cookie clear
    } finally {
      setIsSigningOut(false);
      router.push('/login?signedOut=1');
      router.refresh();
    }
  };

  if (errorState && !dashboard) {
    const isAuthPaused = errorState.kind === 'forbidden';
    const isExpired = errorState.kind === 'session_expired';

    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
        <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
            <Link href="/" className="flex items-center space-x-2.5">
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
                  : 'Dashboard Unavailable'}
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
                <button
                  type="button"
                  onClick={() => void refreshDashboard()}
                  disabled={isRefreshing}
                  className="inline-flex items-center justify-center space-x-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors"
                >
                  <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
                  <span>{isRefreshing ? 'Checking...' : 'Try Again'}</span>
                </button>
              ) : null}

              <Link
                href="/"
                className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-semibold transition-colors"
              >
                Home
              </Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  if (!dashboard) {
    return null;
  }

  const { profile, activeAttempt, availableExaminations, expiredUnfinalizedCount } = dashboard;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
      {/* Navigation & Student Profile Header */}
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
                  Student Study Space
                </span>
              </div>
            </Link>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <Link
              href="/learning-plan"
              className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/70 text-emerald-800 dark:text-emerald-200 text-xs sm:text-sm font-semibold transition-colors"
            >
              <Compass className="w-4 h-4" />
              <span>Learning Plan</span>
            </Link>

            <Link
              href="/mocks"
              className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/70 text-indigo-800 dark:text-indigo-200 text-xs sm:text-sm font-semibold transition-colors"
            >
              <Sparkles className="w-4 h-4" />
              <span>Mock Tests</span>
            </Link>

            <Link
              href="/bookmarks"
              className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 hover:bg-amber-100 dark:hover:bg-amber-900/70 text-amber-800 dark:text-amber-200 text-xs sm:text-sm font-semibold transition-colors"
            >
              <Bookmark className="w-4 h-4" />
              <span>Bookmarks</span>
            </Link>

            <Link
              href="/results"
              className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/70 text-blue-700 dark:text-blue-200 text-xs sm:text-sm font-semibold transition-colors"
            >
              <Award className="w-4 h-4" />
              <span>My Results</span>
            </Link>

            <button
              type="button"
              onClick={() => void refreshDashboard()}
              disabled={isRefreshing}
              aria-label="Refresh examinations"
              className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-semibold transition-colors disabled:opacity-60"
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>{isRefreshing ? 'Refreshing' : 'Refresh'}</span>
            </button>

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
              onClick={() => void refreshDashboard()}
              className="shrink-0 font-semibold underline hover:no-underline"
            >
              Try Again
            </button>
          </div>
        )}

        {/* Section A: Student Profile Summary */}
        <section
          aria-labelledby="student-profile-heading"
          className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs p-5 sm:p-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="space-y-1">
              <p className="text-xs font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                Welcome back
              </p>
              <h1
                id="student-profile-heading"
                className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-slate-100"
              >
                {profile.displayName}
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center px-3 py-1 rounded-full text-xs sm:text-sm font-bold bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200">
                {formatTargetClassLabel(profile.targetClass)}
              </span>
              <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs sm:text-sm font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                <ShieldCheck className="w-4 h-4" />
                <span>Active Session</span>
              </span>
            </div>
          </div>
        </section>

        {/* Expired Attempt Notice (if any) */}
        {expiredUnfinalizedCount > 0 && (
          <div
            role="status"
            className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-5 py-4 text-sm text-slate-700 dark:text-slate-300 flex items-center gap-3"
          >
            <Clock className="w-5 h-5 text-slate-500 shrink-0" />
            <span>
              {expiredUnfinalizedCount === 1
                ? 'One previous exam session reached its server time limit and is no longer active.'
                : `${expiredUnfinalizedCount} previous exam sessions reached their server time limit and are no longer active.`}
            </span>
          </div>
        )}

        {/* Section C: Active Attempt Recovery */}
        <section aria-labelledby="active-attempt-heading" className="space-y-3">
          <h2
            id="active-attempt-heading"
            className="text-lg font-bold text-slate-900 dark:text-slate-100"
          >
            Continue Where You Left Off
          </h2>

          {activeAttempt ? (
            <div className="bg-gradient-to-r from-blue-600 to-indigo-600 rounded-2xl p-5 sm:p-6 text-white shadow-md flex flex-col md:flex-row md:items-center md:justify-between gap-5">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2.5 py-0.5 rounded-full bg-white/20 text-xs font-bold uppercase tracking-wide">
                    In Progress
                  </span>
                  {activeAttempt.examName && (
                    <span className="px-2.5 py-0.5 rounded-full bg-white/15 text-xs font-semibold">
                      {activeAttempt.examName}
                    </span>
                  )}
                  <span className="px-2.5 py-0.5 rounded-full bg-white/15 text-xs font-semibold">
                    {formatTargetClassLabel(activeAttempt.targetClass)}
                  </span>
                </div>

                <h3 className="text-xl font-extrabold">{activeAttempt.paperTitle}</h3>

                <div className="flex flex-wrap items-center gap-4 text-sm text-blue-100">
                  <span className="inline-flex items-center space-x-1.5 font-semibold">
                    <Clock className="w-4 h-4" />
                    <span>Time left: {formatDurationTimer(remainingSeconds)}</span>
                  </span>
                  <span>
                    {activeAttempt.answeredCount}{' '}
                    {activeAttempt.answeredCount === 1 ? 'question' : 'questions'} saved
                  </span>
                </div>
              </div>

              <Link
                href={`/test/${activeAttempt.paperId}`}
                className="inline-flex items-center justify-center space-x-2 px-6 py-3 rounded-xl bg-white text-blue-700 hover:bg-blue-50 font-bold text-sm sm:text-base shadow-sm transition-colors shrink-0"
              >
                <PlayCircle className="w-5 h-5" />
                <span>Resume Exam</span>
              </Link>
            </div>
          ) : (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-5 text-sm text-slate-600 dark:text-slate-400">
              No active exam in progress right now. Pick a test below whenever you are ready to start.
            </div>
          )}
        </section>

        {/* Section B1: Performance & Learning Overview */}
        <DashboardPerformancePanel
          initialUnifiedAnalytics={initialUnifiedAnalytics}
          initialUnifiedAnalyticsError={initialUnifiedAnalyticsError}
          initialLearningPlan={initialLearningPlan}
          initialLearningPlanError={initialLearningPlanError}
          refreshTrigger={panelRefreshCount}
        />

        {/* Section B2: Subject-wise Analytics */}
        <StudentSubjectAnalyticsSection
          initialAnalytics={initialSubjectAnalytics}
          initialError={initialSubjectAnalyticsError}
        />

        {/* Section D: Available Examinations */}
        <section aria-labelledby="available-exams-heading" className="space-y-4">
          <div className="flex items-center justify-between">
            <h2
              id="available-exams-heading"
              className="text-lg font-bold text-slate-900 dark:text-slate-100"
            >
              Available Examinations
            </h2>
            <span className="text-xs sm:text-sm font-medium text-slate-500 dark:text-slate-400">
              {availableExaminations.length}{' '}
              {availableExaminations.length === 1 ? 'paper' : 'papers'} available
            </span>
          </div>

          {availableExaminations.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-8 text-center space-y-2">
              <BookOpen className="w-8 h-8 text-slate-400 mx-auto" />
              <p className="font-semibold text-slate-900 dark:text-slate-100">
                No examinations are available right now
              </p>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Published practice papers for {formatTargetClassLabel(profile.targetClass)} will appear here
                once ready.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {availableExaminations.map((paper) => (
                <article
                  key={paper.id}
                  className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs p-5 flex flex-col justify-between space-y-5"
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider px-2.5 py-1 rounded-md bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                        {paper.examName ?? 'Entrance Exam'}
                      </span>
                      <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                        {formatTargetClassLabel(paper.targetClass)} • {paper.year}
                      </span>
                    </div>

                    <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 leading-snug">
                      {paper.title}
                    </h3>

                    <div className="grid grid-cols-3 gap-2 text-center text-xs">
                      <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800">
                        <div className="font-bold text-slate-900 dark:text-slate-100">
                          {paper.questionCount}
                        </div>
                        <div className="text-slate-500 dark:text-slate-400">Questions</div>
                      </div>
                      <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800">
                        <div className="font-bold text-slate-900 dark:text-slate-100">
                          {paper.durationMinutes}m
                        </div>
                        <div className="text-slate-500 dark:text-slate-400">Duration</div>
                      </div>
                      <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800">
                        <div className="font-bold text-slate-900 dark:text-slate-100">
                          {paper.totalMarks}
                        </div>
                        <div className="text-slate-500 dark:text-slate-400">Marks</div>
                      </div>
                    </div>

                    {paper.sections.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {paper.sections.map((section) => (
                          <span
                            key={section}
                            className="text-xs px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                          >
                            {section}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2">
                    <Link
                      href={`/test/${paper.id}`}
                      className={`flex-1 inline-flex items-center justify-center space-x-2 px-4 py-2.5 rounded-xl font-bold text-sm transition-colors ${
                        paper.hasActiveAttempt
                          ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                          : 'bg-blue-600 hover:bg-blue-700 text-white'
                      }`}
                    >
                      <span>{paper.hasActiveAttempt ? 'Resume Exam' : 'Start Exam'}</span>
                      <ArrowRight className="w-4 h-4" />
                    </Link>
                    <Link
                      href={`/practice/${paper.id}`}
                      className="inline-flex items-center justify-center space-x-1.5 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-semibold text-sm transition-colors"
                    >
                      <BookOpen className="w-4 h-4" />
                      <span>Practice</span>
                    </Link>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
