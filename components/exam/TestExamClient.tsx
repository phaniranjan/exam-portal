'use client';

import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { useCBT } from '@/hooks/useCBT';
import { resolveDisplayedOptionLabel } from '@/lib/optionOrder';
import {
  executeExpirySubmitFlow,
  executeManualSubmitFlow,
  startAttemptSession,
  submitDevDemoPaper,
  syncAttemptSession,
  type ClientAttemptSession,
  type ResponseSnapshot,
} from '@/lib/cbtAttemptClient';
import TimerHeader from '@/components/exam/TimerHeader';
import QuestionCard from '@/components/exam/QuestionCard';
import QuestionPalette from '@/components/exam/QuestionPalette';
import SubmitModal from '@/components/exam/SubmitModal';
import MathText from '@/components/exam/MathText';
import type {
  EvaluatedAttemptReview,
  PublicPassage,
  PublicQuestion,
  PublicTestPaper,
} from '@/src/application/dto/exam';
import {
  Trophy,
  RotateCcw,
  CheckCircle2,
  XCircle,
  HelpCircle,
  Clock,
  BookOpen,
  Loader2,
  Sparkles,
  AlertCircle,
} from 'lucide-react';

interface TestExamClientProps {
  paperId?: string;
  initialPaper: PublicTestPaper;
  initialQuestions: PublicQuestion[];
  initialPassages: PublicPassage[];
}

