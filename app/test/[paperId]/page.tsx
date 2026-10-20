import { Suspense } from 'react';
import TestExamClient from '@/components/exam/TestExamClient';
import { getTestPaperBySlug } from '@/lib/examService';

export function generateStaticParams() {
  return [
    { paperId: 'aissee-2024-class-6' },
    { paperId: 'aissee' },
  ];
}

interface PageProps {
  params: Promise<{ paperId: string }>;
}

export default async function TestPage({ params }: PageProps) {
  const { paperId } = await params;
  const bundle = await getTestPaperBySlug(paperId);

  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
          <div className="flex flex-col items-center space-y-3">
            <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
            <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
              Loading exam session...
            </p>
          </div>
        </div>
      }
    >
      <TestExamClient
        paperId={paperId}
        initialPaper={bundle.paper}
        initialQuestions={bundle.questions}
        initialPassages={bundle.passages}
      />
    </Suspense>
  );
}
