'use client';

import React from 'react';
import type { PaletteStatus } from '@/hooks/useCBT';
import type { PublicQuestion } from '@/src/application/dto/exam';

interface QuestionPaletteProps {
  questions: PublicQuestion[];
  currentIndex: number;
  paletteStatus: Record<string, PaletteStatus>;
  onSelectQuestion: (index: number) => void;
  stats: {
    answered: number;
    unanswered: number;
    markedForReview: number;
    notVisited: number;
    total: number;
  };
}

export const QuestionPalette: React.FC<QuestionPaletteProps> = ({
  questions,
  currentIndex,
  paletteStatus,
  onSelectQuestion,
  stats,
}) => {
  return (
    <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm p-4 sm:p-5 flex flex-col gap-4">
      {/* Title */}
      <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
        <h2 className="text-sm font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
          Question Palette
        </h2>
        <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
          {stats.answered}/{stats.total} Answered
        </span>
      </div>

      {/* Color Legend */}
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="flex items-center space-x-2">
          <span className="w-3.5 h-3.5 rounded-sm bg-emerald-600 shrink-0" />
          <span className="text-slate-600 dark:text-slate-300">
            Answered ({stats.answered})
          </span>
        </div>
        <div className="flex items-center space-x-2">
          <span className="w-3.5 h-3.5 rounded-sm bg-rose-500 shrink-0" />
          <span className="text-slate-600 dark:text-slate-300">
            Unanswered ({stats.unanswered})
          </span>
        </div>
        <div className="flex items-center space-x-2">
          <span className="w-3.5 h-3.5 rounded-sm bg-purple-600 shrink-0" />
          <span className="text-slate-600 dark:text-slate-300">
            Marked ({stats.markedForReview})
          </span>
        </div>
        <div className="flex items-center space-x-2">
          <span className="w-3.5 h-3.5 rounded-sm bg-slate-300 dark:bg-slate-700 shrink-0" />
          <span className="text-slate-600 dark:text-slate-300">
            Not Visited ({stats.notVisited})
          </span>
        </div>
      </div>

      {/* Grid of Question Numbers */}
      <div className="pt-2">
        <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">
          Questions:
        </div>
        <div className="grid grid-cols-5 sm:grid-cols-5 gap-2.5">
          {questions.map((q, idx) => {
            const status: PaletteStatus = paletteStatus[q.id] || 'not_visited';
            const isActive = currentIndex === idx;

            let statusClasses = 'bg-slate-200 text-slate-900 dark:bg-slate-700 dark:text-slate-100 hover:bg-slate-300';
            if (status === 'answered') {
              statusClasses = 'bg-emerald-700 text-white hover:bg-emerald-800 shadow-xs';
            } else if (status === 'unanswered') {
              statusClasses = 'bg-rose-700 text-white hover:bg-rose-800 shadow-xs';
            } else if (status === 'marked_for_review') {
              statusClasses = 'bg-purple-700 text-white hover:bg-purple-800 shadow-xs';
            }

            return (
              <button
                key={q.id}
                type="button"
                aria-current={isActive ? 'step' : undefined}
                aria-label={`Question ${idx + 1}: ${status.replace('_', ' ')}`}
                onClick={() => onSelectQuestion(idx)}
                className={`relative h-11 w-full rounded-lg font-bold text-sm flex items-center justify-center transition-all cursor-pointer focus:outline-hidden ${statusClasses} ${
                  isActive
                    ? 'ring-3 ring-blue-600 ring-offset-2 dark:ring-offset-slate-900 scale-105 z-10'
                    : ''
                }`}
                title={`Question ${idx + 1}: ${status.replace('_', ' ')}`}
              >
                {idx + 1}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export default QuestionPalette;
