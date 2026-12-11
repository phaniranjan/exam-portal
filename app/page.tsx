import Link from 'next/link';
import { BookOpen, GraduationCap, Clock, Award, ShieldCheck, ArrowRight } from 'lucide-react';

export default function Home() {
  return (
    <div className="min-h-screen bg-gradient-to-b from-blue-50/50 to-white dark:from-slate-950 dark:to-slate-900 flex flex-col">
      {/* Top Navigation */}
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 backdrop-blur-md sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center font-bold text-lg shadow-xs">
              <GraduationCap className="w-6 h-6" />
            </div>
            <div>
              <span className="font-extrabold text-slate-900 dark:text-slate-100 text-lg tracking-tight">
                ExamPortal
              </span>
              <span className="ml-2 text-xs font-semibold px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300">
                AISSEE & JNVST
              </span>
            </div>
          </div>

          <div className="flex items-center space-x-2.5">
            <Link
              href="/dashboard"
              className="inline-flex items-center px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-semibold transition-colors"
            >
              Student Dashboard
            </Link>
            <Link
              href="/test/aissee-2024-class-6"
              className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors shadow-xs"
            >
              <span>Start Practice Test</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <main className="flex-1 max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-16 sm:py-24 flex flex-col items-center text-center">
        <div className="inline-flex items-center space-x-2 px-3.5 py-1.5 rounded-full bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300 text-xs sm:text-sm font-semibold mb-6">
          <ShieldCheck className="w-4 h-4" />
          <span>Real Exam Simulation • Zero Distractions • Safe for Students</span>
        </div>

        <h1 className="text-3xl sm:text-5xl font-black text-slate-900 dark:text-slate-100 tracking-tight leading-tight max-w-3xl">
          Fast, Clean CBT Examination Portal for{' '}
          <span className="text-blue-600 dark:text-blue-400">AISSEE & JNVST</span>
        </h1>

        <p className="mt-5 text-base sm:text-lg text-slate-600 dark:text-slate-400 max-w-2xl leading-relaxed">
          Designed specifically for Class 6 & 9 aspirants aged 10–14. Practice with authentic
          past papers, full LaTeX math formulas, reading comprehension, and automatic progress saving.
        </p>

        {/* CTA Card */}
        <div className="mt-10 w-full max-w-md bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-md p-6 text-left space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xs uppercase font-bold tracking-wider text-blue-600 dark:text-blue-400">
              Interactive Model Paper
            </span>
            <span className="text-xs font-semibold px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
              Ready to Start
            </span>
          </div>

          <div>
            <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              AISSEE 2024 Class 6 Official Paper
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Mathematics (KaTeX fractions & exponents), Intelligence patterns, and Reading Comprehension.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2 py-2 text-center text-xs">
            <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800">
              <div className="font-bold text-slate-900 dark:text-slate-100">5 Questions</div>
              <div className="text-slate-500">Practice Set</div>
            </div>
            <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800">
              <div className="font-bold text-slate-900 dark:text-slate-100">25 Mins</div>
              <div className="text-slate-500">Duration</div>
            </div>
            <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800">
              <div className="font-bold text-slate-900 dark:text-slate-100">12 Marks</div>
              <div className="text-slate-500">Max Score</div>
            </div>
          </div>

          <Link
            href="/test/aissee-2024-class-6"
            className="w-full inline-flex items-center justify-center space-x-2 px-5 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm transition-colors shadow-xs"
          >
            <span>Launch CBT Test Session</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>

        {/* Feature Highlights */}
        <div className="mt-16 grid grid-cols-1 sm:grid-cols-3 gap-6 w-full text-left">
          <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-2">
            <div className="w-9 h-9 rounded-xl bg-blue-100 dark:bg-blue-950 text-blue-600 flex items-center justify-center">
              <Clock className="w-5 h-5" />
            </div>
            <h4 className="font-bold text-slate-900 dark:text-slate-100 text-sm">
              Session Resumption
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Every click, answer choice, and timer second is synced to localStorage. Never lose your
              test if you refresh.
            </p>
          </div>

          <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-2">
            <div className="w-9 h-9 rounded-xl bg-emerald-100 dark:bg-emerald-950 text-emerald-600 flex items-center justify-center">
              <BookOpen className="w-5 h-5" />
            </div>
            <h4 className="font-bold text-slate-900 dark:text-slate-100 text-sm">
              Crisp Math & Passages
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              KaTeX rendering for fractions, powers, and equations, alongside split reading
              comprehension passages.
            </p>
          </div>

          <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-2">
            <div className="w-9 h-9 rounded-xl bg-purple-100 dark:bg-purple-950 text-purple-600 flex items-center justify-center">
              <Award className="w-5 h-5" />
            </div>
            <h4 className="font-bold text-slate-900 dark:text-slate-100 text-sm">
              Instant Detailed Scoring
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Comprehensive performance breakdown with full step-by-step explanations for every
              question.
            </p>
          </div>
        </div>
      </main>

      <footer className="border-t border-slate-200 dark:border-slate-800 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
        AISSEE & JNVST Entrance Exam Preparation Portal • Distraction-free CBT Environment
      </footer>
    </div>
  );
}
