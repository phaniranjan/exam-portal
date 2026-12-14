import { createHash, randomUUID } from 'node:crypto';
import type {
  AdminExtractionDraftQueueDto,
  AdminIngestionBatchDetailDto,
  AdminIngestionOverviewDto,
  AdminPrincipalDto,
} from '@/src/application/dto/admin';
import {
  AdminConflictError,
  AdminNotFoundError,
  AdminPayloadTooLargeError,
  assertStaffCapability,
  InvalidAdminInputError,
  pickPrimaryStaffRole,
  type AdminExamSectionSummary,
  type AdminExamSummary,
  type AdminPrincipal,
  type AdminSubjectSummary,
  type PaperLanguageCode,
  type QuestionDifficulty,
  type QuestionVersionRecord,
} from '@/src/domain/admin';
import {
  assertNoBlockingExtractionErrors,
  classifySourceDocumentDuplicate,
  INGESTION_MAX_BATCH_PDF_BYTES,
  INGESTION_MAX_FILES_PER_BATCH,
  INGESTION_MAX_PDF_BYTES,
  isLowConfidenceDraft,
  PRIVATE_INGESTION_ARTIFACTS_BUCKET,
  PRIVATE_SOURCE_PDF_BUCKET,
  recomputeExtractedDraftValidation,
  summarizeExtractionQuality,
  validateAndNormalizeIngestionUploadInput,
  validateExtractedDraftReviewTransition,
  validatePdfBinaryHeader,
  type DraftReviewAction,
  type DuplicateResolutionMode,
  type ExtractedQuestionDraftRecord,
  type IngestionBatchRecord,
  type IngestionJobRecord,
  type PdfKind,
  type SourceDocumentRecord,
} from '@/src/domain/admin/ingestion';

export interface CreateBatchDocumentAndJobInput {
  readonly actorUserId: string;
  readonly actorRole: 'admin' | 'content_manager';
  readonly batchId: string;
  readonly batchName: string;
  readonly totalDocuments: number;
  readonly examId: string;
  readonly targetClass: 6 | 9;
  readonly year: number;
  readonly languageCode: PaperLanguageCode;
  readonly historicalPaperId: string | null;
  readonly originalFilename: string;
  readonly storageBucket: string;
  readonly storageObjectPath: string;
  readonly fileSizeBytes: number;
  readonly sha256Checksum: string;
  readonly reprocessRevision: number;
  readonly pdfKind: PdfKind;
  readonly officialSource: string;
  readonly officialSourceUrl: string | null;
  readonly copyrightVerified: boolean;
  readonly rightsNotes: string | null;
  readonly duplicateResolution: DuplicateResolutionMode;
  readonly enqueueJob: boolean;
}

export interface IngestionStoragePort {
  uploadPrivatePdf(input: {
    readonly bucket: string;
    readonly objectPath: string;
    readonly bytes: Uint8Array;
  }): Promise<void>;
  createSignedReadUrl(bucket: string, objectPath: string, expiresSeconds?: number): Promise<string | null>;
}

export interface AdminIngestionRepository {
  findExamById(examId: string): Promise<AdminExamSummary | null>;
  findSubjectById(subjectId: string): Promise<AdminSubjectSummary | null>;
  findExamSectionById(sectionId: string): Promise<AdminExamSectionSummary | null>;
  findSourceDocumentsByChecksum(sha256Checksum: string): Promise<readonly SourceDocumentRecord[]>;
  findSourceDocumentById(documentId: string): Promise<SourceDocumentRecord | null>;
  listIngestionBatches(): Promise<readonly IngestionBatchRecord[]>;
  findIngestionBatchDetail(batchId: string): Promise<{
    readonly batch: IngestionBatchRecord;
    readonly documents: readonly SourceDocumentRecord[];
    readonly jobs: readonly IngestionJobRecord[];
  } | null>;
  createBatchDocumentAndJob(input: CreateBatchDocumentAndJobInput): Promise<{
    readonly batch: IngestionBatchRecord;
    readonly sourceDocument: SourceDocumentRecord;
    readonly job: IngestionJobRecord | null;
  }>;
  controlIngestionJob(input: {
    readonly actorUserId: string;
    readonly actorRole: 'admin' | 'content_manager';
    readonly jobId: string;
    readonly action: 'retry' | 'cancel';
  }): Promise<{
    readonly batch: IngestionBatchRecord;
    readonly job: IngestionJobRecord;
  }>;
  listExtractedDrafts(filter?: {
    readonly sourceDocumentId?: string;
    readonly batchId?: string;
    readonly reviewStatus?: string;
  }): Promise<readonly ExtractedQuestionDraftRecord[]>;
  findExtractedDraftById(draftId: string): Promise<ExtractedQuestionDraftRecord | null>;
  reviewExtractedDraft(input: {
    readonly draftId: string;
    readonly actorUserId: string;
    readonly actorRole: 'admin' | 'content_manager' | 'reviewer';
    readonly action: DraftReviewAction;
    readonly nextStatus: ExtractedQuestionDraftRecord['reviewStatus'];
    readonly preparedBy: string;
    readonly reviewedBy: string | null;
    readonly approvedBy: string | null;
    readonly approvedAt: string | null;
    readonly reviewNotes: string | null;
    readonly edits?: Record<string, unknown> | null;
    readonly extractionFlags?: readonly string[];
    readonly validationErrors?: readonly unknown[];
  }): Promise<ExtractedQuestionDraftRecord>;
  promoteApprovedDraftToBank(input: {
    readonly actorUserId: string;
    readonly actorRole: 'admin' | 'reviewer';
    readonly draftId: string;
    readonly subjectId: string;
    readonly sectionId: string;
    readonly topicLabel?: string | null;
    readonly difficulty?: QuestionDifficulty | null;
  }): Promise<QuestionVersionRecord>;
}

