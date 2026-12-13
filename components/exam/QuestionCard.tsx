'use client';

import React from 'react';
import type { PublicQuestion, PublicPassage } from '@/src/application/dto/exam';
import { getDisplayOptionOrder } from '@/lib/optionOrder';
import type { OptionChoice, PaletteStatus } from '@/hooks/useCBT';
import MathText from './MathText';
import {
  ChevronLeft,
  ChevronRight,
  Bookmark,
  RotateCcw,
  BookOpen,
  CheckCircle2,
} from 'lucide-react';

interface QuestionCardProps {
  question: PublicQuestion;
  passage?: PublicPassage | null;
  optionOrder?: readonly string[] | null;
  currentIndex: number;
  totalQuestions: number;
  currentResponse?: OptionChoice;
  paletteStatus?: PaletteStatus;
  readOnly?: boolean;
  onSelectOption: (questionId: string, option: OptionChoice) => void;
  onClearResponse: (questionId: string) => void;
  onToggleMarkForReview: (questionId: string) => void;
  onPrevious: () => void;
  onNext: () => void;
  isFirstQuestion: boolean;
  isLastQuestion: boolean;
  onSubmitClick: () => void;
}

const OPTION_KEYS: OptionChoice[] = ['A', 'B', 'C', 'D'];

export const QuestionCard: React.FC<QuestionCardProps> = ({
  question,
  passage,
  optionOrder,
  currentIndex,
  totalQuestions,
  currentResponse,
  paletteStatus,
  readOnly = false,
  onSelectOption,
  onClearResponse,
  onToggleMarkForReview,
  onPrevious,
  onNext,
  isFirstQuestion,
  isLastQuestion,
  onSubmitClick,
}) => {
  const isMarked = paletteStatus === 'marked_for_review';

  return (
    <div className="flex flex-col h-full bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
      {/* Top Question Info Bar */}
      <div className="flex items-center justify-between px-6 py-4 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center space-x-3">
          <span className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100">
            Question {currentIndex + 1} of {totalQuestions}
          </span>
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200">
            {question.section}
          </span>
        </div>
        <div className="flex items-center space-x-2 text-xs font-semibold text-slate-600 dark:text-slate-400">
          <span className="text-emerald-700 dark:text-emerald-400">+{question.marks} marks</span>
          <span>•</span>
          <span>{question.negative_marks === 0 ? 'No negative marking' : `-${question.negative_marks}`}</span>
        </div>
      </div>

      {/* Main Content Area (Passage + Question Stem + Options) */}
      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {/* Reading Passage Panel (if present) */}
        {passage && (
          <div className="p-5 rounded-lg bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/50 text-slate-800 dark:text-slate-200">
            <div className="flex items-center space-x-2 mb-3 text-amber-800 dark:text-amber-400 font-semibold text-sm">
              <BookOpen className="w-4 h-4 shrink-0" />
              <span>Reading Passage: {passage.title || 'Comprehension'}</span>
            </div>
            <div className="text-sm leading-relaxed whitespace-pre-line text-slate-700 dark:text-slate-300">
              {passage.content}
            </div>
          </div>
        )}

        {/* Question Text with KaTeX */}
        <div className="text-base sm:text-lg font-medium text-slate-900 dark:text-slate-100 leading-relaxed">
          <MathText text={question.question_text} />
        </div>

        {/* Options Grid */}
        <div className="space-y-3 pt-2">
          {getDisplayOptionOrder(optionOrder).map((rawKey, displayIdx) => {
            const key = rawKey as OptionChoice;
            const optionText = question.options[key];
            if (!optionText) return null;

            const displayLabel = OPTION_KEYS[displayIdx] ?? key;
            const isSelected = currentResponse === key;

            return (
              <button
                key={key}
                type="button"
                disabled={readOnly}
                aria-pressed={isSelected}
                onClick={() => onSelectOption(question.id, key)}
                className={`w-full text-left p-4 min-h-[44px] rounded-xl border-2 transition-all flex items-center space-x-4 focus:outline-hidden focus:ring-2 focus:ring-blue-600/50 ${
                  readOnly ? 'cursor-default' : 'cursor-pointer'
                } ${
                  isSelected
                    ? 'border-blue-700 bg-blue-50 dark:bg-blue-950/40 text-blue-950 dark:text-blue-100 shadow-xs'
                    : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 bg-white dark:bg-slate-850 text-slate-900 dark:text-slate-100'
                }`}
              >
                {/* Option Letter Circle */}
                <div
                  className={`w-9 h-9 rounded-full flex items-center justify-center font-bold text-sm shrink-0 transition-colors ${
                    isSelected
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-600'
                  }`}
                >
                  {displayLabel}
                </div>

                {/* Option Text with KaTeX */}
                <div className="flex-1 text-sm sm:text-base font-normal">
                  <MathText text={optionText} />
                </div>

                {/* Selected Checkmark Indicator */}
                {isSelected && (
                  <CheckCircle2 className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0" />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Action and Navigation Toolbar */}
      <div className="px-6 py-4 bg-slate-50 dark:bg-slate-800/80 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        {/* Left Actions: Clear Response & Mark for Review */}
        <div className="flex items-center space-x-2 sm:space-x-3">
          <button
            type="button"
            disabled={readOnly}
            onClick={() => onToggleMarkForReview(question.id)}
            className={`inline-flex items-center space-x-1.5 px-3.5 py-2 min-h-[44px] rounded-lg text-sm font-medium border transition-colors disabled:opacity-50 ${
              isMarked
                ? 'bg-purple-100 text-purple-900 border-purple-300 dark:bg-purple-950/60 dark:text-purple-200 dark:border-purple-700'
                : 'bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700'
            }`}
          >
            <Bookmark className={`w-4 h-4 ${isMarked ? 'fill-purple-700 dark:fill-purple-300 text-purple-700 dark:text-purple-300' : ''}`} />
            <span>{isMarked ? 'Marked for Review' : 'Mark for Review'}</span>
          </button>

          {currentResponse && !readOnly && (
            <button
              type="button"
              onClick={() => onClearResponse(question.id)}
              className="inline-flex items-center space-x-1.5 px-3 py-2 min-h-[44px] rounded-lg text-sm font-medium text-slate-700 dark:text-slate-300 hover:text-red-700 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Clear Response</span>
            </button>
          )}
        </div>

        {/* Right Navigation: Previous & Next / Save */}
        <div className="flex items-center space-x-3 ml-auto">
          <button
            type="button"
            disabled={isFirstQuestion}
            onClick={onPrevious}
            className={`inline-flex items-center space-x-1 px-4 py-2 min-h-[44px] rounded-lg text-sm font-medium border transition-colors ${
              isFirstQuestion
                ? 'opacity-40 cursor-not-allowed bg-slate-100 dark:bg-slate-800 text-slate-500 border-slate-200 dark:border-slate-700'
                : 'bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700'
            }`}
          >
            <ChevronLeft className="w-4 h-4" />
            <span>Previous</span>
          </button>

          {isLastQuestion && !readOnly ? (
            <button
              type="button"
              onClick={onSubmitClick}
              className="inline-flex items-center space-x-1.5 px-5 py-2 min-h-[44px] rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold transition-colors shadow-xs"
            >
              <span>Review & Submit</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          ) : !isLastQuestion ? (
            <button
              type="button"
              onClick={onNext}
              className="inline-flex items-center space-x-1.5 px-5 py-2 min-h-[44px] rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold transition-colors shadow-xs"
            >
              <span>{readOnly ? 'Next' : 'Save & Next'}</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
};

export default QuestionCard;
