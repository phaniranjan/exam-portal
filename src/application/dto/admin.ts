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
import type {
  DetailedIngestionQualitySummary,
  ExtractedQuestionDraftRecord,
  ExtractionQualitySummary,
  IngestionAuditEventRecord,
  IngestionBatchRecord,
  IngestionJobRecord,
  IngestionQualityBreakdownRow,
  IngestionQualityReportScope,
  SourceDocumentRecord,
} from '@/src/domain/admin/ingestion';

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

export interface AdminIngestionOverviewDto {
  readonly principal: AdminPrincipalDto;
  readonly batches: readonly IngestionBatchRecord[];
  readonly qualitySummary: ExtractionQualitySummary;
}

export interface AdminIngestionBatchDetailDto {
  readonly principal: AdminPrincipalDto;
  readonly batch: IngestionBatchRecord;
  readonly documents: readonly SourceDocumentRecord[];
  readonly jobs: readonly IngestionJobRecord[];
}

export interface AdminExtractionDraftQueueItemDto {
  readonly draft: ExtractedQuestionDraftRecord;
  readonly lowConfidence: boolean;
  readonly signedPageImageUrl: string | null;
  readonly signedDiagramUrl: string | null;
}

export interface AdminExtractionDraftQueueDto {
  readonly principal: AdminPrincipalDto;
  readonly qualitySummary: ExtractionQualitySummary;
  readonly items: readonly AdminExtractionDraftQueueItemDto[];
}

export interface AdminIngestionQualityReportDto {
  readonly principal: AdminPrincipalDto;
  readonly scope: IngestionQualityReportScope;
  readonly filters: {
    readonly batchId: string | null;
    readonly sourceDocumentId: string | null;
    readonly examId: string | null;
    readonly targetClass: 6 | 9 | null;
    readonly from: string | null;
    readonly to: string | null;
  };
  readonly generatedAt: string;
  readonly summary: DetailedIngestionQualitySummary;
  readonly breakdowns: readonly IngestionQualityBreakdownRow[];
}

export interface AdminIngestionAuditHistoryDto {
  readonly principal: AdminPrincipalDto;
  readonly items: readonly IngestionAuditEventRecord[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

import type {
  GeneratedMockPaperRecord,
  GeneratedPaperRunRecord,
  MockBlueprintRecord,
  MockGenerationShortfallDiagnostics,
} from '@/src/domain/admin/mocks';

export interface AdminMockOverviewDto {
  readonly principal: AdminPrincipalDto;
  readonly blueprints: readonly MockBlueprintRecord[];
  readonly generatedPapers: readonly GeneratedMockPaperRecord[];
  readonly recentRuns: readonly GeneratedPaperRunRecord[];
}

export interface AdminMockPreviewDto {
  readonly principal: AdminPrincipalDto;
  readonly blueprint: MockBlueprintRecord;
  readonly seed: string;
  readonly ok: boolean;
  readonly requestedQuestionCount: number;
  readonly selectedQuestionCount: number;
  readonly reusedRecentCount: number;
  readonly excludedRecentCount: number;
  readonly eligiblePoolCount: number;
  readonly diagnostics: MockGenerationShortfallDiagnostics | null;
  readonly selectedSummary: readonly {
    readonly questionNumber: number;
    readonly questionId: string;
    readonly questionVersionId: string;
    readonly sectionName: string;
    readonly topicLabel: string | null;
    readonly difficulty: string;
    readonly marks: number;
    readonly negativeMarks: number;
    readonly wasRecentlyUsed: boolean;
  }[];
}

export interface AdminMockPaperQuestionItemDto {
  readonly questionNumber: number;
  readonly questionId: string;
  readonly questionVersionId: string;
  readonly versionNumber: number;
  readonly sectionName: string;
  readonly topicLabel: string | null;
  readonly difficulty: string;
  readonly questionText: string;
  readonly marks: number;
  readonly negativeMarks: number;
}

export interface AdminGeneratedMockDetailDto {
  readonly principal: AdminPrincipalDto;
  readonly paper: GeneratedMockPaperRecord;
  readonly run: GeneratedPaperRunRecord | null;
  readonly questions: readonly AdminMockPaperQuestionItemDto[];
}