function toPrincipalDto(principal: AdminPrincipal): AdminPrincipalDto {
  return {
    id: principal.id,
    displayName: principal.displayName,
    email: principal.email,
    accountType: 'staff',
    accountStatus: principal.accountStatus,
    roles: principal.roles,
  };
}

export interface RegisterPdfDocumentInput {
  readonly examId: string;
  readonly targetClass: number;
  readonly year: number;
  readonly languageCode: string;
  readonly historicalPaperId?: string | null;
  readonly originalFilename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly pdfKind?: string;
  readonly officialSource: string;
  readonly officialSourceUrl?: string | null;
  readonly copyrightVerified: boolean;
  readonly rightsNotes?: string | null;
  readonly duplicateAction?: 'EXPLICIT_REPROCESS' | 'RESOLVE_METADATA_CONFLICT';
}

export class AdminIngestionService {
  constructor(
    private readonly repo: AdminIngestionRepository,
    private readonly storage: IngestionStoragePort
  ) {}

  async getOverview(principal: AdminPrincipal): Promise<AdminIngestionOverviewDto> {
    assertStaffCapability(principal, 'view_admin_portal');
    const [batches, drafts] = await Promise.all([
      this.repo.listIngestionBatches(),
      this.repo.listExtractedDrafts(),
    ]);
    return {
      principal: toPrincipalDto(principal),
      batches,
      qualitySummary: summarizeExtractionQuality(drafts),
    };
  }

  async getBatchDetail(
    principal: AdminPrincipal,
    batchId: string
  ): Promise<AdminIngestionBatchDetailDto> {
    assertStaffCapability(principal, 'view_admin_portal');
    const id = batchId?.trim() ?? '';
    if (!id) throw new InvalidAdminInputError('batchId is required.');
    const detail = await this.repo.findIngestionBatchDetail(id);
    if (!detail) {
      throw new AdminNotFoundError(`Ingestion batch "${id}" was not found.`);
    }
    return {
      principal: toPrincipalDto(principal),
      ...detail,
    };
  }

