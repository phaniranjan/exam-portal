'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Award,
  CheckCircle2,
  Clock,
  Compass,
  HelpCircle,
  RefreshCw,
  Send,
  XCircle,
} from 'lucide-react';
import { MathText } from '@/components/exam/MathText';
import { getDisplayOptionOrder } from '@/lib/optionOrder';
import type {
  PracticeSessionBundleDto,
  PracticeSessionEvaluatedReviewDto,
} from '@/src/application/dto/studentPracticeSessions';

export interface PracticeSessionClientError {
  readonly kind: 'not_found' | 'forbidden' | 'unavailable';
  readonly message: string;
}

interface SubjectPracticeSessionClientProps {
  readonly sessionId?: string;
  readonly initialBundle: PracticeSessionBundleDto | null;
  readonly initialError?: PracticeSessionClientError | null;
}

function formatRemainingTime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatTimeTaken(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins <= 0) return `${secs}s`;
  return `${mins}m ${secs}s`;
}

export default function SubjectPracticeSessionClient({
  sessionId,
  initialBundle,
  initialError = null,
}: SubjectPracticeSessionClientProps) {
  const router = useRouter();
  const [bundle, setBundle] = useState<PracticeSessionBundleDto | null>(initialBundle);
  const [clientError, setClientError] = useState<PracticeSessionClientError | null>(
    initialError
  );
  const [isBootstrapping, setIsBootstrapping] = useState<boolean>(
    !initialBundle && initialError?.kind === 'unavailable' && Boolean(sessionId)
  );
  const [review, setReview] = useState<PracticeSessionEvaluatedReviewDto | null>(
    initialBundle?.review ?? null
  );
  const [responses, setResponses] = useState<Record<string, string>>(
    initialBundle?.responses ? { ...initialBundle.responses } : {}
  );
  const [syncVersion, setSyncVersion] = useState<number>(
    initialBundle?.lastSyncVersion ?? 0
  );
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [syncState, setSyncState] = useState<'idle' | 'saving' | 'saved' | 'error'>(
    'idle'
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const serverOffsetMsRef = useRef<number>(0);
  const syncVersionRef = useRef<number>(initialBundle?.lastSyncVersion ?? 0);
  const responsesRef = useRef<Record<string, string>>(
    initialBundle?.responses ? { ...initialBundle.responses } : {}
  );
  const submitIdempotencyKeyRef = useRef<string>(
    initialBundle ? `practice-sub-${initialBundle.sessionId}` : 'practice-sub-init'
  );
  const isSubmittingRef = useRef<boolean>(false);
  const autoExpiredTriggeredRef = useRef<boolean>(false);

  const computeRemainingSeconds = useCallback((b: PracticeSessionBundleDto | null) => {
    if (!b || b.status === 'EVALUATED') return 0;
    const approxServerNowMs = Date.now() + serverOffsetMsRef.current;
    const expiresMs = Date.parse(b.expiresAt);
    return Math.max(0, Math.floor((expiresMs - approxServerNowMs) / 1000));
  }, []);

  const [remainingSeconds, setRemainingSeconds] = useState<number>(() => {
    if (!initialBundle || initialBundle.status === 'EVALUATED') return 0;
    return Math.max(
      0,
      Math.floor(
        (Date.parse(initialBundle.expiresAt) - Date.parse(initialBundle.serverTime)) / 1000
      )
    );
  });

  const performSync = useCallback(
    async (nextResponses: Record<string, string>): Promise<boolean> => {
      if (!bundle || review || bundle.status !== 'IN_PROGRESS' || !bundle.activeSessionToken) {
        return false;
      }

      setSyncState('saving');
      setActionError(null);

      try {
        const res = await fetch(`/api/student/practice-sessions/${bundle.sessionId}/sync`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionToken: bundle.activeSessionToken,
            expectedSyncVersion: syncVersionRef.current,
            responses: nextResponses,
          }),
        });

        if (res.status === 401) {
          router.replace('/login?reason=session_expired');
          return false;
        }

        if (res.status === 422) {
          setSyncState('error');
          if (!autoExpiredTriggeredRef.current) {
            autoExpiredTriggeredRef.current = true;
          }
          return false;
        }

        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as { error?: string };
          setSyncState('error');
          setActionError(payload.error ?? 'Could not save your answer. Please retry.');
          return false;
        }

        const data = (await res.json()) as {
          lastSyncVersion: number;
          syncedAt: string;
        };
        syncVersionRef.current = data.lastSyncVersion;
        setSyncVersion(data.lastSyncVersion);
        serverOffsetMsRef.current = Date.parse(data.syncedAt) - Date.now();
        setSyncState('saved');
        return true;
      } catch {
        setSyncState('error');
        setActionError('Network error while saving answers. Your answers remain on screen.');
        return false;
      }
    },
    [bundle, review, router]
  );

  const performSubmit = useCallback(
    async (isExpiryAutoSubmit: boolean) => {
      if (!bundle || review || isSubmittingRef.current) return;
      isSubmittingRef.current = true;
      setIsSubmitting(true);
      setActionError(null);

      try {
        const res = await fetch(`/api/student/practice-sessions/${bundle.sessionId}/submit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionToken: bundle.activeSessionToken ?? undefined,
            idempotencyKey: submitIdempotencyKeyRef.current,
            responses: isExpiryAutoSubmit ? undefined : responsesRef.current,
          }),
        });

        if (res.status === 401) {
          router.replace('/login?reason=session_expired');
          return;
        }

        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as { error?: string };
          setActionError(payload.error ?? 'Could not submit practice session.');
          return;
        }

        const evaluated = (await res.json()) as PracticeSessionEvaluatedReviewDto;
        setReview(evaluated);
        setBundle((prev) => (prev ? { ...prev, status: 'EVALUATED', review: evaluated } : prev));
      } catch {
        setActionError('Network error while submitting practice session. Please try again.');
      } finally {
        isSubmittingRef.current = false;
        setIsSubmitting(false);
      }
    },
    [bundle, review, router]
  );

  useEffect(() => {
    if (bundle || clientError?.kind !== 'unavailable' || !sessionId) {
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/student/practice-sessions/${encodeURIComponent(sessionId)}`, {
          method: 'GET',
          cache: 'no-store',
        });
        if (cancelled) return;
        if (res.status === 401) {
          router.replace('/login?reason=session_expired');
          return;
        }
        if (!res.ok) {
          setIsBootstrapping(false);
          return;
        }
        const loaded = (await res.json()) as PracticeSessionBundleDto;
        if (cancelled) return;
        serverOffsetMsRef.current = Date.parse(loaded.serverTime) - Date.now();
        syncVersionRef.current = loaded.lastSyncVersion;
        responsesRef.current = { ...loaded.responses };
        submitIdempotencyKeyRef.current = `practice-sub-${loaded.sessionId}`;
        setSyncVersion(loaded.lastSyncVersion);
        setResponses({ ...loaded.responses });
        setReview(loaded.review);
        setClientError(null);
        setBundle(loaded);
        setRemainingSeconds(computeRemainingSeconds(loaded));
      } catch {
        // Keep unavailable fallback UI
      } finally {
        if (!cancelled) {
          setIsBootstrapping(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [bundle, clientError, computeRemainingSeconds, router, sessionId]);

  useEffect(() => {
    if (!bundle || review || bundle.status !== 'IN_PROGRESS') {
      return;
    }

    serverOffsetMsRef.current = Date.parse(bundle.serverTime) - Date.now();

    const tick = () => {
      const rem = computeRemainingSeconds(bundle);
      setRemainingSeconds(rem);
      if (rem <= 0 && !autoExpiredTriggeredRef.current && !isSubmittingRef.current) {
        autoExpiredTriggeredRef.current = true;
        void performSubmit(true);
      }
    };

    tick();
    const timerId = window.setInterval(tick, 1000);
    return () => window.clearInterval(timerId);
  }, [bundle, review, computeRemainingSeconds, performSubmit]);

  const handleSelectOption = useCallback(
    (questionId: string, canonicalOption: string) => {
      if (review || isSubmittingRef.current) return;
      const next = { ...responsesRef.current, [questionId]: canonicalOption };
      responsesRef.current = next;
      setResponses(next);
      void performSync(next);
    },
    [performSync, review]
  );

  const handleClearOption = useCallback(
    (questionId: string) => {
      if (review || isSubmittingRef.current) return;
      const next = { ...responsesRef.current };
      delete next[questionId];
      responsesRef.current = next;
      setResponses(next);
      void performSync(next);
    },
    [performSync, review]
  );

  const currentQuestion = useMemo(() => {
    if (!bundle || bundle.questions.length === 0) return null;
    const boundedIdx = Math.max(0, Math.min(currentIndex, bundle.questions.length - 1));
    return bundle.questions[boundedIdx] ?? null;
  }, [bundle, currentIndex]);

  if (isBootstrapping) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center px-4">
        <div className="text-sm font-medium text-slate-600 dark:text-slate-300">
          Loading practice session...
        </div>
      </div>
    );
  }

  if (clientError || !bundle) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col justify-center px-4 py-12">
        <div className="max-w-lg w-full mx-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 sm:p-8 text-center space-y-4 shadow-xs">
          <div className="w-12 h-12 rounded-2xl bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-extrabold text-slate-900 dark:text-slate-100">
            Practice Session Unavailable
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {clientError?.message ?? 'This practice session could not be loaded.'}
          </p>
          <div className="pt-2 flex justify-center gap-3">
            <Link
              href="/learning-plan"
              className="inline-flex items-center space-x-1.5 px-4 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back to Learning Plan</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (review) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
        <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 sticky top-0 z-20">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center space-x-2">
              <Compass className="w-5 h-5 text-blue-700 dark:text-blue-400" />
              <div>
                <span className="text-xs font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400 block">
                  {review.examName} • Class {review.targetClass}
                </span>
                <span className="font-extrabold text-slate-900 dark:text-slate-100 text-base">
                  {review.subjectName} Practice Results
                </span>
              </div>
            </div>

            <Link
              href="/learning-plan"
              className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back to Learning Plan</span>
            </Link>
          </div>
        </header>

        <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
          <section
            aria-labelledby="practice-result-summary"
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4 shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="inline-flex items-center space-x-1.5 text-emerald-700 dark:text-emerald-400 text-xs font-bold uppercase tracking-wider">
                  <Award className="w-4 h-4" />
                  <span>Practice Evaluated</span>
                </div>
                <h1
                  id="practice-result-summary"
                  className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-slate-100 mt-1"
                >
                  {review.score} / {review.maxScore} Marks ({review.percentage}%)
                </h1>
              </div>

              <span className="px-3 py-1 rounded-full text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200">
                {review.submissionReason === 'TIME_EXPIRED'
                  ? 'Auto-submitted on timer expiry'
                  : 'Submitted by student'}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-center">
              <div className="p-3 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-100 dark:border-blue-900">
                <div className="text-lg font-extrabold text-blue-900 dark:text-blue-100">
                  {review.accuracy}%
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-400">Accuracy</div>
              </div>
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-100 dark:border-emerald-900">
                <div className="text-lg font-extrabold text-emerald-900 dark:text-emerald-100">
                  {review.correctCount}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-400">Correct</div>
              </div>
              <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-100 dark:border-red-900">
                <div className="text-lg font-extrabold text-red-900 dark:text-red-100">
                  {review.incorrectCount}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-400">Incorrect</div>
              </div>
              <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/70">
                <div className="text-lg font-extrabold text-slate-900 dark:text-slate-100">
                  {review.unansweredCount}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-400">Unanswered</div>
              </div>
              <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/70">
                <div className="text-lg font-extrabold text-slate-900 dark:text-slate-100">
                  {formatTimeTaken(review.timeTakenSeconds)}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-400">Time Taken</div>
              </div>
            </div>
          </section>

          <section aria-labelledby="practice-answer-review" className="space-y-4">
            <h2
              id="practice-answer-review"
              className="text-lg font-extrabold text-slate-900 dark:text-slate-100"
            >
              Question-by-Question Answer Review
            </h2>

            <div className="space-y-4">
              {review.items.map((item, idx) => {
                const optionOrder = getDisplayOptionOrder(item.displayedOptionOrder);
                return (
                  <article
                    key={item.questionId}
                    className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-3 shadow-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Question {idx + 1} • {item.maxMarks} Marks
                      </span>

                      {item.status === 'correct' ? (
                        <span className="inline-flex items-center space-x-1 text-xs font-bold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-900 dark:bg-emerald-950/70 dark:text-emerald-200">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Correct (+{item.marksAwarded})</span>
                        </span>
                      ) : item.status === 'incorrect' ? (
                        <span className="inline-flex items-center space-x-1 text-xs font-bold px-2.5 py-1 rounded-full bg-red-100 text-red-900 dark:bg-red-950/70 dark:text-red-200">
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Incorrect (0)</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center space-x-1 text-xs font-bold px-2.5 py-1 rounded-full bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                          <HelpCircle className="w-3.5 h-3.5" />
                          <span>Unanswered (0)</span>
                        </span>
                      )}
                    </div>

                    <div className="text-sm sm:text-base font-medium text-slate-900 dark:text-slate-100">
                      <MathText text={item.questionText} />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
                      {optionOrder.map((optKey, optIdx) => {
                        const optLabel = String.fromCharCode(65 + optIdx);
                        const isSelected = item.selectedOption === optKey;
                        const isAnswer = item.correctOption === optKey;
                        return (
                          <div
                            key={optKey}
                            className={`p-3 rounded-xl border text-sm ${
                              isAnswer
                                ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/40 text-emerald-950 dark:text-emerald-100'
                                : isSelected
                                  ? 'border-red-400 bg-red-50/70 dark:bg-red-950/40 text-red-950 dark:text-red-100'
                                  : 'border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/40 text-slate-800 dark:text-slate-200'
                            }`}
                          >
                            <span className="font-bold mr-2">{optLabel}.</span>
                            <MathText text={item.options[optKey] ?? ''} />
                            {isAnswer && (
                              <span className="ml-2 text-xs font-bold text-emerald-700 dark:text-emerald-300">
                                (Correct Answer)
                              </span>
                            )}
                            {isSelected && !isAnswer && (
                              <span className="ml-2 text-xs font-bold text-red-700 dark:text-red-300">
                                (Your Choice)
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {item.explanation && (
                      <div className="p-3 rounded-xl bg-blue-50/80 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900 text-xs sm:text-sm text-slate-800 dark:text-slate-200">
                        <strong className="block text-blue-900 dark:text-blue-200 mb-1">
                          Explanation
                        </strong>
                        <MathText text={item.explanation} />
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </section>
        </main>
      </div>
    );
  }

  const answeredCount = Object.keys(responses).length;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="text-xs font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400 block">
              {bundle.examName} • Class {bundle.targetClass}
            </span>
            <h1 className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-slate-100">
              {bundle.subjectName} Practice
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <span
              className="text-xs font-semibold text-slate-600 dark:text-slate-400"
              aria-live="polite"
            >
              {syncState === 'saving'
                ? 'Saving...'
                : syncState === 'saved'
                  ? `Saved (v${syncVersion})`
                  : syncState === 'error'
                    ? 'Save retry needed'
                    : `${answeredCount}/${bundle.questionCount} answered`}
            </span>

            <div
              data-testid="practice-timer"
              className={`inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl border text-sm font-bold tabular-nums ${
                remainingSeconds <= 60
                  ? 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/60 dark:text-red-200'
                  : 'border-slate-200 bg-slate-100 text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100'
              }`}
            >
              <Clock className="w-4 h-4" />
              <span>{formatRemainingTime(remainingSeconds)}</span>
            </div>

            <button
              type="button"
              onClick={() => void performSubmit(false)}
              disabled={isSubmitting}
              data-testid="submit-practice-btn"
              className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-semibold transition-colors"
            >
              <Send className="w-4 h-4" />
              <span>{isSubmitting ? 'Submitting...' : 'Submit Practice'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-6 grid grid-cols-1 lg:grid-cols-4 gap-6">
        <div className="lg:col-span-3 space-y-4">
          {actionError && (
            <div
              role="alert"
              className="rounded-2xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/60 px-4 py-3 text-sm text-red-900 dark:text-red-200 flex items-center justify-between gap-3"
            >
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => void performSync(responsesRef.current)}
                className="inline-flex items-center space-x-1 font-bold underline"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry Save</span>
              </button>
            </div>
          )}

          {currentQuestion && (
            <section
              aria-label={`Question ${currentIndex + 1} of ${bundle.questionCount}`}
              className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-5 shadow-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
                  Question {currentIndex + 1} of {bundle.questionCount}
                </span>
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  {currentQuestion.marks} Marks
                </span>
              </div>

              <div className="text-base sm:text-lg font-medium text-slate-900 dark:text-slate-100 leading-relaxed">
                <MathText text={currentQuestion.questionText} />
              </div>

              <div className="space-y-2.5" role="radiogroup" aria-label="Answer options">
                {getDisplayOptionOrder(
                  bundle.questionOptionOrders[currentQuestion.id]
                ).map((canonicalOpt, optIdx) => {
                  const displayLabel = String.fromCharCode(65 + optIdx);
                  const isSelected = responses[currentQuestion.id] === canonicalOpt;
                  return (
                    <button
                      key={canonicalOpt}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      data-testid={`practice-option-${canonicalOpt}`}
                      onClick={() => handleSelectOption(currentQuestion.id, canonicalOpt)}
                      className={`w-full text-left p-3.5 rounded-xl border transition-colors flex items-start space-x-3 ${
                        isSelected
                          ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-950 dark:text-blue-100'
                          : 'border-slate-200 dark:border-slate-700 hover:border-blue-300 dark:hover:border-blue-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      <span
                        className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 ${
                          isSelected
                            ? 'bg-blue-700 text-white'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {displayLabel}
                      </span>
                      <span className="text-sm sm:text-base pt-0.5">
                        <MathText text={currentQuestion.options[canonicalOpt] ?? ''} />
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => handleClearOption(currentQuestion.id)}
                  disabled={!responses[currentQuestion.id]}
                  className="text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-40"
                >
                  Clear Response
                </button>

                <div className="flex items-center space-x-2">
                  <button
                    type="button"
                    onClick={() => setCurrentIndex((idx) => Math.max(0, idx - 1))}
                    disabled={currentIndex === 0}
                    className="inline-flex items-center space-x-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-40"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>Previous</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setCurrentIndex((idx) =>
                        Math.min(bundle.questions.length - 1, idx + 1)
                      )
                    }
                    disabled={currentIndex >= bundle.questions.length - 1}
                    className="inline-flex items-center space-x-1 px-3 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs sm:text-sm font-semibold disabled:opacity-40"
                  >
                    <span>Next</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </section>
          )}
        </div>

        <aside
          aria-label="Practice question palette"
          className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 h-fit shadow-xs"
        >
          <h2 className="text-sm font-extrabold text-slate-900 dark:text-slate-100">
            Question Palette
          </h2>

          <div className="grid grid-cols-5 gap-2">
            {bundle.questions.map((q, idx) => {
              const isCurrent = idx === currentIndex;
              const isAnswered = Boolean(responses[q.id]);
              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => setCurrentIndex(idx)}
                  aria-label={`Jump to question ${idx + 1}`}
                  className={`h-9 rounded-lg text-xs font-bold border transition-colors ${
                    isCurrent
                      ? 'ring-2 ring-blue-600 border-blue-600'
                      : 'border-slate-200 dark:border-slate-700'
                  } ${
                    isAnswered
                      ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200'
                      : 'bg-slate-50 text-slate-800 dark:bg-slate-800 dark:text-slate-200'
                  }`}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>

          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
            <Link
              href="/learning-plan"
              className="inline-flex items-center space-x-1 text-blue-700 dark:text-blue-400 font-semibold hover:underline"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Return to Learning Plan</span>
            </Link>
          </div>
        </aside>
      </main>
    </div>
  );
}
