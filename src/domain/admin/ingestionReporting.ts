import type { EvaluatedCoverageMatrixItem } from '@/src/domain/admin/coverageReadiness';
import {
  DUPLICATE_METRICS_LIMITATION_NOTE,
  LINEAGE_LIMITATION_NOTE,
  recomputeExtractedDraftValidation,
  type DetailedIngestionQualitySummary,
  type ExtractedQuestionDraftRecord,
  type IngestionAuditEventRecord,
  type IngestionQualityBreakdownRow,
  type IngestionQualityReportScope,
  type PdfKind,
  type SourceDocumentRecord,
} from '@/src/domain/admin/ingestion';

const LOW_LEGIBILITY_FLAGS = new Set([
  'LOW_SCAN_RESOLUTION',
  'LOW_SCAN_CONTRAST',
  'BLURRY_SCAN_PAGE',
  'INSUFFICIENT_OCR_CONTENT',
]);

function extractRawAiSuggestedOption(
  rawJson: Readonly<Record<string, unknown>> | null | undefined
): string | null {
  if (!rawJson) return null;
  const candidate =
    typeof rawJson.suggested_correct_option === 'string'
      ? rawJson.suggested_correct_option
      : typeof rawJson.suggestedCorrectOption === 'string'
        ? rawJson.suggestedCorrectOption
        : '';
  const norm = candidate.trim().toUpperCase();
  return norm === 'A' || norm === 'B' || norm === 'C' || norm === 'D' ? norm : null;
}

export function deduplicateSourceDocumentLineage(params: {
  readonly documents: readonly SourceDocumentRecord[];
  readonly jobs: readonly Readonly<Record<string, unknown>>[];
  readonly scopedToSingleDocument?: boolean;
}): {
  readonly activeDocuments: readonly SourceDocumentRecord[];
  readonly effectiveJobByDocumentId: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  readonly totalSourceDocuments: number;
  readonly deduplicatedDocumentCount: number;
  readonly supersededReprocessCount: number;
} {
  const effectiveJobByDocumentId = new Map<string, Readonly<Record<string, unknown>>>();

  for (const job of params.jobs) {
    if (String(job.status ?? '') !== 'EXTRACTED') continue;
    const docId = String(job.sourceDocumentId ?? '');
    if (!docId) continue;
    const existing = effectiveJobByDocumentId.get(docId);
    const attempt = Number(job.attemptCount ?? 0);
    const existingAttempt = existing ? Number(existing.attemptCount ?? 0) : -1;
    if (!existing || attempt > existingAttempt) {
      effectiveJobByDocumentId.set(docId, job);
    }
  }

  if (params.scopedToSingleDocument) {
    return {
      activeDocuments: params.documents,
      effectiveJobByDocumentId,
      totalSourceDocuments: params.documents.length,
      deduplicatedDocumentCount: params.documents.length,
      supersededReprocessCount: 0,
    };
  }

  // Group strictly by canonical checksum + exam + class + year lineage (never by originalFilename)
  const chosenByLineage = new Map<string, SourceDocumentRecord>();
  for (const doc of params.documents) {
    const key = `${doc.sha256Checksum}|${doc.examId}|${doc.targetClass}|${doc.year}`;
    const current = chosenByLineage.get(key);
    if (!current) {
      chosenByLineage.set(key, doc);
      continue;
    }
    const docHasExtracted = effectiveJobByDocumentId.has(doc.id) ? 1 : 0;
    const currHasExtracted = effectiveJobByDocumentId.has(current.id) ? 1 : 0;
    if (
      docHasExtracted > currHasExtracted ||
      (docHasExtracted === currHasExtracted && doc.reprocessRevision > current.reprocessRevision) ||
      (docHasExtracted === currHasExtracted &&
        doc.reprocessRevision === current.reprocessRevision &&
        doc.createdAt > current.createdAt)
    ) {
      chosenByLineage.set(key, doc);
    }
  }

  const activeDocuments = Array.from(chosenByLineage.values());
  return {
    activeDocuments,
    effectiveJobByDocumentId,
    totalSourceDocuments: params.documents.length,
    deduplicatedDocumentCount: activeDocuments.length,
    supersededReprocessCount: Math.max(0, params.documents.length - activeDocuments.length),
  };
}