  async registerPdfUploadBatch(
    principal: AdminPrincipal,
    input: {
      readonly batchName: string;
      readonly documents: readonly RegisterPdfDocumentInput[];
    }
  ): Promise<{
    readonly batch: IngestionBatchRecord;
    readonly documents: readonly SourceDocumentRecord[];
    readonly jobs: readonly IngestionJobRecord[];
  }> {
    assertStaffCapability(principal, 'manage_ingestion');
    const batchName = input.batchName?.trim() ?? '';
    if (batchName.length < 3 || batchName.length > 180) {
      throw new InvalidAdminInputError('batchName must be between 3 and 180 characters.');
    }
    if (
      !Array.isArray(input.documents) ||
      input.documents.length === 0 ||
      input.documents.length > INGESTION_MAX_FILES_PER_BATCH
    ) {
      throw new InvalidAdminInputError(
        `Batch must include between 1 and ${INGESTION_MAX_FILES_PER_BATCH} PDF documents.`
      );
    }

    // Validate individual and aggregate byte sizes before hashing or uploading any storage object.
    let aggregatePdfBytes = 0;
    for (const rawDoc of input.documents) {
      const docByteLength = rawDoc.bytes.byteLength;
      if (docByteLength > INGESTION_MAX_PDF_BYTES) {
        throw new AdminPayloadTooLargeError(
          `PDF file "${rawDoc.originalFilename || 'document.pdf'}" (${docByteLength} bytes) exceeds the ${INGESTION_MAX_PDF_BYTES}-byte per-file limit.`
        );
      }
      aggregatePdfBytes += docByteLength;
      if (aggregatePdfBytes > INGESTION_MAX_BATCH_PDF_BYTES) {
        throw new AdminPayloadTooLargeError(
          `Aggregate batch upload size (${aggregatePdfBytes} bytes) exceeds the ${INGESTION_MAX_BATCH_PDF_BYTES}-byte limit.`
        );
      }
    }

    const role = pickPrimaryStaffRole(principal, 'manage_ingestion');
    const actorRole: 'admin' | 'content_manager' =
      role === 'admin' ? 'admin' : 'content_manager';
    const batchId = randomUUID();

    let latestBatch: IngestionBatchRecord | null = null;
    const savedDocs: SourceDocumentRecord[] = [];
    const savedJobs: IngestionJobRecord[] = [];

    for (const rawDoc of input.documents) {
      validatePdfBinaryHeader(rawDoc.bytes, rawDoc.originalFilename, rawDoc.mimeType);
      const sha256Checksum = createHash('sha256').update(rawDoc.bytes).digest('hex');

      const normalized = validateAndNormalizeIngestionUploadInput({
        examId: rawDoc.examId,
        targetClass: rawDoc.targetClass,
        year: rawDoc.year,
        languageCode: rawDoc.languageCode,
        historicalPaperId: rawDoc.historicalPaperId,
        originalFilename: rawDoc.originalFilename,
        mimeType: rawDoc.mimeType,
        fileSizeBytes: rawDoc.bytes.byteLength,
        sha256Checksum,
        pdfKind: rawDoc.pdfKind,
        officialSource: rawDoc.officialSource,
        officialSourceUrl: rawDoc.officialSourceUrl,
        copyrightVerified: rawDoc.copyrightVerified,
        rightsNotes: rawDoc.rightsNotes,
      });

      const exam = await this.repo.findExamById(normalized.examId);
      if (!exam) {
        throw new InvalidAdminInputError('Selected examination was not found.');
      }
      if (!exam.targetClasses.includes(normalized.targetClass)) {
        throw new InvalidAdminInputError(
          `Exam "${exam.name}" does not support Class ${normalized.targetClass}.`
        );
      }

      const existing = await this.repo.findSourceDocumentsByChecksum(normalized.sha256Checksum);
      const dup = classifySourceDocumentDuplicate({
        existingWithSameChecksum: existing,
        examId: normalized.examId,
        targetClass: normalized.targetClass,
        year: normalized.year,
      });

      let duplicateResolution: DuplicateResolutionMode = 'UNIQUE';
      if (dup.kind === 'EXACT_PAPER_DUPLICATE') {
        if (rawDoc.duplicateAction !== 'EXPLICIT_REPROCESS') {
          throw new AdminConflictError(
            `Byte-identical PDF (${normalized.sha256Checksum.slice(0, 12)}...) already exists for this exam/class/year. Choose explicit reprocess revision #${dup.nextReprocessRevision} or reuse existing document.`
          );
        }
        duplicateResolution = 'EXPLICIT_REPROCESS';
      } else if (dup.kind === 'METADATA_CONFLICT_DUPLICATE') {
        if (rawDoc.duplicateAction !== 'RESOLVE_METADATA_CONFLICT') {
          throw new AdminConflictError(
            `Byte-identical PDF (${normalized.sha256Checksum.slice(0, 12)}...) already exists under different exam/class/year metadata. Explicit conflict resolution is required.`
          );
        }
        duplicateResolution = 'METADATA_CONFLICT_RESOLVED';
      }

      const objectPath = `${exam.slug}/${normalized.targetClass}/${normalized.year}/rev-${dup.nextReprocessRevision}-${randomUUID()}.pdf`;
      await this.storage.uploadPrivatePdf({
        bucket: PRIVATE_SOURCE_PDF_BUCKET,
        objectPath,
        bytes: rawDoc.bytes,
      });

      const persisted = await this.repo.createBatchDocumentAndJob({
        actorUserId: principal.id,
        actorRole,
        batchId,
        batchName,
        totalDocuments: input.documents.length,
        examId: normalized.examId,
        targetClass: normalized.targetClass,
        year: normalized.year,
        languageCode: normalized.languageCode,
        historicalPaperId: normalized.historicalPaperId,
        originalFilename: normalized.originalFilename,
        storageBucket: PRIVATE_SOURCE_PDF_BUCKET,
        storageObjectPath: objectPath,
        fileSizeBytes: normalized.fileSizeBytes,
        sha256Checksum: normalized.sha256Checksum,
        reprocessRevision: dup.nextReprocessRevision,
        pdfKind: normalized.pdfKind,
        officialSource: normalized.officialSource,
        officialSourceUrl: normalized.officialSourceUrl,
        copyrightVerified: normalized.copyrightVerified,
        rightsNotes: normalized.rightsNotes,
        duplicateResolution,
        enqueueJob: true,
      });

      latestBatch = persisted.batch;
      savedDocs.push(persisted.sourceDocument);
      if (persisted.job) savedJobs.push(persisted.job);
    }

    return {
      batch: latestBatch!,
      documents: savedDocs,
      jobs: savedJobs,
    };
  }

