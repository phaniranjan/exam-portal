'use client';

import React, { useState, useMemo, useCallback } from 'react';
import { getMockPaperBundle } from '@/lib/mockData';
import { useCBT } from '@/hooks/useCBT';
import TimerHeader from '@/components/exam/TimerHeader';
import QuestionCard from '@/components/exam/QuestionCard';
import QuestionPalette from '@/components/exam/QuestionPalette';
import SubmitModal from '@/components/exam/SubmitModal';
import MathText from '@/components/exam/MathText';
import type { TestPaper, Question, Passage } from '@/types/database';
import type { SubmitTestResponse } from '@/app/api/submit-test/route';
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
} from 'lucide-react';

interface TestExamClientProps {
  paperId?: string;
  initialPaper?: TestPaper;
  initialQuestions?: Question[];
  initialPassages?: Passage[];
}

export const TestExamClient: React.FC<TestExamClientProps> = ({
  paperId = 'aissee-2024-class-6',
  initialPaper,
  initialQuestions,
  initialPassages,
}) => {
  // Use server-provided bundle or fallback to mockData bundle
  const bundle = useMemo(() => {
    if (initialPaper && initialQuestions && initialQuestions.length > 0) {
      return {
        paper: initialPaper,
        questions: initialQuestions,
        passages: initialPassages || [],
      };
    }
    const mock = getMockPaperBundle(paperId);
    return {
      paper: mock.paper,
      questions: mock.questions,
      passages: mock.passages,
    };
  }, [initialPaper, initialQuestions, initialPassages, paperId]);

  const { paper, questions, passages } = bundle;
  const questionIds = useMemo(() => questions.map((q) => q.id), [questions]);

  const [isSubmitModalOpen, setIsSubmitModalOpen] = useState(false);
  const [reviewMode, setReviewMode] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [serverResult, setServerResult] = useState<SubmitTestResponse | null>(null);

  // Reference to submit handler for auto-submit timer callback
  const finalSubmitRef = React.useRef<() => void>(() => {});
  const handleAutoSubmit = useCallback(() => {
    finalSubmitRef.current();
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

  // Final submission trigger - calls /api/submit-test
  const handleFinalSubmit = async () => {
    setIsSubmitModalOpen(false);
    setIsSubmitting(true);

    const elapsedSeconds = paper.duration_minutes * 60 - secondsRemaining;
    const startedAt = new Date(Date.now() - elapsedSeconds * 1000).toISOString();
    const completedAt = new Date().toISOString();

    try {
      const res = await fetch('/api/submit-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paperId: paper.id,
          responses,
          paletteStatus,
          startedAt,
          completedAt,
        }),
      });

      if (res.ok) {
        const data: SubmitTestResponse = await res.json();
        setServerResult(data);
      } else {
        console.warn('[TestExamClient] Server returned non-ok status during submission.');
      }
    } catch (err) {
      console.error('[TestExamClient] Network error during submission, falling back to local calculation:', err);
    } finally {
      setIsSubmitting(false);
      submitExam();
    }
  };

  React.useEffect(() => {
    finalSubmitRef.current = handleFinalSubmit;
  });

  // Local fallback calculations in case of offline / network issue
  const localResultSummary = useMemo(() => {
    let score = 0;
    let correct = 0;
    let incorrect = 0;
    let unanswered = 0;

    questions.forEach((q) => {
      const selected = responses[q.id];
      if (!selected) {
        unanswered++;
      } else if (selected.toUpperCase() === q.correct_option.toUpperCase()) {
        correct++;
        score += Number(q.marks);
      } else {
        incorrect++;
        score -= Number(q.negative_marks || 0);
      }
    });

    const maxScore = paper.total_marks;
    const finalScore = Math.max(0, score);
    const percentage = maxScore > 0 ? Math.round((finalScore / maxScore) * 100) : 0;

    return {
      score: finalScore,
      maxScore,
      percentage,
      correct,
      incorrect,
      unanswered,
      timeTakenSeconds: paper.duration_minutes * 60 - secondsRemaining,
    };
  }, [questions, responses, paper, secondsRemaining]);

  // Consolidated score results (preferring server calculation)
  const displayScore = serverResult ? serverResult.score : localResultSummary.score;
  const displayMaxScore = serverResult ? serverResult.maxScore : localResultSummary.maxScore;
  const displayPercentage = serverResult ? serverResult.percentage : localResultSummary.percentage;
  const displayCorrect = serverResult ? serverResult.correctCount : localResultSummary.correct;
  const displayIncorrect = serverResult ? serverResult.incorrectCount : localResultSummary.incorrect;
  const displayUnanswered = serverResult ? serverResult.unansweredCount : localResultSummary.unanswered;
  const displayTime = serverResult ? serverResult.timeTakenSeconds : localResultSummary.timeTakenSeconds;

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

  // Submitted Screen: Show Scorecard and Option to Review
  if (isSubmitted && !reviewMode) {
    const timeFormatted = `${Math.floor(displayTime / 60)}m ${displayTime % 60}s`;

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
                <span>Test Completed & Evaluated</span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-slate-100 mt-1">
                {paper.title}
              </h1>
            </div>

            {/* Score Highlight */}
            <div className="py-4 border-y border-slate-200 dark:border-slate-800">
              <div className="text-4xl sm:text-5xl font-black text-blue-600 dark:text-blue-400">
                {displayScore}{' '}
                <span className="text-2xl sm:text-3xl text-slate-400 font-bold">
                  / {displayMaxScore}
                </span>
              </div>
              <p className="text-sm font-medium text-slate-500 dark:text-slate-400 mt-1">
                Total Score ({displayPercentage}% Accuracy)
              </p>
            </div>

            {/* Performance Metric Badges */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 mx-auto mb-1" />
                <div className="text-lg font-bold text-emerald-700 dark:text-emerald-300">
                  {displayCorrect}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-400">Correct</div>
              </div>

              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60">
                <XCircle className="w-5 h-5 text-rose-600 dark:text-rose-400 mx-auto mb-1" />
                <div className="text-lg font-bold text-rose-700 dark:text-rose-300">
                  {displayIncorrect}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-400">Incorrect</div>
              </div>

              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60">
                <HelpCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 mx-auto mb-1" />
                <div className="text-lg font-bold text-amber-700 dark:text-amber-300">
                  {displayUnanswered}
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
                onClick={() => {
                  setServerResult(null);
                  resetExam();
                }}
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

  // Active Exam View or Review Mode View
  return (
    <div className="min-h-screen flex flex-col bg-slate-100 dark:bg-slate-950">
      {/* Timer / Navigation Header */}
      <TimerHeader
        paperTitle={paper.title}
        classLevel={paper.target_class ?? paper.class_level ?? 6}
        secondsRemaining={secondsRemaining}
        onSubmitClick={() => setIsSubmitModalOpen(true)}
        isSubmitted={isSubmitted}
      />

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

          {/* Solution & Explanation accordion in Review Mode */}
          {reviewMode && (
            <div className="mt-4 p-5 rounded-xl bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/60 text-slate-800 dark:text-slate-200">
              <div className="flex items-center space-x-2 font-bold text-sm text-emerald-800 dark:text-emerald-400 mb-2">
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  Correct Answer: Option {currentQuestion.correct_option}
                </span>
                <span className="text-xs font-normal text-slate-500 dark:text-slate-400">
                  (Your choice:{' '}
                  {responses[currentQuestion.id]
                    ? `Option ${responses[currentQuestion.id]}`
                    : 'Not Attempted'}
                  )
                </span>
              </div>
              {currentQuestion.explanation && (
                <div className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    Explanation:{' '}
                  </span>
                  <MathText text={currentQuestion.explanation} />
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
        onConfirm={handleFinalSubmit}
        stats={stats}
      />
    </div>
  );
};

export default TestExamClient;
