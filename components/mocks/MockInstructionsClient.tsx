'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  ArrowLeft,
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
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { startAttemptSession } from '@/lib/cbtAttemptClient';
import { formatDurationTimer, formatTargetClassLabel } from '@/lib/utils';
import type {
  StudentMockAttemptState,
  StudentMockDetailDto,
  StudentMockLanguageCode,
} from '@/src/application/dto/studentMocks';

export interface MockDetailErrorState {
  readonly kind: 'session_expired' | 'forbidden' | 'not_found' | 'unavailable' | 'network';
  readonly message: string;
}

interface MockInstructionsClientProps {
  readonly initialDetail: StudentMockDetailDto | null;
  readonly initialError?: MockDetailErrorState | null;
  readonly paperId?: string;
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

export default function MockInstructionsClient({
  initialDetail,
  initialError = null,
  paperId,
}: MockInstructionsClientProps) {
  const router = useRouter();
  const [detail, setDetail] = useState<StudentMockDetailDto | null>(initialDetail);
  const [errorState, setErrorState] = useState<MockDetailErrorState | null>(initialError);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const startInFlightRef = useRef(false);

  const resolvedPaperId = detail?.mock.id ?? paperId ?? '';

  const refreshMockDetail = useCallback(
    async (targetPaperId: string) => {
      if (!targetPaperId) return;
      setIsRefreshing(true);
      try {
        const res = await fetch(`/api/student/mocks/${encodeURIComponent(targetPaperId)}`, {
          method: 'GET',
          cache: 'no-store',
        });

        if (res.status === 401) {
          setDetail(null);
          setActionError(null);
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
          const payload = (await res.json().catch(() => null)) as { error?: string } | null;
          setDetail(null);
          setErrorState({
            kind: 'forbidden',
            message:
              payload?.error ??
              'You do not have permission to access this mock test right now.',
          });
          return;
        }

        if (res.status === 404) {
          const payload = (await res.json().catch(() => null)) as { error?: string } | null;
          setDetail(null);
          setErrorState({
            kind: 'not_found',
            message:
              payload?.error ??
              'This mock test is no longer published or available for your class.',
          });
          return;
        }

        if (!res.ok) {
          setErrorState({
            kind: 'unavailable',
            message: 'We could not load this mock test right now. Please try again shortly.',
          });
          return;
        }

        const loaded = (await res.json()) as StudentMockDetailDto;
        setDetail(loaded);
        setErrorState(null);
        setElapsedSeconds(0);
      } catch {
        setActionError('Unable to reach the server right now. Check your connection and try again.');
      } finally {
        setIsRefreshing(false);
      }
    },
    [router]
  );

  // Live countdown ticker for an active attempt and auto-refresh upon deadline expiry
  const activeRemainingSeconds = detail?.mock.activeAttempt?.remainingSeconds ?? null;

  useEffect(() => {
    if (activeRemainingSeconds === null) {
      return;
    }

    const interval = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);

    const expiryTimer = resolvedPaperId
      ? window.setTimeout(() => {
          void refreshMockDetail(resolvedPaperId);
        }, Math.max(0, activeRemainingSeconds) * 1000 + 250)
      : null;

    return () => {
      window.clearInterval(interval);
      if (expiryTimer !== null) {
        window.clearTimeout(expiryTimer);
      }
    };
  }, [activeRemainingSeconds, refreshMockDetail, resolvedPaperId]);

  // Proactively revalidate if the student session expires while confirmation is open
  useEffect(() => {
    const serverTime = detail?.serverTime;
    const sessionExpiresAt = detail?.profile.sessionExpiresAt;
    if (!serverTime || !sessionExpiresAt || !resolvedPaperId) return;

    const serverMs = Date.parse(serverTime);
    const expiryMs = Date.parse(sessionExpiresAt);
    if (!Number.isFinite(serverMs) || !Number.isFinite(expiryMs)) return;

    const remainingSessionMs = Math.max(0, expiryMs - serverMs);
    const delayMs = Math.min(remainingSessionMs + 250, 2_147_483_647);
    const sessionTimer = window.setTimeout(() => {
      void refreshMockDetail(resolvedPaperId);
    }, delayMs);

    return () => {
      window.clearTimeout(sessionTimer);
    };
  }, [detail?.serverTime, detail?.profile.sessionExpiresAt, refreshMockDetail, resolvedPaperId]);

  const handleLogout = async () => {
    setIsSigningOut(true);
    try {
      await fetch('/api/auth/student/logout', { method: 'POST' });
    } catch {
      // Proceed cleanly to login
    } finally {
      setIsSigningOut(false);
      router.push('/login?signedOut=1');
      router.refresh();
    }
  };

