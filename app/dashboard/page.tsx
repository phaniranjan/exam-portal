import { Suspense } from 'react';
import StudentDashboardClient from '@/components/dashboard/StudentDashboardClient';
import { loadStudentDashboardSsrData } from '@/lib/studentDashboardLoader';

async function StudentDashboardLoader() {
  const result = await loadStudentDashboardSsrData();

  if (!result.ok) {
    return (
      <StudentDashboardClient
        initialDashboard={null}
        initialError={{ kind: result.kind, message: result.message }}
      />
    );
  }

  return (
    <StudentDashboardClient
      initialDashboard={result.dashboard}
      initialSubjectAnalytics={result.subjectAnalytics}
      initialSubjectAnalyticsError={result.subjectAnalyticsError}
      initialUnifiedAnalytics={result.unifiedAnalytics}
      initialUnifiedAnalyticsError={result.unifiedAnalyticsError}
      initialLearningPlan={result.learningPlan}
      initialLearningPlanError={result.learningPlanError}
    />
  );
}

export default function StudentDashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
          <div className="flex flex-col items-center space-y-3">
            <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
            <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
              Loading your study dashboard...
            </p>
          </div>
        </div>
      }
    >
      <StudentDashboardLoader />
    </Suspense>
  );
}
