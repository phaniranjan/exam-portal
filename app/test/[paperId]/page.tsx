import { Suspense } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import TestExamClient from '@/components/exam/TestExamClient';
import { ExamCatalogError, getTestPaperBySlug } from '@/lib/examService';
import { assertNoAnswerKeyLeak } from '@/src/application/dto/serverAssertions';

interface PageProps {
  params: Promise<{ paperId: string }>;
}

async function ExamPaperLoader({ params }: PageProps) {
  const { paperId } = await params;

  let bundle;
  try {
    bundle = await getTestPaperBySlug(paperId);
  } catch (err) {
    if (err instanceof ExamCatalogError) {
      return (
        <main className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-4">
          <div className="max-w-md w-full bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-md p-6 text-center space-y-4">
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              Exam Service Unavailable
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              We could not load this examination paper right now. Please try again later.
            </p>
            <Link
              href="/"
              className="inline-flex items-center justify-center px-5 py-2.5 min-h-[44px] rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold transition-colors"
            >
              Return Home
            </Link>
          </div>
        </main>
      );
    }
    throw err;
  }

  if (!bundle) {
    notFound();
  }

  assertNoAnswerKeyLeak(bundle);

  return (
    <TestExamClient
      paperId={paperId}
      initialPaper={bundle.paper}
      initialQuestions={bundle.questions}
      initialPassages={bundle.passages}
    />
  );
}

export default function TestPage({ params }: PageProps) {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
          <div className="flex flex-col items-center space-y-3">
            <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
            <h1 className="text-sm font-medium text-slate-700 dark:text-slate-300">
              Loading exam session...
            </h1>
          </div>
        </main>
      }
    >
      <ExamPaperLoader params={params} />
    </Suspense>
  );
}