  const handleStartOrResume = async () => {
    if (startInFlightRef.current || !detail) return;

    const isResume = detail.mock.attemptState === 'in_progress' && Boolean(detail.mock.activeAttempt);
    if (!isResume && !confirmed) {
      return;
    }

    startInFlightRef.current = true;
    setIsStarting(true);
    setActionError(null);

    try {
      const outcome = await startAttemptSession(detail.mock.id, fetch, {
        intent: isResume ? 'resume' : 'start',
        expectedAttemptId: isResume ? detail.mock.activeAttempt?.attemptId : undefined,
      });

      if (outcome.kind === 'active') {
        router.push(`/test/${detail.mock.id}`);
        return;
      }

      if (outcome.kind === 'unauthenticated') {
        setDetail(null);
        setErrorState({
          kind: 'session_expired',
          message:
            'Your study session expired before starting the mock. Please sign in again.',
        });
        router.replace('/login?reason=session_expired');
        router.refresh();
        startInFlightRef.current = false;
        setIsStarting(false);
        return;
      }

      if (outcome.kind === 'error' && outcome.status === 404) {
        setDetail(null);
        setErrorState({
          kind: 'not_found',
          message:
            outcome.message ||
            'This mock test is no longer published or visible for your account.',
        });
        startInFlightRef.current = false;
        setIsStarting(false);
        return;
      }

      if (outcome.kind === 'error' && outcome.status === 422) {
        setActionError(
          outcome.message ||
            'Your previous attempt time has expired and was submitted. Updating mock status...'
        );
        await refreshMockDetail(detail.mock.id);
        startInFlightRef.current = false;
        setIsStarting(false);
        return;
      }

      if (outcome.kind === 'error') {
        setActionError(outcome.message || 'Could not start this mock test. Please try again.');
        startInFlightRef.current = false;
        setIsStarting(false);
        return;
      }

      setActionError(
        'Exam session service is temporarily unavailable. Please try again in a moment.'
      );
      startInFlightRef.current = false;
      setIsStarting(false);
    } catch {
      setActionError('Unable to reach the exam server. Please check your connection and try again.');
      startInFlightRef.current = false;
      setIsStarting(false);
    }
  };