export function computeDetailedIngestionQualityMetrics(input: {
  readonly documents: readonly SourceDocumentRecord[];
  readonly jobs: readonly Readonly<Record<string, unknown>>[];
  readonly drafts: readonly ExtractedQuestionDraftRecord[];
  readonly scopedToSingleDocument?: boolean;
}): DetailedIngestionQualitySummary {
  const {
    activeDocuments,
    effectiveJobByDocumentId,
    totalSourceDocuments,
    deduplicatedDocumentCount,
    supersededReprocessCount,
  } = deduplicateSourceDocumentLineage({
    documents: input.documents,
    jobs: input.jobs,
    scopedToSingleDocument: input.scopedToSingleDocument,
  });

  const activeDocIds = new Set(activeDocuments.map((d) => d.id));
  const activeDrafts = input.drafts.filter((draft) => {
    if (!activeDocIds.has(draft.sourceDocumentId)) return false;
    const effJob = effectiveJobByDocumentId.get(draft.sourceDocumentId);
    if (!effJob || !draft.ingestionJobId) return true;
    return draft.ingestionJobId === String(effJob.id ?? '');
  });

  let totalPagesProcessed = 0;
  let pagesWithZeroQuestionsCount = 0;
  let lowLegibilityPageCount = 0;
  const pdfKindDistribution: Record<PdfKind, number> = {
    DIGITAL: 0,
    SCANNED: 0,
    MIXED: 0,
    UNKNOWN: 0,
  };

  for (const doc of activeDocuments) {
    pdfKindDistribution[doc.pdfKind] = (pdfKindDistribution[doc.pdfKind] ?? 0) + 1;
    const effJob = effectiveJobByDocumentId.get(doc.id);
    const summary = (effJob?.extractionSummary ?? {}) as Record<string, unknown>;
    const pages =
      typeof summary.pageCount === 'number' ? summary.pageCount : (doc.pageCount ?? 0);
    totalPagesProcessed += pages;
    if (Array.isArray(summary.pagesWithZeroQuestions)) {
      pagesWithZeroQuestionsCount += summary.pagesWithZeroQuestions.length;
    }
    if (Array.isArray(summary.lowLegibilityPages)) {
      lowLegibilityPageCount += summary.lowLegibilityPages.length;
    }
  }

  const flagCounts: Record<string, number> = {};
  const validationCodeCounts: Record<string, number> = {};
  const turnarounds: number[] = [];

  let blockingErrorCount = 0;
  let draftsWithBlockingErrorsCount = 0;
  let advisoryWarningCount = 0;
  let lowLegibilityQuestionCount = 0;
  let diagramReviewRequiredCount = 0;
  let unknownTaxonomyCount = 0;
  let withSuggestedAnswerCount = 0;
  let missingAnswerKeyCount = 0;
  let humanVerifiedAnswerKeyCount = 0;
  let aiSuggestedAnswerEligibleCount = 0;
  let answerKeyMismatchCount = 0;
  let unresolvedAnswerKeyReviewCount = 0;
  let nearDuplicateCandidateCount = 0;
  let pendingCount = 0;
  let editedCount = 0;
  let inReviewCount = 0;
  let approvedCount = 0;
  let rejectedCount = 0;
  let promotedCount = 0;
  let fourEyesApprovedCount = 0;
  let draftsBlockedByValidationCount = 0;
  let awaitingSecondReviewerCount = 0;

  for (const rawDraft of activeDrafts) {
    const draft = recomputeExtractedDraftValidation(rawDraft);
    for (const flag of draft.extractionFlags) {
      flagCounts[flag] = (flagCounts[flag] ?? 0) + 1;
    }

    let draftBlocking = 0;
    let hasDiagramCode = draft.extractionFlags.includes('NEEDS_DIAGRAM_REVIEW');
    for (const rawErr of draft.validationErrors) {
      if (rawErr && typeof rawErr === 'object') {
        const err = rawErr as { code?: unknown; severity?: unknown };
        const code = typeof err.code === 'string' && err.code ? err.code : 'UNKNOWN';
        validationCodeCounts[code] = (validationCodeCounts[code] ?? 0) + 1;
        if (err.severity === 'error') {
          blockingErrorCount += 1;
          draftBlocking += 1;
        } else {
          advisoryWarningCount += 1;
        }
        if (code === 'NEEDS_DIAGRAM_REVIEW' || code === 'DIAGRAM_REFERENCE_MISMATCH') {
          hasDiagramCode = true;
        }
      }
    }

    if (draftBlocking > 0) draftsWithBlockingErrorsCount += 1;
    if (draft.extractionFlags.some((f) => LOW_LEGIBILITY_FLAGS.has(f))) {
      lowLegibilityQuestionCount += 1;
    }
    if (hasDiagramCode) diagramReviewRequiredCount += 1;
    if (
      !draft.suggestedSubjectId ||
      !draft.suggestedSectionId ||
      draft.extractionFlags.some(
        (f) => f === 'UNKNOWN_TAXONOMY' || f === 'AMBIGUOUS_TAXONOMY' || f === 'UNMAPPED_TAXONOMY'
      )
    ) {
      unknownTaxonomyCount += 1;
    }

    const normAns = draft.suggestedCorrectOption?.trim().toUpperCase() ?? '';
    const hasValidOpt = normAns === 'A' || normAns === 'B' || normAns === 'C' || normAns === 'D';
    if (hasValidOpt) withSuggestedAnswerCount += 1;
    if (!draft.suggestedCorrectOption || draft.extractionFlags.includes('MISSING_ANSWER_KEY')) {
      missingAnswerKeyCount += 1;
    }

    // Safeguard #5: AI suggestions are never treated as human verified
    const verifiedByHuman = Boolean(
      (draft.answerKeyVerifiedBy && draft.answerKeyVerifiedAt) ||
        (draft.reviewStatus === 'APPROVED' || draft.reviewStatus === 'PROMOTED'
          ? draft.approvedBy && draft.approvedAt
          : false)
    );
    if (verifiedByHuman) {
      humanVerifiedAnswerKeyCount += 1;
    } else if (draft.reviewStatus !== 'REJECTED') {
      unresolvedAnswerKeyReviewCount += 1;
    }

    const rawAiOpt =
      draft.extractionOrigin === 'AUTO_EXTRACTED'
        ? extractRawAiSuggestedOption(draft.rawExtractionJson)
        : null;
    if (rawAiOpt) {
      aiSuggestedAnswerEligibleCount += 1;
      if (hasValidOpt && normAns !== rawAiOpt) {
        answerKeyMismatchCount += 1;
      }
    }

    if (draft.nearDuplicateCandidateIds.length > 0) {
      nearDuplicateCandidateCount += 1;
    }

    if (draft.reviewStatus === 'PENDING') pendingCount += 1;
    else if (draft.reviewStatus === 'EDITED') editedCount += 1;
    else if (draft.reviewStatus === 'IN_REVIEW') inReviewCount += 1;
    else if (draft.reviewStatus === 'APPROVED') approvedCount += 1;
    else if (draft.reviewStatus === 'REJECTED') rejectedCount += 1;
    else if (draft.reviewStatus === 'PROMOTED') promotedCount += 1;

    if (
      (draft.reviewStatus === 'APPROVED' || draft.reviewStatus === 'PROMOTED') &&
      draft.approvedBy &&
      draft.preparedBy !== draft.approvedBy
    ) {
      fourEyesApprovedCount += 1;
    }

    const inQueue =
      draft.reviewStatus === 'PENDING' ||
      draft.reviewStatus === 'EDITED' ||
      draft.reviewStatus === 'IN_REVIEW';
    if (inQueue && draftBlocking > 0) {
      draftsBlockedByValidationCount += 1;
    } else if (inQueue && draftBlocking === 0 && hasValidOpt && !draft.approvedBy) {
      awaitingSecondReviewerCount += 1;
    }

    const decisionTs = draft.approvedAt ?? draft.reviewedAt;
    if (
      (draft.reviewStatus === 'APPROVED' ||
        draft.reviewStatus === 'REJECTED' ||
        draft.reviewStatus === 'PROMOTED') &&
      decisionTs
    ) {
      const startMs = Date.parse(draft.createdAt);
      const endMs = Date.parse(decisionTs);
      if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
        turnarounds.push(Math.max(0, (endMs - startMs) / 1000));
      }
    }
  }

  let averageReviewTurnaroundSeconds: number | null = null;
  let medianReviewTurnaroundSeconds: number | null = null;
  if (turnarounds.length > 0) {
    const sortedTurnarounds = [...turnarounds].sort((a, b) => a - b);
    const sum = sortedTurnarounds.reduce((acc, v) => acc + v, 0);
    averageReviewTurnaroundSeconds = Number((sum / sortedTurnarounds.length).toFixed(2));
    const mid = Math.floor(sortedTurnarounds.length / 2);
    const medianVal =
      sortedTurnarounds.length % 2 === 1
        ? sortedTurnarounds[mid]!
        : (sortedTurnarounds[mid - 1]! + sortedTurnarounds[mid]!) / 2;
    medianReviewTurnaroundSeconds = Number(medianVal.toFixed(2));
  }

  return {
    lineageStrategy: 'CHECKSUM_EXAM_CLASS_YEAR',
    lineageLimitationNote: LINEAGE_LIMITATION_NOTE,
    totalSourceDocuments,
    deduplicatedDocumentCount,
    supersededReprocessCount,
    totalPagesProcessed,
    totalExtractedQuestions: activeDrafts.length,
    questionsPerPage:
      totalPagesProcessed > 0
        ? Number((activeDrafts.length / totalPagesProcessed).toFixed(2))
        : null,
    pagesWithZeroQuestionsCount,
    blockingErrorCount,
    draftsWithBlockingErrorsCount,
    advisoryWarningCount,
    flagCounts,
    validationCodeCounts,
    pdfKindDistribution,
    lowLegibilityPageCount,
    lowLegibilityQuestionCount,
    diagramReviewRequiredCount,
    unknownTaxonomyCount,
    withSuggestedAnswerCount,
    missingAnswerKeyCount,
    humanVerifiedAnswerKeyCount,
    aiSuggestedAnswerEligibleCount,
    answerKeyMismatchCount,
    unresolvedAnswerKeyReviewCount,
    duplicateMetricsStatus: 'CANDIDATES_ONLY',
    duplicateMetricsLimitationNote: DUPLICATE_METRICS_LIMITATION_NOTE,
    nearDuplicateCandidateCount,
    confirmedDuplicateCount: null,
    falsePositiveDuplicateCount: null,
    duplicateRate: null,
    pendingCount,
    editedCount,
    inReviewCount,
    approvedCount,
    rejectedCount,
    promotedCount,
    fourEyesApprovedCount,
    fourEyesCompletionRate:
      activeDrafts.length > 0
        ? Number((fourEyesApprovedCount / activeDrafts.length).toFixed(4))
        : null,
    draftsBlockedByValidationCount,
    awaitingSecondReviewerCount,
    averageReviewTurnaroundSeconds,
    medianReviewTurnaroundSeconds,
  };
}

