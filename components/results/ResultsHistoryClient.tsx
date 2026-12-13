'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Award,
  BarChart3,
  CheckCircle2,
  Clock,
  GraduationCap,
  Target,
  TrendingUp,
} from 'lucide-react';
import { formatDurationTimer, formatTargetClassLabel } from '@/lib/utils';
import type { StudentResultsHistoryDto } from '@/src/application/dto/studentResults';

interface ResultsHistoryClientProps {
  readonly initialHistory: StudentResultsHistoryDto | null;
  readonly errorMessage?: string | null;
}

function formatAttemptDate(iso: string | null): string {
  if (!iso) return 'Date unavailable';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Date unavailable';
  return d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export default function ResultsHistoryClient({
  initialHistory,
  errorMessage = null,
}: ResultsHistoryClientProps) {
  const [selectedExam, setSelectedExam] = useState<string>('all');
  const [selectedPaperId, setSelectedPaperId] = useState<string>('all');

  const examOptions = useMemo(() => {
    if (!initialHistory) return [];
    const map = new Map<string, string>();
    for (const att of initialHistory.attempts) {
      if (att.examSlug) {
        map.set(att.examSlug, att.examName ?? att.examSlug.toUpperCase());
      }
    }
    return Array.from(map.entries()).map(([slug, name]) => ({ slug, name }));
  }, [initialHistory]);

  const paperOptions = useMemo(() => {
    if (!initialHistory) return [];
    const map = new Map<string, string>();
    for (const att of initialHistory.attempts) {
      if (selectedExam === 'all' || att.examSlug === selectedExam) {
        map.set(att.paperId, att.paperTitle);
      }
    }
    return Array.from(map.entries()).map(([id, title]) => ({ id, title }));
  }, [initialHistory, selectedExam]);

  const filteredAttempts = useMemo(() => {
    if (!initialHistory) return [];
    return initialHistory.attempts.filter((att) => {
      if (selectedExam !== 'all' && att.examSlug !== selectedExam) return false;
      if (selectedPaperId !== 'all' && att.paperId !== selectedPaperId) return false;
      return true;
    });
  }, [initialHistory, selectedExam, selectedPaperId]);

  if (errorMessage || !initialHistory) {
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
            <Link
              href="/dashboard"
              className="text-sm font-semibold text-blue-600 hover:underline"
            >
              Back to Dashboard
            </Link>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-4">
          <div
            role="alert"
            className="max-w-md w-full bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 text-center space-y-4"
          >
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              Results Unavailable
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {errorMessage ?? 'We could not load your results right now.'}
            </p>
            <Link
              href="/dashboard"
              className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold"
            >
              Return to Dashboard
            </Link>
          </div>
        </main>
      </div>
    );
  }

  const { profile, summary } = initialHistory;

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
                My Results & Progress
              </span>
            </div>
          </Link>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/dashboard#subject-analytics"
              className="inline-flex items-center px-3.5 py-2 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-200 hover:bg-blue-100 dark:hover:bg-blue-900/70 text-xs sm:text-sm font-semibold transition-colors"
            >
              Subject Analytics
            </Link>
            <Link
              href="/dashboard"
              className="inline-flex items-center px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs sm:text-sm font-semibold transition-colors"
            >
              Back to Dashboard
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-10 space-y-8">
        {/* Title & Student Badge */}
        <section className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-slate-100">
              {profile.displayName}&apos;s Results History
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Review your completed tests, accuracy, section breakdowns, and progress over time.
            </p>
          </div>
          <span className="inline-flex items-center self-start px-3 py-1 rounded-full text-xs sm:text-sm font-bold bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200">
            {formatTargetClassLabel(profile.targetClass)}
          </span>
        </section>

        {/* Summary Analytics Cards */}
        <section
          aria-label="Overall results summary"
          className="grid grid-cols-2 lg:grid-cols-4 gap-4"
        >
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-1">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
              <span>Completed Tests</span>
              <CheckCircle2 className="w-4 h-4 text-blue-600" />
            </div>
            <div className="text-2xl font-extrabold text-slate-900 dark:text-slate-100">
              {summary.totalEvaluatedAttempts}
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-1">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
              <span>Average Score</span>
              <BarChart3 className="w-4 h-4 text-indigo-600" />
            </div>
            <div className="text-2xl font-extrabold text-slate-900 dark:text-slate-100">
              {summary.averagePercentage}%
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-1">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
              <span>Average Accuracy</span>
              <Target className="w-4 h-4 text-emerald-600" />
            </div>
            <div className="text-2xl font-extrabold text-slate-900 dark:text-slate-100">
              {summary.averageAccuracy}%
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-1">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
              <span>Best Score</span>
              <Award className="w-4 h-4 text-amber-500" />
            </div>
            <div className="text-2xl font-extrabold text-slate-900 dark:text-slate-100">
              {summary.bestPercentage}%
            </div>
          </div>
        </section>

        {/* Filter Controls */}
        {initialHistory.attempts.length > 0 && (
          <section className="flex flex-wrap items-center gap-3 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
            <label className="text-xs font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-2">
              <span>Exam:</span>
              <select
                value={selectedExam}
                onChange={(e) => {
                  setSelectedExam(e.target.value);
                  setSelectedPaperId('all');
                }}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-medium"
              >
                <option value="all">All Exams</option>
                {examOptions.map((ex) => (
                  <option key={ex.slug} value={ex.slug}>
                    {ex.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="text-xs font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-2">
              <span>Paper:</span>
              <select
                value={selectedPaperId}
                onChange={(e) => setSelectedPaperId(e.target.value)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-medium"
              >
                <option value="all">All Papers</option>
                {paperOptions.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </label>
          </section>
        )}

        {/* Results List */}
        {filteredAttempts.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-8 text-center space-y-3">
            <p className="font-bold text-slate-900 dark:text-slate-100">
              No evaluated results yet
            </p>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Complete an examination from your dashboard to see your scorecard and explanations.
            </p>
            <Link
              href="/dashboard"
              className="inline-flex items-center px-5 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold"
            >
              Go to Dashboard
            </Link>
          </div>
        ) : (
          <section className="space-y-4">
            {filteredAttempts.map((att) => (
              <article
                key={att.attemptId}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-4 shadow-xs"
              >
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold uppercase px-2.5 py-0.5 rounded-md bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                      {att.examName ?? 'Exam'}
                    </span>
                    <span className="text-xs font-semibold px-2.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                      {formatTargetClassLabel(att.targetClass)}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {formatAttemptDate(att.submittedAt ?? att.evaluatedAt)}
                    </span>
                  </div>

                  <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                    {att.paperTitle}
                  </h2>

                  <div className="flex flex-wrap items-center gap-4 text-xs sm:text-sm text-slate-600 dark:text-slate-300">
                    <span className="font-bold text-slate-900 dark:text-slate-100">
                      Score: {att.totalScore} / {att.maxScore} ({att.percentage}%)
                    </span>
                    <span>Accuracy: {att.accuracy}%</span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5" />
                      <span>Time: {formatDurationTimer(att.timeTakenSeconds)}</span>
                    </span>
                    {att.percentageDeltaFromPrevious !== null && (
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          att.percentageDeltaFromPrevious >= 0
                            ? 'text-emerald-600'
                            : 'text-amber-600'
                        }`}
                      >
                        <TrendingUp className="w-3.5 h-3.5" />
                        <span>
                          {att.percentageDeltaFromPrevious >= 0 ? '+' : ''}
                          {att.percentageDeltaFromPrevious}% vs previous
                        </span>
                      </span>
                    )}
                  </div>
                </div>

                <Link
                  href={`/results/${att.attemptId}`}
                  className="inline-flex items-center justify-center space-x-1.5 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold transition-colors shrink-0"
                >
                  <span>View Scorecard & Solutions</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
              </article>
            ))}
          </section>
        )}
      </main>
    </div>
  );
}
