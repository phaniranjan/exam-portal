'use client';

import Link from 'next/link';
import {
  CheckCircle2,
  Clock,
  GraduationCap,
  HelpCircle,
  History,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import { MathText } from '@/components/exam/MathText';
import { resolveDisplayedOptionLabel } from '@/lib/optionOrder';
import { formatDurationTimer, formatTargetClassLabel } from '@/lib/utils';
import type { StudentResultDetailDto } from '@/src/application/dto/studentResults';

interface AttemptResultDetailClientProps {
  readonly initialDetail: StudentResultDetailDto | null;
  readonly errorState?: {
    readonly title: string;
    readonly message: string;
  } | null;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return 'Unavailable';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Unavailable';
  return d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function AttemptResultDetailClient({
  initialDetail,
  errorState = null,
}: AttemptResultDetailClientProps) {
  if (errorState || !initialDetail) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
        <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
            <Link href="/dashboard" className="flex items-center space-x-2.5">
              <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center">
                <GraduationCap className="w-5 h-5" />
              </div>
              <span className="font-extrabold text-slate-900 dark:text-slate-100 text-lg">
                ExamPortal
              </span>
            </Link>
            <Link href="/results" className="text-sm font-semibold text-blue-600 hover:underline">
              All Results
            </Link>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-4">
          <div
            role="alert"
            className="max-w-md w-full bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 text-center space-y-4"
          >
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              {errorState?.title ?? 'Result Not Available'}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {errorState?.message ?? 'We could not load this exam result.'}
            </p>
            <div className="flex justify-center gap-3 pt-1">
              <Link
                href="/results"
                className="px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-semibold"
              >
                My Results
              </Link>
              <Link
                href="/dashboard"
                className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-sm font-semibold"
              >
                Dashboard
              </Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  const {
    paperTitle,
    examName,
    targetClass,
    submissionReason,
    submittedAt,
    timeTakenSeconds,
    evaluationRevision,
    totalScore,
    maxScore,
    percentage,
    accuracy,
    correctCount,
    incorrectCount,
    unansweredCount,
    sectionBreakdown,
    historicalComparison,
    answerReviewAvailable,
    answerReview,
  } = initialDetail;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-3 flex flex-wrap items-center justify-between gap-3">
          <Link href="/dashboard" className="flex items-center space-x-2.5">
            <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-xs">
              <GraduationCap className="w-6 h-6" />
            </div>
            <div>
              <span className="font-extrabold text-slate-900 dark:text-slate-100 text-lg block leading-none">
                ExamPortal
              </span>
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Scorecard & Answer Review
              </span>
            </div>
          </Link>

          <div className="flex items-center gap-2">
            <Link
              href="/results"
              className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs sm:text-sm font-semibold"
            >
              All Results
            </Link>
            <Link
              href="/dashboard"
              className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-semibold"
            >
              Dashboard
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-10 space-y-8">
        {/* Scorecard Header */}
        <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold uppercase px-2.5 py-0.5 rounded-md bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200">
                {examName ?? 'Exam'}
              </span>
              <span className="text-xs font-semibold px-2.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                {formatTargetClassLabel(targetClass)}
              </span>
              <span className="text-xs font-semibold px-2.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                {submissionReason === 'TIME_EXPIRED' ? 'Auto-submitted on timer' : 'Submitted by student'}
              </span>
            </div>
            <span className="text-xs font-medium text-slate-500">
              Attempt #{historicalComparison.attemptNumber} • Evaluation rev {evaluationRevision}
            </span>
          </div>

          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-slate-100">
            {paperTitle}
          </h1>

          <div className="flex flex-wrap items-center gap-4 text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            <span>Submitted: {formatDateTime(submittedAt)}</span>
            <span className="inline-flex items-center gap-1">
              <Clock className="w-4 h-4" />
              <span>Time Taken: {formatDurationTimer(timeTakenSeconds)}</span>
            </span>
          </div>

          {/* Primary Metrics Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-2">
            <div className="p-3.5 rounded-xl bg-blue-50 dark:bg-blue-950/40 text-center">
              <div className="text-lg sm:text-xl font-extrabold text-blue-700 dark:text-blue-300">
                {totalScore} / {maxScore}
              </div>
              <div className="text-xs font-medium text-blue-800 dark:text-blue-200">Score</div>
            </div>

            <div className="p-3.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-center">
              <div className="text-lg sm:text-xl font-extrabold text-indigo-700 dark:text-indigo-300">
                {percentage}%
              </div>
              <div className="text-xs font-medium text-indigo-800 dark:text-indigo-200">
                Percentage
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-center">
              <div className="text-lg sm:text-xl font-extrabold text-emerald-700 dark:text-emerald-300">
                {accuracy}%
              </div>
              <div className="text-xs font-medium text-emerald-800 dark:text-emerald-200">
                Accuracy
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 text-center">
              <div className="text-lg sm:text-xl font-extrabold text-emerald-600">
                {correctCount ?? '—'}
              </div>
              <div className="text-xs font-medium text-slate-600 dark:text-slate-300">Correct</div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 text-center">
              <div className="text-lg sm:text-xl font-extrabold text-red-600">
                {incorrectCount ?? '—'}
              </div>
              <div className="text-xs font-medium text-slate-600 dark:text-slate-300">
                Incorrect
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 text-center">
              <div className="text-lg sm:text-xl font-extrabold text-slate-700 dark:text-slate-200">
                {unansweredCount ?? '—'}
              </div>
              <div className="text-xs font-medium text-slate-600 dark:text-slate-300">
                Unanswered
              </div>
            </div>
          </div>
        </section>

        {/* Section-wise Performance */}
        {sectionBreakdown.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              Section-wise Performance
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {sectionBreakdown.map((sec) => (
                <div
                  key={sec.section}
                  className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="font-bold text-slate-900 dark:text-slate-100">
                      {sec.section}
                    </h3>
                    <span className="text-sm font-extrabold text-blue-600">{sec.percentage}%</span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-blue-600 rounded-full"
                      style={{ width: `${Math.min(100, Math.max(0, sec.percentage))}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap justify-between text-xs text-slate-600 dark:text-slate-300">
                    <span>
                      Marks: {sec.rawScore}/{sec.maxScore}
                    </span>
                    <span>Accuracy: {sec.accuracy}%</span>
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    {sec.correctCount} correct • {sec.incorrectCount} wrong • {sec.unansweredCount}{' '}
                    skipped
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Historical Comparison on Same Paper */}
        {historicalComparison.totalAttemptsOnPaper > 1 && (
          <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <History className="w-5 h-5 text-blue-600" />
                <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  Progress on This Paper
                </h2>
              </div>
              {historicalComparison.percentageDelta !== null && (
                <span
                  className={`inline-flex items-center gap-1 text-sm font-bold ${
                    historicalComparison.percentageDelta >= 0
                      ? 'text-emerald-600'
                      : 'text-amber-600'
                  }`}
                >
                  <TrendingUp className="w-4 h-4" />
                  <span>
                    {historicalComparison.percentageDelta >= 0 ? '+' : ''}
                    {historicalComparison.percentageDelta}% vs previous attempt
                  </span>
                </span>
              )}
            </div>

            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {historicalComparison.attempts.map((entry) => (
                <div
                  key={entry.attemptId}
                  className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-sm"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      Attempt #{entry.attemptNumber}
                    </span>
                    {entry.isCurrent && (
                      <span className="text-xs px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 font-semibold">
                        Current
                      </span>
                    )}
                    <span className="text-xs text-slate-500">
                      {formatDateTime(entry.submittedAt)}
                    </span>
                  </div>
                  <div className="flex items-center gap-4 text-xs sm:text-sm">
                    <span className="font-bold">
                      {entry.totalScore}/{entry.maxScore} ({entry.percentage}%)
                    </span>
                    <span className="text-slate-500">Accuracy {entry.accuracy}%</span>
                    {!entry.isCurrent && (
                      <Link
                        href={`/results/${entry.attemptId}`}
                        className="text-blue-600 font-semibold hover:underline"
                      >
                        View
                      </Link>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Answer Review & Explanations */}
        <section className="space-y-4">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
            Answer Review & Explanations
          </h2>

          {!answerReviewAvailable ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 text-sm text-slate-600 dark:text-slate-400">
              Question-by-question review items are not stored for this legacy attempt summary.
            </div>
          ) : (
            <div className="space-y-4">
              {answerReview.map((item) => {
                const isSkipped = !item.userOption;
                const displayUserLabel = resolveDisplayedOptionLabel(
                  item.userOption,
                  item.displayedOptionOrder
                );
                const displayCorrectLabel =
                  resolveDisplayedOptionLabel(item.correctOption, item.displayedOptionOrder) ??
                  item.correctOption;
                return (
                  <article
                    key={item.questionId}
                    className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-900 dark:text-slate-100">
                          Q{item.questionNumber}
                        </span>
                        <span className="text-xs px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          {item.section}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 text-xs font-bold">
                        {item.isCorrect ? (
                          <span className="inline-flex items-center gap-1 text-emerald-600">
                            <CheckCircle2 className="w-4 h-4" />
                            <span>Correct (+{item.marks})</span>
                          </span>
                        ) : isSkipped ? (
                          <span className="inline-flex items-center gap-1 text-slate-500">
                            <HelpCircle className="w-4 h-4" />
                            <span>Unanswered (0)</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-red-600">
                            <XCircle className="w-4 h-4" />
                            <span>Incorrect ({item.marks})</span>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="text-sm sm:text-base text-slate-900 dark:text-slate-100">
                      <MathText text={item.questionText} />
                    </div>

                    <div className="flex flex-wrap gap-4 text-xs sm:text-sm pt-1">
                      <span>
                        Your Answer:{' '}
                        <strong className="text-slate-900 dark:text-slate-100">
                          {displayUserLabel ?? 'Not Answered'}
                        </strong>
                      </span>
                      <span>
                        Correct Answer:{' '}
                        <strong className="text-emerald-600">{displayCorrectLabel}</strong>
                      </span>
                    </div>

                    {item.explanation && (
                      <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 p-3.5 text-xs sm:text-sm text-slate-700 dark:text-slate-300">
                        <span className="font-bold block mb-1 text-slate-900 dark:text-slate-100">
                          Explanation
                        </span>
                        <MathText text={item.explanation} />
                      </div>
                    )}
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