  if (errorState && !detail) {
    const isAuthPaused = errorState.kind === 'forbidden';
    const isExpired = errorState.kind === 'session_expired';

    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
        <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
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
                  : 'Mock Test Unavailable'}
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
              ) : (
                <>
                  {(errorState.kind === 'unavailable' || errorState.kind === 'network') &&
                    resolvedPaperId && (
                      <button
                        type="button"
                        onClick={() => void refreshMockDetail(resolvedPaperId)}
                        disabled={isRefreshing}
                        className="inline-flex items-center justify-center space-x-2 px-5 py-2.5 min-h-[44px] rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-semibold transition-colors"
                      >
                        <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
                        <span>{isRefreshing ? 'Loading...' : 'Try Again'}</span>
                      </button>
                    )}
                  <Link
                    href="/mocks"
                    className="inline-flex items-center justify-center px-5 py-2.5 min-h-[44px] rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold transition-colors"
                  >
                    Back to Mock Tests
                  </Link>
                </>
              )}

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

  if (!detail) {
    return null;
  }

  const { profile, mock, instructions } = detail;
  const stateBadge = formatStateBadge(mock.attemptState);
  const isResume = mock.attemptState === 'in_progress' && Boolean(mock.activeAttempt);
  const liveRemaining = mock.activeAttempt
    ? Math.max(0, mock.activeAttempt.remainingSeconds - elapsedSeconds)
    : 0;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
      {/* Navigation Header */}
      <header className="sticky top-0 z-20 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link href="/dashboard" className="flex items-center space-x-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-700 text-white flex items-center justify-center shadow-xs shrink-0">
              <GraduationCap className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <span className="font-extrabold text-slate-900 dark:text-slate-100 text-lg tracking-tight block leading-none">
                ExamPortal
              </span>
              <span className="text-xs text-slate-600 dark:text-slate-400">
                Mock Instructions
              </span>
            </div>
          </Link>

          <nav aria-label="Student navigation" className="flex items-center space-x-2 sm:space-x-3">
            <Link
              href="/dashboard"
              className="inline-flex items-center space-x-1.5 px-3 py-2 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-sm font-medium transition-colors"
            >
              <LayoutDashboard className="w-4 h-4 text-slate-600 dark:text-slate-400" />
              <span className="sr-only sm:not-sr-only">Dashboard</span>
            </Link>

            <Link
              href="/mocks"
              className="inline-flex items-center space-x-1.5 px-3 py-2 min-h-[44px] rounded-xl border border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-200 text-sm font-semibold transition-colors"
            >
              <Sparkles className="w-4 h-4" />
              <span>Mock Tests</span>
            </Link>

            <Link
              href="/bookmarks"
              className="inline-flex items-center space-x-1.5 px-3 py-2 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-sm font-medium transition-colors"
            >
              <Bookmark className="w-4 h-4 text-slate-600 dark:text-slate-400" />
              <span className="sr-only md:not-sr-only">Bookmarks</span>
            </Link>

            <button
              type="button"
              onClick={handleLogout}
              disabled={isSigningOut}
              className="inline-flex items-center space-x-1.5 px-3.5 py-2 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-sm font-medium transition-colors disabled:opacity-60"
            >
              <LogOut className="w-4 h-4" />
              <span>{isSigningOut ? 'Signing out...' : 'Log Out'}</span>
            </button>
          </nav>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        <div>
          <Link
            href="/mocks"
            className="inline-flex items-center space-x-1.5 text-sm font-semibold text-blue-700 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Mock Tests</span>
          </Link>
        </div>

        {/* Mock Overview Card */}
        <section
          aria-labelledby="mock-title-heading"
          className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs p-6 space-y-5"
        >
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider px-2.5 py-1 rounded-md bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-200">
                  {mock.examName ?? 'Mock Test'}
                </span>
                <span
                  className={`text-xs font-bold px-2.5 py-1 rounded-full ${stateBadge.className}`}
                >
                  {stateBadge.label}
                </span>
                <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200">
                  {formatTargetClassLabel(mock.targetClass)}
                </span>
                <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200">
                  {formatLanguageLabel(instructions.languageCode)}
                </span>
              </div>

              <h1
                id="mock-title-heading"
                className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-slate-100 tracking-tight"
              >
                {mock.title}
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Candidate: <strong className="text-slate-900 dark:text-slate-100">{profile.displayName}</strong> ({formatTargetClassLabel(profile.targetClass)})
              </p>
            </div>
          </div>

          {/* Exam Blueprint Summary Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              <div className="text-xs font-medium text-slate-600 dark:text-slate-400">Duration</div>
              <div className="text-lg font-extrabold text-slate-900 dark:text-slate-100 mt-0.5">
                {instructions.durationMinutes} min
              </div>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              <div className="text-xs font-medium text-slate-600 dark:text-slate-400">Questions</div>
              <div className="text-lg font-extrabold text-slate-900 dark:text-slate-100 mt-0.5">
                {instructions.questionCount} Qs
              </div>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              <div className="text-xs font-medium text-slate-600 dark:text-slate-400">Total Marks</div>
              <div className="text-lg font-extrabold text-slate-900 dark:text-slate-100 mt-0.5">
                {instructions.totalMarks}
              </div>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              <div className="text-xs font-medium text-slate-600 dark:text-slate-400">Negative Marking</div>
              <div className="text-lg font-extrabold text-slate-900 dark:text-slate-100 mt-0.5">
                {instructions.negativeMarkingEnabled ? 'Enabled' : 'None'}
              </div>
            </div>
          </div>

          {/* Sections & Ordering Policy */}
          <div className="flex flex-wrap items-center gap-2">
            {instructions.sections.length > 0 && (
              <>
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Sections:
                </span>
                {instructions.sections.map((section) => (
                  <span
                    key={section}
                    className="text-xs font-semibold px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200"
                  >
                    {section}
                  </span>
                ))}
              </>
            )}
            <span className="text-xs font-medium px-2.5 py-1 rounded-md bg-blue-50 dark:bg-blue-950/60 text-blue-900 dark:text-blue-200">
              {instructions.shuffleQuestions ? 'Shuffled questions' : 'Fixed question order'}
            </span>
            <span className="text-xs font-medium px-2.5 py-1 rounded-md bg-blue-50 dark:bg-blue-950/60 text-blue-900 dark:text-blue-200">
              {instructions.shuffleOptions ? 'Shuffled options' : 'Fixed option order'}
            </span>
          </div>

          {/* Completed Attempt Summary (if any) */}
          {mock.completedAttemptCount > 0 && mock.latestResult && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-sm text-emerald-950 dark:text-emerald-100">
              <div className="flex flex-wrap items-center gap-4">
                <div className="inline-flex items-center space-x-1.5 font-semibold">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-300" />
                  <span>
                    {mock.completedAttemptCount}{' '}
                    {mock.completedAttemptCount === 1 ? 'completed attempt' : 'completed attempts'}
                  </span>
                </div>
                <div>
                  <span className="text-emerald-800 dark:text-emerald-300">Best Score: </span>
                  <strong>{mock.bestPercentage !== null ? `${mock.bestPercentage}%` : '—'}</strong>
                </div>
                <div>
                  <span className="text-emerald-800 dark:text-emerald-300">Latest Score: </span>
                  <strong>
                    {mock.latestResult.totalScore}/{mock.latestResult.maxScore} (
                    {mock.latestResult.percentage}%)
                  </strong>
                </div>
              </div>
              <Link
                href={`/results/${mock.latestResult.attemptId}`}
                className="inline-flex items-center space-x-1.5 px-3.5 py-2 min-h-[40px] rounded-xl bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 text-emerald-900 dark:text-emerald-200 font-semibold text-xs hover:bg-emerald-100 dark:hover:bg-emerald-900/60 transition-colors"
              >
                <Award className="w-4 h-4" />
                <span>View Result</span>
              </Link>
            </div>
          )}
        </section>

        {/* Instructions & Rules */}
        <section
          aria-labelledby="instructions-heading"
          className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs p-6 space-y-4"
        >
          <div className="flex items-center space-x-2">
            <BookOpen className="w-5 h-5 text-blue-700 dark:text-blue-400" />
            <h2
              id="instructions-heading"
              className="text-lg font-bold text-slate-900 dark:text-slate-100"
            >
              Instructions &amp; Rules
            </h2>
          </div>

          <ul className="space-y-2.5 text-sm text-slate-700 dark:text-slate-300 list-disc pl-5 leading-relaxed">
            {instructions.rules.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
        </section>

        {/* Active Attempt Resume OR Confirmation & Start */}
        <section
          aria-labelledby="start-workflow-heading"
          className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs p-6 space-y-4"
        >
          <h2 id="start-workflow-heading" className="text-lg font-bold text-slate-900 dark:text-slate-100">
            {isResume ? 'Resume Your In-Progress Attempt' : 'Confirm & Begin Examination'}
          </h2>

          {actionError && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/50 p-4 flex items-start space-x-3 text-sm text-red-900 dark:text-red-200"
            >
              <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-red-700 dark:text-red-300" />
              <span>{actionError}</span>
            </div>
          )}

          {isResume && mock.activeAttempt ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 text-sm text-amber-900 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div className="inline-flex items-center space-x-2 font-bold">
                  <Clock className="w-4 h-4 shrink-0" />
                  <span>Time left: {formatDurationTimer(liveRemaining)}</span>
                </div>
                <div className="font-semibold">
                  {mock.activeAttempt.answeredCount}{' '}
                  {mock.activeAttempt.answeredCount === 1 ? 'question saved' : 'questions saved'}
                </div>
              </div>

              <p className="text-xs text-slate-600 dark:text-slate-400">
                Your frozen question and option order from when this attempt started will be restored along with all server-saved answers.
              </p>

              <div className="flex flex-col sm:flex-row gap-3">
                <button
                  type="button"
                  onClick={() => void handleStartOrResume()}
                  disabled={isStarting}
                  className="inline-flex items-center justify-center space-x-2 px-6 py-3 min-h-[44px] rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white font-bold text-sm transition-colors"
                >
                  <PlayCircle className="w-4 h-4" />
                  <span>{isStarting ? 'Resuming Mock...' : 'Resume Mock'}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <label
                htmlFor="mock-instructions-confirm"
                className="flex items-start space-x-3 p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 cursor-pointer"
              >
                <input
                  id="mock-instructions-confirm"
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                  disabled={isStarting}
                  className="mt-0.5 h-5 w-5 rounded border-slate-400 text-blue-700 focus:ring-2 focus:ring-blue-600 shrink-0"
                />
                <span className="text-sm font-medium text-slate-900 dark:text-slate-100 leading-snug">
                  I have read and understood the examination instructions, including the server-authoritative timer and zero grace period auto-submission rule.
                </span>
              </label>

              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                <button
                  type="button"
                  onClick={() => void handleStartOrResume()}
                  disabled={!confirmed || isStarting}
                  className="inline-flex items-center justify-center space-x-2 px-6 py-3 min-h-[44px] rounded-xl bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 disabled:text-slate-700 dark:disabled:bg-slate-800 dark:disabled:text-slate-400 disabled:cursor-not-allowed text-white font-bold text-sm transition-colors"
                >
                  <span>{isStarting ? 'Starting Mock...' : 'Start Mock'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>

                <div className="inline-flex items-center space-x-1.5 text-xs text-slate-600 dark:text-slate-400">
                  <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                  <span>Protected by server-managed attempt timing</span>
                </div>
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
