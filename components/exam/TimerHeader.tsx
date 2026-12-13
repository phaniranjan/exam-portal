'use client';

import React, { useMemo } from 'react';
import { Clock, AlertTriangle, Send } from 'lucide-react';

interface TimerHeaderProps {
  paperTitle: string;
  classLevel: number;
  secondsRemaining: number;
  onSubmitClick: () => void;
  isSubmitted?: boolean;
}

export const TimerHeader: React.FC<TimerHeaderProps> = ({
  paperTitle,
  classLevel,
  secondsRemaining,
  onSubmitClick,
  isSubmitted = false,
}) => {
  // Format seconds into HH:MM:SS
  const formattedTime = useMemo(() => {
    const hours = Math.floor(secondsRemaining / 3600);
    const minutes = Math.floor((secondsRemaining % 3600) / 60);
    const seconds = secondsRemaining % 60;

    const pad = (n: number) => n.toString().padStart(2, '0');
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }, [secondsRemaining]);

  const isLowTime = secondsRemaining <= 300 && secondsRemaining > 0; // Less than 5 minutes
  const isTimeUp = secondsRemaining === 0;

  return (
    <header className="sticky top-0 z-30 w-full bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shadow-xs">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
        {/* Left: Exam title & Class Badge */}
        <div className="flex items-center space-x-3 min-w-0">
          <span className="inline-flex items-center px-2.5 py-1 rounded-md text-xs font-bold tracking-wide uppercase bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300">
            Class {classLevel}
          </span>
          <h1 className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100 truncate">
            {paperTitle}
          </h1>
        </div>

        {/* Right: Countdown Timer & Submit Action */}
        <div className="flex items-center space-x-3 sm:space-x-4 shrink-0">
          {/* Timer Display */}
          <div
            role="timer"
            aria-live="off"
            aria-label={`Time remaining: ${formattedTime}`}
            className={`flex items-center space-x-2 px-3 py-1.5 rounded-lg border font-mono text-sm sm:text-base font-semibold transition-colors ${
              isTimeUp
                ? 'bg-red-50 text-red-900 border-red-300 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800'
                : isLowTime
                ? 'bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                : 'bg-slate-100 text-slate-900 border-slate-300 dark:bg-slate-800 dark:text-slate-100 dark:border-slate-700'
            }`}
          >
            {isLowTime || isTimeUp ? (
              <AlertTriangle className="w-4 h-4 text-amber-800 dark:text-amber-300 shrink-0" />
            ) : (
              <Clock className="w-4 h-4 text-slate-700 dark:text-slate-300 shrink-0" />
            )}
            <div className="flex flex-col sm:flex-row sm:items-center sm:gap-1.5 leading-none">
              <span className="text-[10px] sm:text-xs uppercase font-sans text-slate-700 dark:text-slate-300">
                Time Left:
              </span>
              <span>{formattedTime}</span>
            </div>
          </div>

          {/* Submit Button */}
          {!isSubmitted && (
            <button
              type="button"
              onClick={onSubmitClick}
              className="inline-flex items-center space-x-1.5 px-4 py-2 min-h-[44px] rounded-lg bg-emerald-700 hover:bg-emerald-800 active:bg-emerald-900 text-white font-semibold text-sm transition-colors shadow-xs focus:outline-hidden focus:ring-2 focus:ring-emerald-600 focus:ring-offset-2"
            >
              <Send className="w-4 h-4" />
              <span>Submit Test</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};

export default TimerHeader;
