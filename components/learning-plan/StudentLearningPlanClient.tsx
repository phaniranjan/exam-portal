'use client';

import { useCallback, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Award,
  Bookmark,
  BookOpen,
  CheckCircle2,
  Compass,
  GraduationCap,
  HelpCircle,
  LayoutDashboard,
  LogOut,
  PlayCircle,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { sanitizeLearningPlanHref } from '@/lib/learningPlanNavigation';
import { formatTargetClassLabel } from '@/lib/utils';
import type {
  LearningPriorityStatus,
  StudentLearningPlanPrioritiesDto,
} from '@/src/application/dto/studentLearningPlan';

export interface LearningPlanErrorState {
  readonly kind: 'session_expired' | 'forbidden' | 'unavailable' | 'network';
  readonly message: string;
}

interface StudentLearningPlanClientProps {
  readonly initialPlan: StudentLearningPlanPrioritiesDto | null;
  readonly initialError?: LearningPlanErrorState | null;
}

const SUPPORTED_EXAMS = [
  { slug: 'aissee', label: 'AISSEE' },
  { slug: 'jnvst', label: 'JNVST' },
] as const;

function getStatusStyles(status: LearningPriorityStatus): {
  readonly badgeClassName: string;
  readonly borderClassName: string;
  readonly tierLabel: string;
} {
  switch (status) {
    case 'NEEDS_ATTENTION':
      return {
        badgeClassName:
          'bg-amber-100 text-amber-900 border border-amber-300 dark:bg-amber-950/70 dark:text-amber-200 dark:border-amber-800',
        borderClassName: 'border-amber-300 dark:border-amber-800',
        tierLabel: 'High Priority',
      };
    case 'ON_TRACK':
      return {
        badgeClassName:
          'bg-emerald-100 text-emerald-900 border border-emerald-300 dark:bg-emerald-950/70 dark:text-emerald-200 dark:border-emerald-800',
        borderClassName: 'border-slate-200 dark:border-slate-800',
        tierLabel: 'Low Priority',
      };
    default:
      return {
        badgeClassName:
          'bg-slate-100 text-slate-800 border border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700',
        borderClassName: 'border-slate-200 dark:border-slate-800',
        tierLabel: 'Medium Priority',
      };
  }
}

export default function StudentLearningPlanClient({
  initialPlan,
  initialError = null,
}: StudentLearningPlanClientProps) {
  const router = useRouter();
  const [plan, setPlan] = useState<StudentLearningPlanPrioritiesDto | null>(initialPlan);
  const [selectedExamSlug, setSelectedExamSlug] = useState<string>(
    initialPlan?.exam.slug ?? 'aissee'
  );
  const [errorState, setErrorState] = useState<LearningPlanErrorState | null>(initialError);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isSigningOut, setIsSigningOut] = useState<boolean>(false);
  const [startingSubjectId, setStartingSubjectId] = useState<string | null>(null);
  const [practiceStartError, setPracticeStartError] = useState<string | null>(null);

  const handleStartSubjectPractice = useCallback(
    async (subjectId: string) => {
      if (!plan || startingSubjectId !== null) return;
      setStartingSubjectId(subjectId);
      setPracticeStartError(null);

      try {
        const res = await fetch('/api/student/practice-sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            examSlug: plan.exam.slug,
            subjectId,
            questionCount: 10,
          }),
        });

        if (res.status === 401) {
          router.replace('/login?reason=session_expired');
          return;
        }

        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as { error?: string };
          setPracticeStartError(
            payload.error ?? 'Could not start subject practice right now.'
          );
          return;
        }

        const started = (await res.json()) as { sessionId?: string };
        if (!started.sessionId) {
          setPracticeStartError('Invalid practice session response received.');
          return;
        }

        router.push(`/practice/session/${encodeURIComponent(started.sessionId)}`);
      } catch {
        setPracticeStartError(
          'Network error while starting practice. Please try again.'
        );
      } finally {
        setStartingSubjectId(null);
      }
    },
    [plan, router, startingSubjectId]
  );

  const loadPriorities = useCallback(
    async (examSlug: string) => {
      setIsLoading(true);
      try {
        const res = await fetch(
          `/api/student/learning-plan/priorities?examSlug=${encodeURIComponent(examSlug)}`,
          {
            method: 'GET',
            cache: 'no-store',
          }
        );

        if (res.status === 401) {
          setPlan(null);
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
          setPlan(null);
          setErrorState({
            kind: 'forbidden',
            message:
              'Your student account access is currently paused. Ask your parent or guardian to review consent and account status.',
          });
          return;
        }

        if (!res.ok) {
          let errMsg = 'We could not load your learning plan right now. Please try again.';
          try {
            const errBody = (await res.json()) as { error?: string };
            if (errBody?.error) errMsg = errBody.error;
          } catch {
            // keep fallback error message
          }
          setErrorState({
            kind: 'unavailable',
            message: errMsg,
          });
          return;
        }

        const nextPlan = (await res.json()) as StudentLearningPlanPrioritiesDto;
        setPlan(nextPlan);
        setSelectedExamSlug(nextPlan.exam.slug);
        setErrorState(null);
      } catch {
        setErrorState({
          kind: 'network',
          message:
            'We could not reach the exam server. Check your internet connection and try again.',
        });
      } finally {
        setIsLoading(false);
      }
    },
    [router]
  );

  const handleLogout = async () => {
    setIsSigningOut(true);
    try {
      await fetch('/api/auth/student/logout', { method: 'POST' });
    } catch {
      // Redirect cleanly even if logout request drops
    } finally {
      setIsSigningOut(false);
      router.push('/login?signedOut=1');
      router.refresh();
    }
  };

  if (errorState && !plan) {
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
                  : 'Learning Plan Unavailable'}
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
                  onClick={() => void loadPriorities(selectedExamSlug)}
                  disabled={isLoading}
                  className="inline-flex items-center justify-center space-x-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors"
                >
                  <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
                  <span>{isLoading ? 'Loading...' : 'Try Again'}</span>
                </button>
              ) : null}

              <Link
                href="/dashboard"
                className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-semibold transition-colors"
              >
                Dashboard
              </Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  if (!plan) {
    return null;
  }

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
                  Personalized Learning Plan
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

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-10 space-y-6">
        {/* Practice Start Error Banner */}
        {practiceStartError && (
          <div
            role="alert"
            className="rounded-2xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/60 px-4 py-3 text-sm text-red-900 dark:text-red-200 flex items-center justify-between gap-3"
          >
            <span>{practiceStartError}</span>
          </div>
        )}

        {/* Inline Error Banner when refreshing fails while prior plan is visible */}
        {errorState && (
          <div
            role="alert"
            className="rounded-2xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 px-4 py-3 text-sm text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-3"
          >
            <span>{errorState.message}</span>
            <button
              type="button"
              onClick={() => void loadPriorities(selectedExamSlug)}
              disabled={isLoading}
              className="font-semibold underline hover:no-underline"
            >
              Try Again
            </button>
          </div>
        )}

        {/* Top Context & Exam Scope Header */}
        <section
          aria-labelledby="learning-plan-heading"
          className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs p-5 sm:p-6 space-y-4"
        >
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center space-x-2 text-blue-700 dark:text-blue-400">
                <Compass className="w-5 h-5" />
                <span className="text-xs font-bold uppercase tracking-wider">
                  Deterministic Study Guidance
                </span>
              </div>
              <h1
                id="learning-plan-heading"
                className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-slate-100"
              >
                Learning Plan for {plan.profile.displayName}
              </h1>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                Subjects ordered by priority for{' '}
                <strong className="text-slate-900 dark:text-slate-100">{plan.exam.name}</strong> (
                {formatTargetClassLabel(plan.exam.targetClass)}), based on evaluated attempts.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center space-x-2">
                <label
                  htmlFor="learning-plan-exam-select"
                  className="text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Exam
                </label>
                <select
                  id="learning-plan-exam-select"
                  value={selectedExamSlug}
                  onChange={(e) => {
                    const nextSlug = e.target.value;
                    setSelectedExamSlug(nextSlug);
                    void loadPriorities(nextSlug);
                  }}
                  className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 text-xs sm:text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  {SUPPORTED_EXAMS.map((ex) => (
                    <option key={ex.slug} value={ex.slug}>
                      {ex.label}
                    </option>
                  ))}
                </select>
              </div>

              <span className="inline-flex items-center px-3 py-1.5 rounded-full text-xs font-bold bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200">
                {formatTargetClassLabel(plan.profile.targetClass)}
              </span>

              <button
                type="button"
                onClick={() => void loadPriorities(selectedExamSlug)}
                disabled={isLoading}
                className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-semibold transition-colors disabled:opacity-60"
              >
                <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
                <span>{isLoading ? 'Refreshing...' : 'Refresh Plan'}</span>
              </button>
            </div>
          </div>

          {isLoading && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center space-x-2 text-xs sm:text-sm text-blue-700 dark:text-blue-300 pt-1"
            >
              <RefreshCw className="w-4 h-4 animate-spin" />
              <span>Updating learning priorities...</span>
            </div>
          )}

          {/* Priority Summary Counters */}
          <div
            role="region"
            aria-label="Priority summary counts"
            className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800"
          >
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800">
              <div className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                High Priority
              </div>
              <div className="text-2xl font-extrabold text-amber-950 dark:text-amber-100 mt-0.5">
                {plan.summary.needsAttentionCount}
              </div>
              <div className="text-[11px] text-amber-800 dark:text-amber-300">
                Needs attention
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Medium Priority
              </div>
              <div className="text-2xl font-extrabold text-slate-900 dark:text-slate-100 mt-0.5">
                {plan.summary.insufficientDataCount}
              </div>
              <div className="text-[11px] text-slate-600 dark:text-slate-400">
                Insufficient data / No baseline ({plan.summary.untouchedSubjectsCount} untouched)
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800">
              <div className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                Low Priority
              </div>
              <div className="text-2xl font-extrabold text-emerald-950 dark:text-emerald-100 mt-0.5">
                {plan.summary.onTrackCount}
              </div>
              <div className="text-[11px] text-emerald-800 dark:text-emerald-300">
                On track
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800">
              <div className="text-xs font-semibold text-blue-800 dark:text-blue-300">
                Curriculum Subjects
              </div>
              <div className="text-2xl font-extrabold text-blue-950 dark:text-blue-100 mt-0.5">
                {plan.summary.totalSubjects}
              </div>
              <div className="text-[11px] text-blue-800 dark:text-blue-300">
                Active targets: {plan.thresholds.accuracyThreshold}%+ accuracy /{' '}
                {plan.thresholds.scorePercentageThreshold}%+ score
              </div>
            </div>
          </div>

          <p className="text-xs text-slate-500 dark:text-slate-400">
            {plan.populationScope.freshnessBasis}
            {plan.populationScope.excludedLegacyUnattributedSubjects &&
              ` (${plan.populationScope.excludedLegacySubjectsCount} unattributed legacy group excluded from curriculum priorities.)`}
          </p>
        </section>

        {/* Empty Curriculum State */}
        {plan.subjects.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center space-y-3">
            <Compass className="w-9 h-9 text-slate-400 mx-auto" />
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              No active curriculum subjects found
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
              There are no active subjects configured for {plan.exam.name} (
              {formatTargetClassLabel(plan.exam.targetClass)}). Try selecting another exam above.
            </p>
          </div>
        ) : (
          /* Subject Priority Cards (rendered strictly in API-provided priority order) */
          <section aria-labelledby="prioritized-subjects-heading" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                id="prioritized-subjects-heading"
                className="text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100"
              >
                Recommended Subject Focus Order
              </h2>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Accuracy excludes skipped questions; score reflects total available marks.
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {plan.subjects.map((subj) => {
                const styles = getStatusStyles(subj.status);
                const safeActions = subj.recommendedPaperActions
                  .map((act) => ({
                    ...act,
                    safeHref: sanitizeLearningPlanHref(act.href),
                  }))
                  .filter(
                    (
                      act
                    ): act is typeof act & { readonly safeHref: string } => act.safeHref !== null
                  );

                return (
                  <article
                    key={subj.subjectId}
                    aria-label={`Priority ${subj.priorityRank}: ${subj.subjectName}`}
                    className={`bg-white dark:bg-slate-900 rounded-2xl border ${styles.borderClassName} shadow-xs p-5 flex flex-col justify-between space-y-4`}
                  >
                    <div className="space-y-3">
                      {/* Card Header */}
                      <div className="flex items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900">
                              Priority #{subj.priorityRank}
                            </span>
                            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                              {styles.tierLabel}
                            </span>
                          </div>
                          <h3 className="text-lg font-extrabold text-slate-900 dark:text-slate-100">
                            {subj.subjectName}
                          </h3>
                        </div>

                        <span
                          className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-full text-xs font-bold shrink-0 ${styles.badgeClassName}`}
                        >
                          {subj.status === 'NEEDS_ATTENTION' ? (
                            <AlertTriangle className="w-3.5 h-3.5" />
                          ) : subj.status === 'ON_TRACK' ? (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          ) : (
                            <HelpCircle className="w-3.5 h-3.5" />
                          )}
                          <span>{subj.recommendationLabel}</span>
                        </span>
                      </div>

                      {/* Why Prioritized */}
                      <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                        {subj.reason}
                      </p>

                      {/* Performance Evidence */}
                      {subj.evidence ? (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-xs">
                          <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70">
                            <div className="font-bold text-slate-900 dark:text-slate-100">
                              {subj.evidence.accuracyPercentage}%
                            </div>
                            <div className="text-slate-600 dark:text-slate-400">Accuracy</div>
                          </div>
                          <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70">
                            <div className="font-bold text-slate-900 dark:text-slate-100">
                              {subj.evidence.scorePercentage}%
                            </div>
                            <div className="text-slate-600 dark:text-slate-400">Avg Score</div>
                          </div>
                          <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70">
                            <div className="font-bold text-slate-900 dark:text-slate-100">
                              {subj.evidence.completedAttempts}
                            </div>
                            <div className="text-slate-600 dark:text-slate-400">Attempts</div>
                          </div>
                          <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70">
                            <div className="font-bold text-slate-900 dark:text-slate-100">
                              {subj.evidence.answeredQuestions}
                            </div>
                            <div className="text-slate-600 dark:text-slate-400">Answered</div>
                          </div>
                        </div>
                      ) : (
                        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300">
                          No completed attempts recorded yet. Complete{' '}
                          {plan.thresholds.minCompletedAttempts}+ attempts with{' '}
                          {plan.thresholds.minAnsweredQuestions}+ answered questions to unlock a
                          performance classification.
                        </div>
                      )}

                      {subj.evidence && !subj.hasBaseline && (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          More attempts needed: baseline requires at least{' '}
                          {plan.thresholds.minCompletedAttempts} completed attempts and{' '}
                          {plan.thresholds.minAnsweredQuestions} answered questions.
                        </p>
                      )}

                      {/* Aggregate Question Availability */}
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900 text-xs">
                        <span className="text-slate-700 dark:text-slate-300">
                          Published practice pool:{' '}
                          <strong className="text-slate-900 dark:text-slate-100">
                            {subj.availability.eligiblePublishedQuestionsCount}
                          </strong>{' '}
                          questions
                        </span>
                        <span className="text-blue-800 dark:text-blue-300 font-semibold">
                          {subj.availability.freshQuestionsCount} fresh / unseen
                        </span>
                      </div>
                    </div>

                    {/* Recommended Practice & Paper Actions */}
                    <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                      <div className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Recommended Next Step
                      </div>

                      {subj.availability.eligiblePublishedQuestionsCount > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleStartSubjectPractice(subj.subjectId)}
                          disabled={startingSubjectId !== null}
                          data-testid={`start-practice-${subj.subjectSlug}`}
                          className="w-full flex items-center justify-between gap-3 p-3 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white transition-colors"
                        >
                          <div className="text-left">
                            <div className="text-xs sm:text-sm font-bold">
                              {startingSubjectId === subj.subjectId
                                ? 'Starting Subject Practice...'
                                : `Practice ${subj.subjectName}`}
                            </div>
                            <div className="text-[11px] text-blue-100">
                              Focused 10-question drill • Server-timed &amp; graded
                            </div>
                          </div>
                          <span className="inline-flex items-center space-x-1 text-xs font-bold shrink-0">
                            <PlayCircle className="w-4 h-4" />
                            <span>Start</span>
                          </span>
                        </button>
                      )}

                      {safeActions.length > 0 ? (
                        <div className="space-y-2">
                          {safeActions.map((act) => (
                            <Link
                              key={`${act.actionType}-${act.paperId}`}
                              href={act.safeHref}
                              className="flex items-center justify-between gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-blue-400 dark:hover:border-blue-600 bg-slate-50/80 dark:bg-slate-800/50 hover:bg-blue-50/60 dark:hover:bg-blue-950/40 transition-colors group"
                            >
                              <div className="min-w-0">
                                <div className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                                  {act.title}
                                </div>
                                <div className="text-[11px] text-slate-600 dark:text-slate-400">
                                  {act.subjectQuestionCount} subject Qs • {act.totalQuestionCount}{' '}
                                  total • {act.durationMinutes} min
                                </div>
                              </div>

                              <span className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-lg bg-blue-700 group-hover:bg-blue-800 text-white text-xs font-semibold shrink-0">
                                {act.actionType === 'START_MOCK' ? (
                                  <>
                                    <PlayCircle className="w-3.5 h-3.5" />
                                    <span>Start Mock</span>
                                  </>
                                ) : (
                                  <>
                                    <BookOpen className="w-3.5 h-3.5" />
                                    <span>Practice Paper</span>
                                  </>
                                )}
                                <ArrowRight className="w-3.5 h-3.5" />
                              </span>
                            </Link>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-slate-500 dark:text-slate-400 italic">
                          No eligible published practice papers are currently available for{' '}
                          {subj.subjectName}.
                        </p>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
