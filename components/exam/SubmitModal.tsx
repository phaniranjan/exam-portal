'use client';

import React from 'react';
import { AlertCircle, CheckCircle2, HelpCircle, Bookmark, X } from 'lucide-react';

interface SubmitModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  stats: {
    answered: number;
    unanswered: number;
    markedForReview: number;
    notVisited: number;
    total: number;
  };
}

export const SubmitModal: React.FC<SubmitModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  stats,
}) => {
  if (!isOpen) return null;

  const totalIncomplete = stats.unanswered + stats.notVisited;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="relative w-full max-w-md bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 p-6 space-y-6 animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center space-x-2">
            <AlertCircle className="w-6 h-6 text-blue-600 dark:text-blue-400" />
            <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              Submit Examination?
            </h3>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Warning if unanswered */}
        {totalIncomplete > 0 && (
          <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-xs sm:text-sm leading-relaxed">
            <span className="font-bold">Attention:</span> You have{' '}
            <span className="font-bold underline">{totalIncomplete} unanswered</span> question(s).
            Are you sure you are ready to conclude your test?
          </div>
        )}

        {/* Question Status Grid */}
        <div className="grid grid-cols-3 gap-3">
          <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 text-center">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 mx-auto mb-1" />
            <div className="text-xl font-bold text-emerald-700 dark:text-emerald-300">
              {stats.answered}
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-400 font-medium">Answered</div>
          </div>

          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 text-center">
            <HelpCircle className="w-5 h-5 text-rose-600 dark:text-rose-400 mx-auto mb-1" />
            <div className="text-xl font-bold text-rose-700 dark:text-rose-300">
              {totalIncomplete}
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-400 font-medium">Unanswered</div>
          </div>

          <div className="p-3 rounded-xl bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800/60 text-center">
            <Bookmark className="w-5 h-5 text-purple-600 dark:text-purple-400 mx-auto mb-1" />
            <div className="text-xl font-bold text-purple-700 dark:text-purple-300">
              {stats.markedForReview}
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-400 font-medium">Flagged</div>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center space-x-3 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold text-sm transition-colors"
          >
            Return to Exam
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="flex-1 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-semibold text-sm transition-colors shadow-xs"
          >
            Yes, Submit Now
          </button>
        </div>
      </div>
    </div>
  );
};

export default SubmitModal;