  async controlJob(
    principal: AdminPrincipal,
    input: { readonly jobId: string; readonly action: 'retry' | 'cancel' }
  ) {
    assertStaffCapability(principal, 'manage_ingestion');
    const jobId = input.jobId?.trim() ?? '';
    if (!jobId) throw new InvalidAdminInputError('jobId is required.');
    const role = pickPrimaryStaffRole(principal, 'manage_ingestion');
    return this.repo.controlIngestionJob({
      actorUserId: principal.id,
      actorRole: role === 'admin' ? 'admin' : 'content_manager',
      jobId,
      action: input.action,
    });
  }

  async listDraftQueue(
    principal: AdminPrincipal,
    filter: {
      readonly sourceDocumentId?: string;
      readonly batchId?: string;
      readonly reviewStatus?: string;
    } = {}
  ): Promise<AdminExtractionDraftQueueDto> {
    assertStaffCapability(principal, 'view_admin_portal');
    const rawDrafts = await this.repo.listExtractedDrafts(filter);
    const drafts = rawDrafts.map((d) => recomputeExtractedDraftValidation(d));
    const sorted = [...drafts].sort((a, b) => {
      const aLow = isLowConfidenceDraft(a) ? 0 : 1;
      const bLow = isLowConfidenceDraft(b) ? 0 : 1;
      if (aLow !== bLow) return aLow - bLow;
      const aConf = a.confidenceScore ?? 0;
      const bConf = b.confidenceScore ?? 0;
      if (aConf !== bConf) return aConf - bConf;
      return a.questionNumber - b.questionNumber;
    });

    const items = await Promise.all(
      sorted.map(async (draft) => ({
        draft,
        lowConfidence: isLowConfidenceDraft(draft),
        signedPageImageUrl: draft.pageImagePath
          ? await this.storage.createSignedReadUrl(
              PRIVATE_INGESTION_ARTIFACTS_BUCKET,
              draft.pageImagePath,
              300
            )
          : null,
        signedDiagramUrl: draft.croppedDiagramPath
          ? await this.storage.createSignedReadUrl(
              PRIVATE_INGESTION_ARTIFACTS_BUCKET,
              draft.croppedDiagramPath,
              300
            )
          : null,
      }))
    );

    return {
      principal: toPrincipalDto(principal),
      qualitySummary: summarizeExtractionQuality(drafts),
      items,
    };
  }