/**
 * Deduplicates combined audit events (Safeguard #3):
 * Uses content_review_history for all draft lifecycle transitions (`crh:<id>`) and
 * keeps admin_audit_logs strictly for operational events (`aal:<id>`, targetType in
 * source_document/ingestion_job/ingestion_batch), preventing duplicate APPROVED/PROMOTED rows.
 */
export function deduplicateCombinedIngestionAuditEvents(
  events: readonly IngestionAuditEventRecord[]
): readonly IngestionAuditEventRecord[] {
  const seen = new Set<string>();
  const filtered: IngestionAuditEventRecord[] = [];
  for (const event of events) {
    if (
      event.eventSource === 'admin_audit_logs' &&
      event.targetType === 'extracted_question'
    ) {
      continue;
    }
    if (seen.has(event.eventId)) continue;
    seen.add(event.eventId);
    filtered.push(event);
  }
  return filtered.sort((a, b) => {
    if (a.createdAt !== b.createdAt) {
      return a.createdAt > b.createdAt ? -1 : 1;
    }
    return a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0;
  });
}

function isLeadingWhitespaceOrControlChar(code: number): boolean {
  if (code <= 0x20 || code === 0x7f) return true;
  return /\s/.test(String.fromCharCode(code));
}

export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  let str = String(value);
  if (!/^-\d+(?:\.\d+)?$/.test(str) && str.length > 0) {
    let idx = 0;
    while (idx < str.length && isLeadingWhitespaceOrControlChar(str.charCodeAt(idx))) {
      idx += 1;
    }
    const firstNonWs = str[idx];
    const firstCode = str.charCodeAt(0);
    const startsWithControl = firstCode < 0x20 || firstCode === 0x7f;
    if (
      startsWithControl ||
      firstNonWs === '=' ||
      firstNonWs === '+' ||
      firstNonWs === '-' ||
      firstNonWs === '@'
    ) {
      str = `'${str}`;
    }
  }
  if (/[",\t\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatIngestionQualityReportCsv(input: {
  readonly scope: IngestionQualityReportScope;
  readonly generatedAtIso: string;
  readonly summary: DetailedIngestionQualitySummary;
  readonly breakdowns: readonly IngestionQualityBreakdownRow[];
}): string {
  const headers = [
    'record_type',
    'scope',
    'scope_key',
    'label',
    'exam_name',
    'target_class',
    'reprocess_revision',
    'total_source_documents',
    'deduplicated_documents',
    'superseded_reprocesses',
    'total_pages_processed',
    'total_extracted_questions',
    'questions_per_page',
    'pages_with_zero_questions',
    'blocking_error_count',
    'drafts_with_blocking_errors',
    'advisory_warning_count',
    'low_legibility_pages',
    'low_legibility_questions',
    'diagram_review_required',
    'unknown_taxonomy',
    'with_suggested_answer',
    'missing_answer_key',
    'human_verified_answer_keys',
    'ai_suggested_answer_eligible',
    'answer_key_mismatches',
    'unresolved_answer_key_reviews',
    'near_duplicate_candidates',
    'duplicate_metrics_status',
    'pending_count',
    'edited_count',
    'in_review_count',
    'approved_count',
    'rejected_count',
    'promoted_count',
    'four_eyes_approved_count',
    'four_eyes_completion_rate',
    'blocked_by_validation_count',
    'awaiting_second_reviewer_count',
    'avg_review_turnaround_seconds',
    'median_review_turnaround_seconds',
    'generated_at_utc',
  ];

  const s = input.summary;
  const rows: unknown[][] = [
    headers,
    [
      'SUMMARY',
      input.scope,
      'all',
      `Summary (${input.scope})`,
      '',
      '',
      '',
      s.totalSourceDocuments,
      s.deduplicatedDocumentCount,
      s.supersededReprocessCount,
      s.totalPagesProcessed,
      s.totalExtractedQuestions,
      s.questionsPerPage ?? '',
      s.pagesWithZeroQuestionsCount,
      s.blockingErrorCount,
      s.draftsWithBlockingErrorsCount,
      s.advisoryWarningCount,
      s.lowLegibilityPageCount,
      s.lowLegibilityQuestionCount,
      s.diagramReviewRequiredCount,
      s.unknownTaxonomyCount,
      s.withSuggestedAnswerCount,
      s.missingAnswerKeyCount,
      s.humanVerifiedAnswerKeyCount,
      s.aiSuggestedAnswerEligibleCount,
      s.answerKeyMismatchCount,
      s.unresolvedAnswerKeyReviewCount,
      s.nearDuplicateCandidateCount,
      s.duplicateMetricsStatus,
      s.pendingCount,
      s.editedCount,
      s.inReviewCount,
      s.approvedCount,
      s.rejectedCount,
      s.promotedCount,
      s.fourEyesApprovedCount,
      s.fourEyesCompletionRate ?? '',
      s.draftsBlockedByValidationCount,
      s.awaitingSecondReviewerCount,
      s.averageReviewTurnaroundSeconds ?? '',
      s.medianReviewTurnaroundSeconds ?? '',
      input.generatedAtIso,
    ],
  ];

  for (const row of input.breakdowns) {
    rows.push([
      'BREAKDOWN',
      input.scope,
      row.scopeKey,
      row.label,
      row.examName ?? '',
      row.targetClass ?? '',
      row.reprocessRevision ?? '',
      row.documentCount,
      row.documentCount,
      '',
      row.totalPagesProcessed,
      row.totalExtractedQuestions,
      row.totalPagesProcessed > 0
        ? Number((row.totalExtractedQuestions / row.totalPagesProcessed).toFixed(2))
        : '',
      '',
      '',
      row.draftsWithBlockingErrorsCount,
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      row.humanVerifiedAnswerKeyCount,
      '',
      '',
      '',
      '',
      s.duplicateMetricsStatus,
      '',
      '',
      '',
      row.approvedOrPromotedCount,
      row.rejectedCount,
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      input.generatedAtIso,
    ]);
  }

  return rows.map((r) => r.map(escapeCsvCell).join(',')).join('\r\n') + '\r\n';
}

