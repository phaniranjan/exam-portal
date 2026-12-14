import { Suspense } from 'react';
import StudentUnifiedAnalyticsClient from '@/components/analytics/StudentUnifiedAnalyticsClient';
import { loadStudentAnalyticsSsrData } from '@/lib/studentAnalyticsLoader';

async function StudentUnifiedAnalyticsLoader() {
  const result = await loadStudentAnalyticsSsrData();

  if (!result.ok) {
    return (
      <StudentUnifiedAnalyticsClient
        initialAnalytics={null}
        initialError={{ kind: result.kind, message: result.message }}
      />
    );
  }

  return <StudentUnifiedAnalyticsClient initialAnalytics={result.analytics} />;
}

export default function StudentAnalyticsPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
          <div className="flex flex-col items-center space-y-3">
            <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
            <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
              Loading unified performance analytics...
            </p>
          </div>
        </div>
      }
    >
      <StudentUnifiedAnalyticsLoader />
    </Suspense>
  );
}