  async reviewDraft(
    principal: AdminPrincipal,
    input: {
      readonly draftId: string;
      readonly action: DraftReviewAction;
      readonly reviewNotes?: string | null;
      readonly edits?: Record<string, unknown> | null;
    }
  ): Promise<ExtractedQuestionDraftRecord> {
    const draftId = input.draftId?.trim() ?? '';
    if (!draftId) throw new InvalidAdminInputError('draftId is required.');
    const existing = await this.repo.findExtractedDraftById(draftId);
    if (!existing) {
      throw new AdminNotFoundError(`Extracted draft "${draftId}" was not found.`);
    }

    const sanitizedEdits = sanitizeClientDraftEdits(input.edits);

    const candidateDraft: ExtractedQuestionDraftRecord =
      input.action === 'edit' && sanitizedEdits
        ? {
            ...existing,
            questionText:
              typeof sanitizedEdits.questionText === 'string' && sanitizedEdits.questionText.trim()
                ? sanitizedEdits.questionText.trim()
                : existing.questionText,
            options:
              sanitizedEdits.options &&
              typeof sanitizedEdits.options === 'object' &&
              !Array.isArray(sanitizedEdits.options)
                ? (sanitizedEdits.options as Record<string, string>)
                : existing.options,
            suggestedCorrectOption:
              typeof sanitizedEdits.suggestedCorrectOption === 'string'
                ? sanitizedEdits.suggestedCorrectOption.trim().toUpperCase() || null
                : sanitizedEdits.suggestedCorrectOption === null
                  ? null
                  : existing.suggestedCorrectOption,
            suggestedExplanation:
              typeof sanitizedEdits.suggestedExplanation === 'string'
                ? sanitizedEdits.suggestedExplanation.trim() || null
                : sanitizedEdits.suggestedExplanation === null
                  ? null
                  : existing.suggestedExplanation,
            suggestedTopicLabel:
              typeof sanitizedEdits.suggestedTopicLabel === 'string'
                ? sanitizedEdits.suggestedTopicLabel.trim() || null
                : sanitizedEdits.suggestedTopicLabel === null
                  ? null
                  : existing.suggestedTopicLabel,
          }
        : existing;

    const reconciledCandidate = recomputeExtractedDraftValidation(candidateDraft);

    const transition = validateExtractedDraftReviewTransition({
      draft: reconciledCandidate,
      action: input.action,
      actor: principal,
      reviewNotes: input.reviewNotes,
    });

    const updated = await this.repo.reviewExtractedDraft({
      draftId: transition.draftId,
      actorUserId: principal.id,
      actorRole: transition.actorRole as 'admin' | 'content_manager' | 'reviewer',
      action: transition.action,
      nextStatus: transition.nextStatus,
      preparedBy: transition.preparedBy,
      reviewedBy: transition.reviewedBy,
      approvedBy: transition.approvedBy,
      approvedAt: transition.approvedAt,
      reviewNotes: transition.reviewNotes,
      edits: sanitizedEdits,
      extractionFlags: reconciledCandidate.extractionFlags,
      validationErrors: reconciledCandidate.validationErrors,
    });

    return recomputeExtractedDraftValidation(updated);
  }

  async promoteApprovedDraft(
    principal: AdminPrincipal,
    input: {
      readonly draftId: string;
      readonly subjectId: string;
      readonly sectionId: string;
      readonly topicLabel?: string | null;
      readonly difficulty?: QuestionDifficulty | null;
    }
  ): Promise<QuestionVersionRecord> {
    assertStaffCapability(principal, 'review_extracted_questions');
    const draftId = input.draftId?.trim() ?? '';
    if (!draftId) throw new InvalidAdminInputError('draftId is required.');
    const subjectId = input.subjectId?.trim() ?? '';
    const sectionId = input.sectionId?.trim() ?? '';
    if (!subjectId || !sectionId) {
      throw new InvalidAdminInputError('subjectId and sectionId are required for promotion.');
    }

    const draft = await this.repo.findExtractedDraftById(draftId);
    if (!draft) {
      throw new AdminNotFoundError(`Extracted draft "${draftId}" was not found.`);
    }
    assertNoBlockingExtractionErrors(draft);
    const sourceDoc = await this.repo.findSourceDocumentById(draft.sourceDocumentId);
    if (!sourceDoc) {
      throw new AdminNotFoundError('Source document for draft was not found.');
    }
    if (!sourceDoc.copyrightVerified) {
      throw new InvalidAdminInputError(
        'Source document copyright/rights verification must be completed before promotion.'
      );
    }

    const role = pickPrimaryStaffRole(principal, 'review_extracted_questions');
    return this.repo.promoteApprovedDraftToBank({
      actorUserId: principal.id,
      actorRole: role === 'admin' ? 'admin' : 'reviewer',
      draftId,
      subjectId,
      sectionId,
      topicLabel: input.topicLabel?.trim() || null,
      difficulty: input.difficulty ?? null,
    });
  }
}

const FORBIDDEN_CLIENT_EDIT_KEYS = new Set(['validationerrors', 'extractionflags']);

function sanitizeClientDraftEdits(
  edits: Record<string, unknown> | null | undefined
): Record<string, unknown> | null | undefined {
  if (!edits || typeof edits !== 'object' || Array.isArray(edits)) {
    return edits;
  }
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(edits)) {
    const normalizedKey = key.replace(/[^a-z0-9]/gi, '').toLowerCase();
    if (FORBIDDEN_CLIENT_EDIT_KEYS.has(normalizedKey)) {
      continue;
    }
    sanitized[key] = value;
  }
  return sanitized;
}