export function formatContentCoverageCsv(input: {
  readonly generatedAtIso: string;
  readonly items: readonly EvaluatedCoverageMatrixItem[];
}): string {
  const headers = [
    'row_key',
    'target_type',
    'exam_name',
    'target_class',
    'year',
    'title',
    'source_filename',
    'pdf_kind',
    'ingestion_status',
    'copyright_verified',
    'expected_questions',
    'expected_questions_state',
    'extracted_questions',
    'missing_questions',
    'linked_questions',
    'answer_keys_verified',
    'answer_keys_awaiting',
    'answer_key_discrepancies',
    'subject_verified',
    'topic_verified',
    'unresolved_classification',
    'near_duplicate_candidates',
    'confirmed_duplicates_state',
    'paper_lifecycle_status',
    'historical_playback_status',
    'historical_blockers',
    'mock_eligibility_status',
    'mock_eligible_questions',
    'generated_at_utc',
  ];

  const rows: unknown[][] = [headers];
  for (const item of input.items) {
    rows.push([
      item.rowKey,
      item.targetType,
      item.examName ?? '',
      item.targetClass,
      item.year,
      item.title,
      item.sourceFilename ?? '',
      item.pdfKind ?? 'UNKNOWN',
      item.ingestionStatus,
      item.copyrightVerified === null ? 'UNKNOWN' : item.copyrightVerified ? 'YES' : 'NO',
      item.metrics.expectedQuestions.value ?? '',
      item.metrics.expectedQuestions.state,
      item.metrics.extractedQuestions,
      item.metrics.missingQuestions.value ?? '',
      item.metrics.linkedQuestions,
      item.metrics.answerKeysVerified,
      item.metrics.answerKeysAwaiting,
      item.metrics.answerKeyDiscrepancies,
      item.metrics.subjectVerifiedCount,
      item.metrics.topicVerifiedCount,
      item.metrics.unresolvedClassificationIssues,
      item.metrics.nearDuplicateCandidates,
      item.metrics.confirmedDuplicates.state,
      item.paperLifecycleStatus ?? '',
      item.historicalPlayback.status,
      item.historicalPlayback.blockerCodes.join('|'),
      item.mockGeneration.status,
      item.mockGeneration.eligibleCount,
      input.generatedAtIso,
    ]);
  }

  return rows.map((r) => r.map(escapeCsvCell).join(',')).join('\r\n') + '\r\n';
}