export const TestExamClient: React.FC<TestExamClientProps> = ({
  initialPaper,
  initialQuestions,
  initialPassages,
}) => {
  const paper = initialPaper;
  const passages = initialPassages;

  const [isSubmitModalOpen, setIsSubmitModalOpen] = useState(false);
  const [reviewMode, setReviewMode] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [serverResult, setServerResult] = useState<EvaluatedAttemptReview | null>(null);
  const [attemptSession, setAttemptSession] = useState<ClientAttemptSession | null>(null);

  const questions = useMemo(() => {
    const order = attemptSession?.questionOrder;
    if (!order || order.length === 0) {
      return initialQuestions;
    }
    const byId = new Map(initialQuestions.map((q) => [q.id, q]));
    const ordered: PublicQuestion[] = [];
    const seen = new Set<string>();
    for (const qId of order) {
      const matched = byId.get(qId);
      if (matched && !seen.has(qId)) {
        seen.add(qId);
        ordered.push(matched);
      }
    }
    for (const q of initialQuestions) {
      if (!seen.has(q.id)) {
        ordered.push(q);
      }
    }
    return ordered;
  }, [initialQuestions, attemptSession?.questionOrder]);
  const questionIds = useMemo(() => questions.map((q) => q.id), [questions]);
  const [authRequired, setAuthRequired] = useState(false);
  const [demoUnavailableDb, setDemoUnavailableDb] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [attemptEpoch, setAttemptEpoch] = useState(0);
  const submitIdempotencyKeyRef = useRef<string | null>(null);
  const syncVersionRef = useRef<number>(0);
  const lastSyncedFingerprintRef = useRef<string>('');
  const lastAcknowledgedSnapshotRef = useRef<ResponseSnapshot>({
    responses: {},
    paletteStatus: {},
  });
  const inFlightSyncPromiseRef = useRef<Promise<void> | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSubmitTriggerRef = useRef<'manual' | 'expiry'>('manual');
  const syncInFlightRef = useRef<boolean>(false);

  const getOrCreateSubmitIdempotencyKey = useCallback(() => {
    if (!submitIdempotencyKeyRef.current) {
      submitIdempotencyKeyRef.current =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `submit-${paper.id}-${Date.now()}`;
    }
    return submitIdempotencyKeyRef.current;
  }, [paper.id]);

  // Reference to submit handler for auto-submit timer callback
  const finalSubmitRef = useRef<(trigger?: 'manual' | 'expiry') => void>(() => {});
  const handleAutoSubmit = useCallback(() => {
    finalSubmitRef.current('expiry');
  }, []);

  const {
    isHydrated,
    currentQuestionIndex,
    responses,
    paletteStatus,
    secondsRemaining,
    isSubmitted,
    stats,
    selectOption,
    clearResponse,
    toggleMarkForReview,
    goToQuestion,
    goToNext,
    goToPrevious,
    submitExam,
    resetExam,
    applyServerAttemptSnapshot,
  } = useCBT({
    paperId: paper.id,
    questionIds,
    durationMinutes: paper.duration_minutes,
    onAutoSubmit: handleAutoSubmit,
  });

  const currentQuestion = questions[currentQuestionIndex] || questions[0];
  const currentPassage = useMemo(
    () => passages.find((p) => p.id === currentQuestion?.passage_id) || null,
    [passages, currentQuestion]
  );

  // 1. Start or resume server-authoritative attempt session via POST /api/attempts
  useEffect(() => {
    if (!isHydrated || isSubmitted) return;

    let cancelled = false;
    void (async () => {
      try {
        const outcome = await startAttemptSession(paper.id);
        if (cancelled) return;

        if (outcome.kind === 'active') {
          setAttemptSession(outcome.session);
          setAuthRequired(false);
          setDemoUnavailableDb(false);
          setSyncNotice(null);
          syncVersionRef.current = outcome.session.lastSyncVersion;
          lastAcknowledgedSnapshotRef.current = {
            responses: { ...outcome.session.responses },
            paletteStatus: { ...outcome.session.paletteStatus },
          };
          lastSyncedFingerprintRef.current = JSON.stringify(
            lastAcknowledgedSnapshotRef.current
          );
          applyServerAttemptSnapshot({
            expiresAt: outcome.session.expiresAt,
            responses: outcome.session.responses,
            paletteStatus: outcome.session.paletteStatus,
          });
        } else if (outcome.kind === 'unauthenticated') {
          setAttemptSession(null);
          setAuthRequired(true);
          setDemoUnavailableDb(false);
        } else if (outcome.kind === 'service_unavailable') {
          setAttemptSession(null);
          setAuthRequired(false);
          setDemoUnavailableDb(true);
        } else {
          setSubmitError(outcome.message);
        }
      } catch {
        if (!cancelled) {
          setSubmitError('Unable to initialize exam session with the server.');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isHydrated, isSubmitted, paper.id, attemptEpoch, applyServerAttemptSnapshot]);

  // 2. Synchronize responses monotonically on meaningful changes & 15s heartbeat
  const flushSyncToServer = useCallback(
    async (forceHeartbeat = false) => {
      if (!attemptSession || isSubmitted || isSubmitting || syncInFlightRef.current) return;

      const snapshot: ResponseSnapshot = {
        responses: { ...responses },
        paletteStatus: { ...paletteStatus },
      };
      const fingerprint = JSON.stringify(snapshot);
      if (!forceHeartbeat && fingerprint === lastSyncedFingerprintRef.current) {
        return;
      }

      syncInFlightRef.current = true;
      const runPromise = (async () => {
        try {
          const outcome = await syncAttemptSession({
            attemptId: attemptSession.attemptId,
            sessionToken: attemptSession.activeSessionToken,
            expectedSyncVersion: syncVersionRef.current,
            responses: snapshot.responses,
            paletteStatus: snapshot.paletteStatus,
          });

          if (outcome.kind === 'synced') {
            syncVersionRef.current = outcome.lastSyncVersion;
            lastAcknowledgedSnapshotRef.current = snapshot;
            lastSyncedFingerprintRef.current = fingerprint;
            setSyncNotice(null);
          } else if (outcome.kind === 'conflict') {
            setSyncNotice(
              'Session conflict: this attempt was updated from another tab or window. Reload to resume safely.'
            );
          } else if (outcome.kind === 'expired') {
            setSyncNotice('Authoritative exam time expired. Finalizing submission...');
            finalSubmitRef.current('expiry');
          }
        } catch {
          // Retain local buffer & prior lastAcknowledgedSnapshot on transient network blip
        } finally {
          syncInFlightRef.current = false;
          inFlightSyncPromiseRef.current = null;
        }
      })();

      inFlightSyncPromiseRef.current = runPromise;
      await runPromise;
    },
    [attemptSession, isSubmitted, isSubmitting, responses, paletteStatus]
  );

  useEffect(() => {
    if (!attemptSession || isSubmitted || isSubmitting) return;
    const timeoutId = setTimeout(() => {
      void flushSyncToServer(false);
    }, 800);
    debounceTimerRef.current = timeoutId;
    return () => {
      clearTimeout(timeoutId);
      if (debounceTimerRef.current === timeoutId) {
        debounceTimerRef.current = null;
      }
    };
  }, [attemptSession, isSubmitted, isSubmitting, responses, paletteStatus, flushSyncToServer]);

  useEffect(() => {
    if (!attemptSession || isSubmitted || isSubmitting) return;
    const intervalId = setInterval(() => {
      void flushSyncToServer(true);
    }, 15000);
    return () => clearInterval(intervalId);
  }, [attemptSession, isSubmitted, isSubmitting, flushSyncToServer]);

  // 3. Final submission trigger via POST /api/attempts/[attemptId]/submit
  const handleFinalSubmit = async (trigger: 'manual' | 'expiry' = 'manual') => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    lastSubmitTriggerRef.current = trigger;
    setIsSubmitModalOpen(false);
    setIsSubmitting(true);
    setSubmitError(null);

    const idempotencyKey = getOrCreateSubmitIdempotencyKey();

    try {
      if (attemptSession) {
        const currentFingerprint = JSON.stringify({ responses, paletteStatus });
        const outcome =
          trigger === 'expiry'
            ? await executeExpirySubmitFlow({
                attemptId: attemptSession.attemptId,
                sessionToken: attemptSession.activeSessionToken,
                idempotencyKey,
                getLastAcknowledgedSnapshot: () => lastAcknowledgedSnapshotRef.current,
                inFlightSyncPromise: inFlightSyncPromiseRef.current,
              })
            : await executeManualSubmitFlow({
                attemptId: attemptSession.attemptId,
                sessionToken: attemptSession.activeSessionToken,
                idempotencyKey,
                expectedSyncVersion: syncVersionRef.current,
                pendingResponses: responses,
                pendingPaletteStatus: paletteStatus,
                lastAcknowledgedSnapshot: lastAcknowledgedSnapshotRef.current,
                hasPendingChanges:
                  currentFingerprint !== lastSyncedFingerprintRef.current,
                inFlightSyncPromise: inFlightSyncPromiseRef.current,
                getSyncVersion: () => syncVersionRef.current,
                getHasPendingChanges: () =>
                  JSON.stringify({ responses, paletteStatus }) !==
                  lastSyncedFingerprintRef.current,
                getLastAcknowledgedSnapshot: () => lastAcknowledgedSnapshotRef.current,
                onSyncAcknowledged: (newVersion, ackSnapshot) => {
                  syncVersionRef.current = newVersion;
                  lastAcknowledgedSnapshotRef.current = ackSnapshot;
                  lastSyncedFingerprintRef.current = JSON.stringify(ackSnapshot);
                },
              });

        if (outcome.kind === 'evaluated') {
          setServerResult(outcome.review);
          submitExam();
        } else {
          setSubmitError(outcome.message);
        }
        return;
      }

      if (authRequired) {
        setSubmitError('Please sign in to start and submit an official exam attempt.');
        return;
      }

      if (demoUnavailableDb) {
        const demoOutcome = await submitDevDemoPaper({
          paperId: paper.id,
          idempotencyKey,
          responses,
          paletteStatus,
        });

        if (demoOutcome.kind === 'evaluated') {
          setServerResult(demoOutcome.review);
          submitExam();
        } else {
          setSubmitError(demoOutcome.message);
        }
        return;
      }

      setSubmitError('Exam attempt session has not been initialized yet. Please retry.');
    } catch {
      setSubmitError('Network error while submitting test. Your responses are saved locally; please retry.');
    } finally {
      setIsSubmitting(false);
    }
  };

  useEffect(() => {
    finalSubmitRef.current = handleFinalSubmit;
  });

  const handleRestartExam = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    submitIdempotencyKeyRef.current = null;
    syncVersionRef.current = 0;
    lastSyncedFingerprintRef.current = '';
    lastAcknowledgedSnapshotRef.current = { responses: {}, paletteStatus: {} };
    inFlightSyncPromiseRef.current = null;
    lastSubmitTriggerRef.current = 'manual';
    setAttemptSession(null);
    setSyncNotice(null);
    setServerResult(null);
    setSubmitError(null);
    resetExam();
    setAttemptEpoch((prev) => prev + 1);
  }, [resetExam]);

  const currentReview = useMemo(
    () => serverResult?.answerKey.find((item) => item.questionId === currentQuestion?.id) ?? null,
    [serverResult, currentQuestion]
  );

  // Loading state during hydration
  if (!isHydrated) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
        <div className="flex flex-col items-center space-y-3">
          <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
          <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
            Initializing exam session...
          </p>
        </div>
      </div>
    );
  }

  // Submitting network indicator
  if (isSubmitting) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-4">
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-lg p-8 max-w-sm w-full text-center space-y-4">
          <Loader2 className="w-10 h-10 text-blue-600 animate-spin mx-auto" />
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
              Evaluating Test Answers...
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Validating scores and generating your detailed performance breakdown.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // Submitted Screen: Show Server-Evaluated Scorecard and Option to Review
  if (isSubmitted && !reviewMode) {
    if (!serverResult) {
      return (
        <div className="min-h-screen bg-slate-50 dark:bg-slate-950 py-10 px-4 sm:px-6 lg:px-8 flex items-center justify-center">
          <div className="max-w-md w-full bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-md p-6 sm:p-8 text-center space-y-4">
            <AlertCircle className="w-12 h-12 text-amber-500 mx-auto" />
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              {paper.title}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              This session has already been submitted, and server evaluation details are not loaded in this browser tab.
            </p>
            <button
              type="button"
              onClick={handleRestartExam}
              className="w-full inline-flex items-center justify-center space-x-2 px-5 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Start New Attempt</span>
            </button>
          </div>
        </div>
      );
    }

    const timeFormatted = `${Math.floor(serverResult.timeTakenSeconds / 60)}m ${serverResult.timeTakenSeconds % 60}s`;
    const isDemoUnpersisted = serverResult.attemptId.startsWith('mock-attempt-');

    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 py-10 px-4 sm:px-6 lg:px-8">
        <div className="max-w-2xl mx-auto space-y-6">
          {/* Card Header */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-md p-6 sm:p-8 text-center space-y-4">
            <div className="w-16 h-16 rounded-2xl bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto shadow-xs">
              <Trophy className="w-9 h-9" />
            </div>

            <div>
              <div className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 text-xs font-semibold mb-2">
                <Sparkles className="w-3.5 h-3.5" />
                <span>
                  {isDemoUnpersisted
                    ? 'Demo Score Summary (Not Persisted)'
                    : 'Test Completed & Evaluated'}
                </span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-slate-100 mt-1">
                {paper.title}
              </h1>
            </div>

            {/* Score Highlight */}
            <div className="py-4 border-y border-slate-200 dark:border-slate-800">
              <div className="text-4xl sm:text-5xl font-black text-blue-600 dark:text-blue-400">
                {serverResult.score}{' '}
                <span className="text-2xl sm:text-3xl text-slate-400 font-bold">
                  / {serverResult.maxScore}
                </span>
              </div>
              <p className="text-sm font-medium text-slate-500 dark:text-slate-400 mt-1">
                Total Score ({serverResult.percentage}% Accuracy)
              </p>
            </div>

            {/* Performance Metric Badges */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 mx-auto mb-1" />
                <div className="text-lg font-bold text-emerald-700 dark:text-emerald-300">
                  {serverResult.correctCount}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-400">Correct</div>
              </div>

              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60">
                <XCircle className="w-5 h-5 text-rose-600 dark:text-rose-400 mx-auto mb-1" />
                <div className="text-lg font-bold text-rose-700 dark:text-rose-300">
                  {serverResult.incorrectCount}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-400">Incorrect</div>
              </div>

              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60">
                <HelpCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 mx-auto mb-1" />
                <div className="text-lg font-bold text-amber-700 dark:text-amber-300">
                  {serverResult.unansweredCount}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-400">Unanswered</div>
              </div>

              <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                <Clock className="w-5 h-5 text-slate-600 dark:text-slate-400 mx-auto mb-1" />
                <div className="text-lg font-bold text-slate-800 dark:text-slate-200">
                  {timeFormatted}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-400">Time Taken</div>
              </div>
            </div>

            {/* Actions */}
            <div className="flex flex-col sm:flex-row items-center gap-3 pt-4">
              <button
                type="button"
                onClick={() => setReviewMode(true)}
                className="w-full sm:flex-1 inline-flex items-center justify-center space-x-2 px-5 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm transition-colors shadow-xs"
              >
                <BookOpen className="w-4 h-4" />
                <span>Review Explanations</span>
              </button>

              <button
                type="button"
              onClick={handleRestartExam}
                className="w-full sm:flex-1 inline-flex items-center justify-center space-x-2 px-5 py-3 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold text-sm transition-colors"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Retake Test</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!currentQuestion) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-4">
        <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
          No questions available for this paper.
        </p>
      </div>
    );
  }

  // Active Exam View or Review Mode View
  return (
    <div className="min-h-screen flex flex-col bg-slate-100 dark:bg-slate-950">
      {/* Timer / Navigation Header */}
      <TimerHeader
        paperTitle={paper.title}
        classLevel={paper.target_class}
        secondsRemaining={secondsRemaining}
        onSubmitClick={() => setIsSubmitModalOpen(true)}
        isSubmitted={isSubmitted}
      />

      {submitError && (
        <div className="bg-rose-600 text-white px-4 py-2.5 text-center text-sm font-medium flex flex-wrap items-center justify-center gap-3">
          <span>{submitError}</span>
          <button
            type="button"
            onClick={() => void handleFinalSubmit(lastSubmitTriggerRef.current)}
            className="px-3 py-1 rounded-lg bg-white text-rose-700 font-semibold text-xs hover:bg-rose-50"
          >
            Retry Submit
          </button>
        </div>
      )}

      {(syncNotice || authRequired) && (
        <div className="bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 px-4 py-2 text-center text-xs sm:text-sm font-medium border-b border-amber-200 dark:border-amber-800/60">
          {syncNotice ??
            'Sign-in required to persist and officially evaluate exam attempts. Practice responses remain saved locally in this tab.'}
        </div>
      )}

      {/* Review Banner if in review mode */}
      {reviewMode && (
        <div className="bg-blue-600 text-white px-4 py-2.5 text-center text-sm font-medium flex items-center justify-center space-x-2">
          <span>Review Mode: Viewing detailed solutions and explanations.</span>
          <button
            onClick={() => setReviewMode(false)}
            className="underline font-bold hover:text-blue-100 ml-2"
          >
            Back to Scorecard
          </button>
        </div>
      )}

      {/* Main Examination Workspace */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:px-8 flex flex-col lg:flex-row gap-6">
        {/* Left: Question Card (75% on desktop) */}
        <div className="flex-1 flex flex-col min-h-[500px]">
          <QuestionCard
            question={currentQuestion}
            passage={currentPassage}
            optionOrder={
              attemptSession?.questionOptionOrders?.[currentQuestion.id] ??
              currentReview?.displayedOptionOrder ??
              null
            }
            currentIndex={currentQuestionIndex}
            totalQuestions={questions.length}
            currentResponse={responses[currentQuestion.id]}
            paletteStatus={paletteStatus[currentQuestion.id]}
            onSelectOption={selectOption}
            onClearResponse={clearResponse}
            onToggleMarkForReview={toggleMarkForReview}
            onPrevious={goToPrevious}
            onNext={goToNext}
            isFirstQuestion={currentQuestionIndex === 0}
            isLastQuestion={currentQuestionIndex === questions.length - 1}
            onSubmitClick={() => setIsSubmitModalOpen(true)}
          />

          {/* Solution & Explanation accordion in Review Mode (server-evaluated only) */}
          {reviewMode && currentReview && (
            <div className="mt-4 p-5 rounded-xl bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/60 text-slate-800 dark:text-slate-200">
              <div className="flex items-center space-x-2 font-bold text-sm text-emerald-800 dark:text-emerald-400 mb-2">
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  Correct Answer: Option{' '}
                  {resolveDisplayedOptionLabel(
                    currentReview.correctOption,
                    currentReview.displayedOptionOrder ??
                      attemptSession?.questionOptionOrders?.[currentQuestion.id]
                  ) ?? currentReview.correctOption}
                </span>
                <span className="text-xs font-normal text-slate-500 dark:text-slate-400">
                  (Your choice:{' '}
                  {currentReview.userOption
                    ? `Option ${
                        resolveDisplayedOptionLabel(
                          currentReview.userOption,
                          currentReview.displayedOptionOrder ??
                            attemptSession?.questionOptionOrders?.[currentQuestion.id]
                        ) ?? currentReview.userOption
                      }`
                    : 'Not Attempted'}
                  )
                </span>
              </div>
              {currentReview.explanation && (
                <div className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    Explanation:{' '}
                  </span>
                  <MathText text={currentReview.explanation} />
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right: Question Palette (25% on desktop) */}
        <div className="w-full lg:w-80 shrink-0">
          <QuestionPalette
            questions={questions}
            currentIndex={currentQuestionIndex}
            paletteStatus={paletteStatus}
            onSelectQuestion={goToQuestion}
            stats={stats}
          />
        </div>
      </main>

      {/* Confirmation Submit Modal */}
      <SubmitModal
        isOpen={isSubmitModalOpen}
        onClose={() => setIsSubmitModalOpen(false)}
        onConfirm={() => void handleFinalSubmit('manual')}
        stats={stats}
      />
    </div>
  );
};

export default TestExamClient;
