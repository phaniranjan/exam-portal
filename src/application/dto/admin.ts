import type {
  AdminAuditLogEntry,
  AdminExamSectionSummary,
  AdminExamSummary,
  AdminSubjectSummary,
  HistoricalPaperQuestionProvenance,
  HistoricalPaperRecord,
  QuestionBankPagination,
  QuestionLifecycleStatus,
  QuestionVersionRecord,
  StaffRole,
} from '@/src/domain/admin';

export interface AdminPrincipalDto {
  readonly id: string;
  readonly displayName: string;
  readonly email: string | null;
  readonly accountType: 'staff';
  readonly accountStatus: string;
  readonly roles: readonly StaffRole[];
}

export interface AdminDashboardSummaryDto {
  readonly principal: AdminPrincipalDto;
  readonly lifecycleCounts: Readonly<Record<QuestionLifecycleStatus, number>>;
  readonly totalExams: number;
  readonly activeSubjects: number;
  readonly activeSections: number;
  readonly recentAuditLogs: readonly AdminAuditLogEntry[];
}

export interface AdminTaxonomyOverviewDto {
  readonly principal: AdminPrincipalDto;
  readonly exams: readonly AdminExamSummary[];
  readonly subjects: readonly AdminSubjectSummary[];
  readonly sections: readonly AdminExamSectionSummary[];
}

export interface AdminQuestionBankListDto {
  readonly principal: AdminPrincipalDto;
  readonly pagination: QuestionBankPagination;
  readonly items: readonly QuestionVersionRecord[];
}

export interface AdminQuestionAnswerKeyDto {
  readonly id: string;
  readonly questionVersionId: string;
  readonly revisionNumber: number;
  readonly isCurrent: boolean;
  readonly correctOption: string;
  readonly marks: number;
  readonly negativeMarks: number;
  readonly explanation: string | null;
}

export interface AdminQuestionVersionDetailDto {
  readonly version: QuestionVersionRecord;
  readonly answerKey: AdminQuestionAnswerKeyDto;
}

export interface AdminQuestionDetailDto {
  readonly principal: AdminPrincipalDto;
  readonly questionId: string;
  readonly versions: readonly AdminQuestionVersionDetailDto[];
}

export interface AdminHistoricalPaperListDto {
  readonly principal: AdminPrincipalDto;
  readonly pagination: QuestionBankPagination;
  readonly items: readonly HistoricalPaperRecord[];
}

export interface AdminHistoricalPaperDetailDto {
  readonly principal: AdminPrincipalDto;
  readonly paper: HistoricalPaperRecord;
  readonly questions: readonly HistoricalPaperQuestionProvenance[];
}
