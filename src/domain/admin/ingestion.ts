import {
  AdminPayloadTooLargeError,
  assertStaffCapability,
  FourEyesViolationError,
  InvalidAdminInputError,
  InvalidLifecycleTransitionError,
  pickPrimaryStaffRole,
  type AdminPrincipal,
  type PaperLanguageCode,
  type QuestionDifficulty,
  type StaffRole,
} from '@/src/domain/admin';

export const INGESTION_MAX_PDF_BYTES = 50 * 1024 * 1024;
export const INGESTION_MAX_BATCH_PDF_BYTES = 100 * 1024 * 1024;
export const INGESTION_MAX_FILES_PER_BATCH = 50;
export const INGESTION_MAX_MULTIPART_REQUEST_BYTES =
  INGESTION_MAX_BATCH_PDF_BYTES + 2 * 1024 * 1024;
export const INGESTION_MAX_JSON_REQUEST_BYTES =
  Math.ceil((INGESTION_MAX_BATCH_PDF_BYTES * 4) / 3) + 2 * 1024 * 1024;
export const ADVISORY_LOW_CONFIDENCE_THRESHOLD = 0.85;
export const PRIVATE_SOURCE_PDF_BUCKET = 'exam-source-pdfs';
export const PRIVATE_INGESTION_ARTIFACTS_BUCKET = 'exam-ingestion-artifacts';

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;
const VALID_LANGUAGE_CODES: readonly PaperLanguageCode[] = ['en', 'hi', 'bilingual_en_hi'];
const VALID_PDF_KINDS = ['DIGITAL', 'SCANNED', 'MIXED', 'UNKNOWN'] as const;

export type PdfKind = (typeof VALID_PDF_KINDS)[number];
export type DuplicateResolutionMode =
  | 'UNIQUE'
  | 'LINKED_REUSE'
  | 'EXPLICIT_REPROCESS'
  | 'METADATA_CONFLICT_RESOLVED';

export type IngestionBatchStatus =
  | 'QUEUED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'COMPLETED_WITH_FAILURES'
  | 'CANCELLED'
  | 'FAILED';

export type IngestionJobStatus =
  | 'QUEUED'
  | 'PROCESSING'
  | 'EXTRACTED'
  | 'FAILED'
  | 'CANCELLED'
  | 'DEAD_LETTER';

export type ExtractionOrigin = 'AUTO_EXTRACTED' | 'MANUAL_FALLBACK';
export type DraftReviewStatus =
  | 'PENDING'
  | 'EDITED'
  | 'IN_REVIEW'
  | 'APPROVED'
  | 'REJECTED'
  | 'PROMOTED';
export type DraftReviewAction = 'edit' | 'submit_for_review' | 'approve' | 'reject';

export interface IngestionBatchRecord {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly totalDocuments: number;
  readonly status: IngestionBatchStatus;
  readonly createdBy: string;
  readonly cancelledBy: string | null;
  readonly cancelledAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
}

export interface SourceDocumentRecord {
  readonly id: string;
  readonly batchId: string;
  readonly examId: string;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly targetClass: 6 | 9;
  readonly year: number;
  readonly languageCode: PaperLanguageCode;
  readonly historicalPaperId: string | null;
  readonly originalFilename: string;
  readonly storageBucket: string;
  readonly storageObjectPath: string;
  readonly mimeType: 'application/pdf';
  readonly fileSizeBytes: number;
  readonly sha256Checksum: string;
  readonly reprocessRevision: number;
  readonly pageCount: number | null;
  readonly pdfKind: PdfKind;
  readonly officialSource: string;
  readonly officialSourceUrl: string | null;
  readonly copyrightVerified: boolean;
  readonly rightsNotes: string | null;
  readonly duplicateResolution: DuplicateResolutionMode;
  readonly uploadedBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface IngestionJobRecord {
  readonly id: string;
  readonly batchId: string;
  readonly sourceDocumentId: string;
  readonly status: IngestionJobStatus;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly nextRetryAt: string;
  readonly workerId: string | null;
  readonly leaseExpiresAt: string | null;
  readonly lastHeartbeatAt: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly extractionSummary: Readonly<Record<string, unknown>>;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DiagramBoundingBox {
  readonly ymin: number;
  readonly xmin: number;
  readonly ymax: number;
  readonly xmax: number;
}

export interface ExtractedQuestionDraftRecord {
  readonly id: string;
  readonly batchId: string;
  readonly sourceDocumentId: string;
  readonly ingestionJobId: string | null;
  readonly extractionOrigin: ExtractionOrigin;
  readonly sourcePage: number;
  readonly questionNumber: number;
  readonly pageImagePath: string | null;
  readonly bbox: DiagramBoundingBox | null;
  readonly croppedDiagramPath: string | null;
  readonly rawExtractionJson: Readonly<Record<string, unknown>> | null;
  readonly questionText: string;
  readonly options: Readonly<Record<string, string>>;
  readonly suggestedCorrectOption: string | null;
  readonly suggestedMarks: number;
  readonly suggestedNegativeMarks: number;
  readonly suggestedExplanation: string | null;
  readonly passageText: string | null;
  readonly languageCode: PaperLanguageCode;
  readonly suggestedSubjectId: string | null;
  readonly suggestedSectionId: string | null;
  readonly suggestedTopicLabel: string | null;
  readonly suggestedDifficulty: QuestionDifficulty | null;
  readonly confidenceScore: number | null;
  readonly textFingerprint: string | null;
  readonly nearDuplicateCandidateIds: readonly string[];
  readonly extractionFlags: readonly string[];
  readonly validationErrors: readonly unknown[];
  readonly reviewStatus: DraftReviewStatus;
  readonly preparedBy: string;
  readonly submittedBy?: string | null;
  readonly submittedAt?: string | null;
  readonly reviewedBy: string | null;
  readonly approvedBy: string | null;
  readonly answerKeyVerifiedBy?: string | null;
  readonly answerKeyVerifiedAt?: string | null;
  readonly validationReconciledAt?: string | null;
  readonly reviewNotes: string | null;
  readonly reviewedAt: string | null;
  readonly approvedAt: string | null;
  readonly promotedQuestionId: string | null;
  readonly promotedQuestionVersionId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface IngestionUploadInput {
  readonly examId: string;
  readonly targetClass: number;
  readonly year: number;
  readonly languageCode: string;
  readonly historicalPaperId?: string | null;
  readonly originalFilename: string;
  readonly mimeType: string;
  readonly fileSizeBytes: number;
  readonly sha256Checksum: string;
  readonly pdfKind?: string;
  readonly officialSource: string;
  readonly officialSourceUrl?: string | null;
  readonly copyrightVerified: boolean;
  readonly rightsNotes?: string | null;
}

export interface NormalizedIngestionUploadInput {
  readonly examId: string;
  readonly targetClass: 6 | 9;
  readonly year: number;
  readonly languageCode: PaperLanguageCode;
  readonly historicalPaperId: string | null;
  readonly originalFilename: string;
  readonly mimeType: 'application/pdf';
  readonly fileSizeBytes: number;
  readonly sha256Checksum: string;
  readonly pdfKind: PdfKind;
  readonly officialSource: string;
  readonly officialSourceUrl: string | null;
  readonly copyrightVerified: boolean;
  readonly rightsNotes: string | null;
}

export function validatePdfBinaryHeader(
  bytes: Uint8Array,
  filename: string,
  mimeType: string
): void {
  const cleanName = filename?.trim() ?? '';
  if (!cleanName.toLowerCase().endsWith('.pdf')) {
    throw new InvalidAdminInputError('Uploaded document must have a .pdf extension.');
  }
  if ((mimeType?.trim() ?? '').toLowerCase() !== 'application/pdf') {
    throw new InvalidAdminInputError('Uploaded document MIME type must be application/pdf.');
  }
  if (bytes.byteLength === 0) {
    throw new InvalidAdminInputError(
      `PDF file size must be between 1 byte and ${INGESTION_MAX_PDF_BYTES} bytes.`
    );
  }
  if (bytes.byteLength > INGESTION_MAX_PDF_BYTES) {
    throw new AdminPayloadTooLargeError(
      `PDF file "${cleanName || 'document.pdf'}" (${bytes.byteLength} bytes) exceeds the ${INGESTION_MAX_PDF_BYTES}-byte per-file limit.`
    );
  }
  // Check %PDF- magic header (25 50 44 46 2D)
  if (
    bytes.byteLength < 5 ||
    bytes[0] !== 0x25 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x44 ||
    bytes[3] !== 0x46 ||
    bytes[4] !== 0x2d
  ) {
    throw new InvalidAdminInputError('Uploaded file does not have a valid %PDF- magic header.');
  }
}

export function normalizeSha256Checksum(raw: string): string {
  const normalized = raw?.trim().toLowerCase() ?? '';
  if (!SHA256_HEX_REGEX.test(normalized)) {
    throw new InvalidAdminInputError('sha256Checksum must be a valid 64-character hex digest.');
  }
  return normalized;
}

function validateSafeUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return null;
  if (trimmed.length > 500 || /\s/.test(trimmed)) {
    throw new InvalidAdminInputError('officialSourceUrl must be a compact URL without whitespace.');
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('https://') || lower.startsWith('http://')) {
    return trimmed;
  }
  throw new InvalidAdminInputError('officialSourceUrl must start with https:// or http://.');
}

export function validateAndNormalizeIngestionUploadInput(
  input: IngestionUploadInput
): NormalizedIngestionUploadInput {
  const examId = input.examId?.trim() ?? '';
  if (!examId) throw new InvalidAdminInputError('examId is required.');
  if (input.targetClass !== 6 && input.targetClass !== 9) {
    throw new InvalidAdminInputError('targetClass must be 6 or 9.');
  }
  if (!Number.isInteger(input.year) || input.year < 1990 || input.year > 2100) {
    throw new InvalidAdminInputError('year must be an integer between 1990 and 2100.');
  }
  const languageCode = input.languageCode?.trim() as PaperLanguageCode;
  if (!VALID_LANGUAGE_CODES.includes(languageCode)) {
    throw new InvalidAdminInputError(
      `languageCode must be one of: ${VALID_LANGUAGE_CODES.join(', ')}.`
    );
  }
  const originalFilename = input.originalFilename?.trim() ?? '';
  if (!originalFilename || !originalFilename.toLowerCase().endsWith('.pdf') || originalFilename.length > 255) {
    throw new InvalidAdminInputError('originalFilename must be a valid .pdf filename.');
  }
  if ((input.mimeType?.trim() ?? '').toLowerCase() !== 'application/pdf') {
    throw new InvalidAdminInputError('mimeType must be application/pdf.');
  }
  if (
    !Number.isInteger(input.fileSizeBytes) ||
    input.fileSizeBytes <= 0 ||
    input.fileSizeBytes > INGESTION_MAX_PDF_BYTES
  ) {
    throw new InvalidAdminInputError(
      `fileSizeBytes must be between 1 and ${INGESTION_MAX_PDF_BYTES}.`
    );
  }
  const sha256Checksum = normalizeSha256Checksum(input.sha256Checksum);
  const officialSource = input.officialSource?.trim() ?? '';
  if (officialSource.length < 2 || officialSource.length > 180) {
    throw new InvalidAdminInputError('officialSource must be between 2 and 180 characters.');
  }
  const rawPdfKind = (input.pdfKind?.trim() || 'UNKNOWN') as PdfKind;
  if (!VALID_PDF_KINDS.includes(rawPdfKind)) {
    throw new InvalidAdminInputError(`pdfKind must be one of: ${VALID_PDF_KINDS.join(', ')}.`);
  }

  return {
    examId,
    targetClass: input.targetClass,
    year: input.year,
    languageCode,
    historicalPaperId: input.historicalPaperId?.trim() || null,
    originalFilename,
    mimeType: 'application/pdf',
    fileSizeBytes: input.fileSizeBytes,
    sha256Checksum,
    pdfKind: rawPdfKind,
    officialSource,
    officialSourceUrl: validateSafeUrl(input.officialSourceUrl),
    copyrightVerified: Boolean(input.copyrightVerified),
    rightsNotes: input.rightsNotes?.trim() || null,
  };
}

export type DuplicateClassificationKind =
  | 'UNIQUE'
  | 'EXACT_PAPER_DUPLICATE'
  | 'METADATA_CONFLICT_DUPLICATE';

export function classifySourceDocumentDuplicate(params: {
  readonly existingWithSameChecksum: readonly SourceDocumentRecord[];
  readonly examId: string;
  readonly targetClass: 6 | 9;
  readonly year: number;
}): {
  readonly kind: DuplicateClassificationKind;
  readonly nextReprocessRevision: number;
  readonly matchingDocumentIds: readonly string[];
} {
  const existing = params.existingWithSameChecksum;
  if (existing.length === 0) {
    return {
      kind: 'UNIQUE',
      nextReprocessRevision: 1,
      matchingDocumentIds: [],
    };
  }

  const exactMatches = existing.filter(
    (doc) =>
      doc.examId === params.examId &&
      doc.targetClass === params.targetClass &&
      doc.year === params.year
  );

  if (exactMatches.length > 0) {
    const maxRev = exactMatches.reduce(
      (max, doc) => Math.max(max, doc.reprocessRevision),
      0
    );
    return {
      kind: 'EXACT_PAPER_DUPLICATE',
      nextReprocessRevision: maxRev + 1,
      matchingDocumentIds: exactMatches.map((d) => d.id),
    };
  }

  return {
    kind: 'METADATA_CONFLICT_DUPLICATE',
    nextReprocessRevision: 1,
    matchingDocumentIds: existing.map((d) => d.id),
  };
}

/**
 * Shared KaTeX / mathematical expression validation contract (kept aligned with
 * ingestion/worker/validators.py):
 * - Validates balanced $ and $$ delimiters (rejecting $...$$ mismatches)
 * - Escaped delimiters (\$ or \\) are respected cleanly
 * - Rejects empty math spans, dangling trailing backslashes, unbalanced {} braces,
 *   mismatched \begin/\end environments, unbalanced \left/\right pairs, and
 *   explicitly disallowed unsafe LaTeX/HTML commands without restricting valid math.
 */
const UNSAFE_LATEX_COMMANDS = new Set([
  'href',
  'url',
  'htmlid',
  'htmlclass',
  'htmlstyle',
  'htmldata',
  'includegraphics',
  'write',
  'write18',
  'input',
  'include',
  'catcode',
  'def',
  'gdef',
  'edef',
  'xdef',
  'newcommand',
  'renewcommand',
  'openin',
  'openout',
]);

export interface LatexValidationIssue {
  readonly code:
    | 'UNBALANCED_MATH_DELIMITERS'
    | 'UNBALANCED_LATEX_BRACES'
    | 'EMPTY_MATH_EXPRESSION'
    | 'MALFORMED_LATEX_COMMAND'
    | 'MISMATCHED_LATEX_ENVIRONMENT'
    | 'UNBALANCED_LEFT_RIGHT'
    | 'UNSAFE_LATEX_CONSTRUCT';
  readonly severity: 'error';
  readonly message: string;
}

function validateMathSegment(segment: string): LatexValidationIssue[] {
  const issues: LatexValidationIssue[] = [];
  if (!segment.trim()) {
    issues.push({
      code: 'EMPTY_MATH_EXPRESSION',
      severity: 'error',
      message: 'Empty KaTeX math expression between delimiters.',
    });
    return issues;
  }

  const trimmedEnd = segment.replace(/\s+$/u, '');
  let trailingSlashes = 0;
  for (let idx = trimmedEnd.length - 1; idx >= 0; idx -= 1) {
    if (trimmedEnd[idx] === '\\') trailingSlashes += 1;
    else break;
  }
  if (trailingSlashes % 2 === 1) {
    issues.push({
      code: 'MALFORMED_LATEX_COMMAND',
      severity: 'error',
      message: 'Dangling backslash command at end of math expression.',
    });
  }

  const envStack: string[] = [];
  let leftRightDepth = 0;
  let i = 0;
  const n = segment.length;

  while (i < n) {
    if (segment[i] !== '\\') {
      i += 1;
      continue;
    }
    i += 1;
    if (i >= n) break;
    if (/[a-zA-Z]/u.test(segment[i] ?? '')) {
      const start = i;
      while (i < n && /[a-zA-Z0-9]/u.test(segment[i] ?? '')) {
        i += 1;
      }
      const cmd = segment.slice(start, i);
      const cmdLower = cmd.toLowerCase();
      if (UNSAFE_LATEX_COMMANDS.has(cmdLower)) {
        issues.push({
          code: 'UNSAFE_LATEX_CONSTRUCT',
          severity: 'error',
          message: `Unsupported or unsafe LaTeX command '\\${cmd}'.`,
        });
      } else if (cmd === 'left') {
        leftRightDepth += 1;
      } else if (cmd === 'right') {
        leftRightDepth -= 1;
        if (leftRightDepth < 0) {
          issues.push({
            code: 'UNBALANCED_LEFT_RIGHT',
            severity: 'error',
            message: "Unmatched '\\right' without preceding '\\left'.",
          });
          leftRightDepth = 0;
        }
      } else if (cmd === 'begin' || cmd === 'end') {
        let j = i;
        while (j < n && /\s/u.test(segment[j] ?? '')) j += 1;
        if (j < n && segment[j] === '{') {
          const endBrace = segment.indexOf('}', j + 1);
          if (endBrace !== -1) {
            const envName = segment.slice(j + 1, endBrace).trim();
            i = endBrace + 1;
            if (cmd === 'begin') {
              envStack.push(envName);
            } else if (envStack.length === 0 || envStack[envStack.length - 1] !== envName) {
              issues.push({
                code: 'MISMATCHED_LATEX_ENVIRONMENT',
                severity: 'error',
                message: `Mismatched '\\end{${envName}}' environment.`,
              });
            } else {
              envStack.pop();
            }
          }
        }
      }
    } else {
      i += 1;
    }
  }

  if (envStack.length > 0) {
    issues.push({
      code: 'MISMATCHED_LATEX_ENVIRONMENT',
      severity: 'error',
      message: `Unclosed '\\begin{${envStack[envStack.length - 1]}}' environment.`,
    });
  }
  if (leftRightDepth > 0) {
    issues.push({
      code: 'UNBALANCED_LEFT_RIGHT',
      severity: 'error',
      message: "Unclosed '\\left' delimiter without matching '\\right'.",
    });
  }

  return issues;
}

export function validateLatexExpressions(text: string): LatexValidationIssue[] {
  if (!text) return [];
  const issues: LatexValidationIssue[] = [];
  let inMath = false;
  let mathDelim: '$' | '$$' = '$';
  let mathStartIdx = 0;
  let braceDepth = 0;

  for (let i = 0; i < text.length; ) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '$') {
      const delim: '$' | '$$' = text[i + 1] === '$' ? '$$' : '$';
      if (!inMath) {
        inMath = true;
        mathDelim = delim;
        mathStartIdx = i + delim.length;
      } else {
        if (delim !== mathDelim) {
          issues.push({
            code: 'UNBALANCED_MATH_DELIMITERS',
            severity: 'error',
            message: `Mismatched math delimiter: opened with ${mathDelim}, closed with ${delim}.`,
          });
        }
        issues.push(...validateMathSegment(text.slice(mathStartIdx, i)));
        inMath = false;
      }
      i += delim.length;
      continue;
    }
    if (inMath) {
      if (ch === '{') braceDepth += 1;
      else if (ch === '}') {
        braceDepth -= 1;
        if (braceDepth < 0) {
          issues.push({
            code: 'UNBALANCED_LATEX_BRACES',
            severity: 'error',
            message: "Closing '}' brace without matching '{' inside math mode.",
          });
          braceDepth = 0;
        }
      }
    }
    i += 1;
  }

  if (inMath) {
    issues.push({
      code: 'UNBALANCED_MATH_DELIMITERS',
      severity: 'error',
      message: `Unclosed math delimiter '${mathDelim}'.`,
    });
  }
  if (braceDepth > 0) {
    issues.push({
      code: 'UNBALANCED_LATEX_BRACES',
      severity: 'error',
      message: "Unclosed '{' brace inside math mode.",
    });
  }

  const seen = new Set<string>();
  return issues.filter((item) => {
    if (seen.has(item.code)) return false;
    seen.add(item.code);
    return true;
  });
}

export function validateLatexDelimiters(text: string): readonly string[] {
  return validateLatexExpressions(text).map((issue) => issue.code);
}

const REVALIDATABLE_CONTENT_ERROR_CODES = new Set([
  'INCOMPLETE_STEM',
  'MISSING_OPTIONS',
  'INVALID_LATEX',
  'UNBALANCED_MATH_DELIMITERS',
  'UNBALANCED_LATEX_BRACES',
  'EMPTY_MATH_EXPRESSION',
  'MALFORMED_LATEX_COMMAND',
  'MISMATCHED_LATEX_ENVIRONMENT',
  'UNBALANCED_LEFT_RIGHT',
  'UNSAFE_LATEX_CONSTRUCT',
]);

const REVALIDATABLE_CONTENT_FLAGS = new Set([
  'INCOMPLETE_STEM',
  'MISSING_OPTIONS',
  'INVALID_LATEX',
  'UNSAFE_LATEX_CONSTRUCT',
]);

/**
 * Re-validates stem, options, and explanation content deterministically while
 * retaining every unresolved persisted error (e.g., duplicate question numbers,
 * bad page references, blank/missing diagrams) so edits cannot silently bypass them.
 */
export function recomputeExtractedDraftValidation(
  draft: ExtractedQuestionDraftRecord
): ExtractedQuestionDraftRecord {
  const retainedErrors: unknown[] = [];
  for (const rawErr of draft.validationErrors) {
    if (rawErr && typeof rawErr === 'object' && 'code' in rawErr) {
      const code = String((rawErr as { code?: unknown }).code ?? '');
      if (REVALIDATABLE_CONTENT_ERROR_CODES.has(code)) {
        continue;
      }
    }
    retainedErrors.push(rawErr);
  }

  const nextFlags = new Set(
    draft.extractionFlags.filter((flag) => !REVALIDATABLE_CONTENT_FLAGS.has(flag))
  );

  if (draft.questionText.trim().length < 5) {
    nextFlags.add('INCOMPLETE_STEM');
    retainedErrors.push({
      code: 'INCOMPLETE_STEM',
      severity: 'error',
      field: 'question_text',
      message: 'Question stem is suspiciously short.',
    });
  }

  const missingOpts = (['A', 'B', 'C', 'D'] as const).filter(
    (key) => !(draft.options[key]?.trim() ?? '')
  );
  if (missingOpts.length > 0) {
    nextFlags.add('MISSING_OPTIONS');
    retainedErrors.push({
      code: 'MISSING_OPTIONS',
      severity: 'error',
      field: 'options',
      message: `Missing or empty options: ${missingOpts.join(', ')}`,
    });
  }

  const mathSources: Array<{ field: string; value: string }> = [
    { field: 'question_text', value: draft.questionText },
    ...Object.entries(draft.options).map(([k, v]) => ({
      field: `options.${k}`,
      value: v ?? '',
    })),
  ];
  if (draft.suggestedExplanation) {
    mathSources.push({
      field: 'suggested_explanation',
      value: draft.suggestedExplanation,
    });
  }

  for (const src of mathSources) {
    for (const issue of validateLatexExpressions(src.value)) {
      nextFlags.add('INVALID_LATEX');
      if (issue.code === 'UNSAFE_LATEX_CONSTRUCT') {
        nextFlags.add('UNSAFE_LATEX_CONSTRUCT');
      }
      retainedErrors.push({
        code: issue.code,
        severity: issue.severity,
        field: src.field,
        message: issue.message,
      });
    }
  }

  return {
    ...draft,
    extractionFlags: Array.from(nextFlags).sort(),
    validationErrors: retainedErrors,
  };
}

export function collectBlockingExtractionErrorMessages(
  draft: ExtractedQuestionDraftRecord
): string[] {
  const reconciled = recomputeExtractedDraftValidation(draft);
  const issues: string[] = [];

  for (const rawErr of reconciled.validationErrors) {
    if (rawErr && typeof rawErr === 'object' && 'severity' in rawErr) {
      const errObj = rawErr as { severity?: unknown; code?: unknown; message?: unknown };
      if (errObj.severity === 'error') {
        const code = typeof errObj.code === 'string' ? errObj.code : 'BLOCKING_ERROR';
        const msg =
          typeof errObj.message === 'string' && errObj.message.trim()
            ? errObj.message.trim()
            : 'Unresolved extraction validation error.';
        issues.push(`${code}: ${msg}`);
      }
    }
  }

  return Array.from(new Set(issues));
}

export function assertNoBlockingExtractionErrors(
  draft: ExtractedQuestionDraftRecord
): void {
  const blocking = collectBlockingExtractionErrorMessages(draft);
  if (blocking.length > 0) {
    throw new InvalidAdminInputError(
      `Draft has blocking validation errors and cannot be approved or promoted until resolved: ${blocking[0]}`
    );
  }
}

export function isLowConfidenceDraft(
  draft: Pick<ExtractedQuestionDraftRecord, 'confidenceScore' | 'extractionFlags'>
): boolean {
  if (draft.extractionFlags.length > 0) return true;
  if (draft.confidenceScore !== null && draft.confidenceScore < ADVISORY_LOW_CONFIDENCE_THRESHOLD) {
    return true;
  }
  return false;
}

export interface ExtractionQualitySummary {
  readonly totalDrafts: number;
  readonly pendingCount: number;
  readonly approvedCount: number;
  readonly promotedCount: number;
  readonly lowConfidenceCount: number;
  readonly flagCounts: Readonly<Record<string, number>>;
}

export function summarizeExtractionQuality(
  drafts: readonly ExtractedQuestionDraftRecord[]
): ExtractionQualitySummary {
  const flagCounts: Record<string, number> = {};
  let pendingCount = 0;
  let approvedCount = 0;
  let promotedCount = 0;
  let lowConfidenceCount = 0;

  for (const draft of drafts) {
    if (draft.reviewStatus === 'PENDING' || draft.reviewStatus === 'EDITED' || draft.reviewStatus === 'IN_REVIEW') {
      pendingCount += 1;
    } else if (draft.reviewStatus === 'APPROVED') {
      approvedCount += 1;
    } else if (draft.reviewStatus === 'PROMOTED') {
      promotedCount += 1;
    }
    if (isLowConfidenceDraft(draft)) {
      lowConfidenceCount += 1;
    }
    for (const flag of draft.extractionFlags) {
      flagCounts[flag] = (flagCounts[flag] ?? 0) + 1;
    }
  }

  return {
    totalDrafts: drafts.length,
    pendingCount,
    approvedCount,
    promotedCount,
    lowConfidenceCount,
    flagCounts,
  };
}

export function validateExtractedDraftReviewTransition(params: {
  readonly draft: ExtractedQuestionDraftRecord;
  readonly action: DraftReviewAction;
  readonly actor: AdminPrincipal;
  readonly reviewNotes?: string | null;
  readonly nowIso?: string;
}): {
  readonly draftId: string;
  readonly action: DraftReviewAction;
  readonly nextStatus: DraftReviewStatus;
  readonly actorRole: StaffRole;
  readonly preparedBy: string;
  readonly submittedBy: string | null;
  readonly submittedAt: string | null;
  readonly reviewedBy: string | null;
  readonly approvedBy: string | null;
  readonly approvedAt: string | null;
  readonly answerKeyVerifiedBy: string | null;
  readonly answerKeyVerifiedAt: string | null;
  readonly reviewNotes: string | null;
} {
  const { draft, action, actor } = params;
  const nowIso = params.nowIso ?? new Date().toISOString();
  const trimmedNotes = params.reviewNotes?.trim() ? params.reviewNotes.trim() : null;

  if (draft.reviewStatus === 'PROMOTED') {
    throw new InvalidLifecycleTransitionError(
      'Promoted extraction drafts are terminal and cannot transition.'
    );
  }

  if (action === 'edit') {
    assertStaffCapability(actor, 'manage_ingestion');
    const actorRole = pickPrimaryStaffRole(actor, 'manage_ingestion');
    return {
      draftId: draft.id,
      action,
      nextStatus: 'EDITED',
      actorRole,
      preparedBy: actor.id,
      submittedBy: draft.submittedBy ?? null,
      submittedAt: draft.submittedAt ?? null,
      reviewedBy: draft.reviewedBy,
      approvedBy: null,
      approvedAt: null,
      answerKeyVerifiedBy: null,
      answerKeyVerifiedAt: null,
      reviewNotes: trimmedNotes ?? draft.reviewNotes,
    };
  }

  if (action === 'submit_for_review') {
    assertStaffCapability(actor, 'manage_ingestion');
    const actorRole = pickPrimaryStaffRole(actor, 'manage_ingestion');
    if (
      draft.reviewStatus !== 'PENDING' &&
      draft.reviewStatus !== 'EDITED' &&
      draft.reviewStatus !== 'REJECTED'
    ) {
      throw new InvalidLifecycleTransitionError(
        `Draft in "${draft.reviewStatus}" state cannot be submitted for review.`
      );
    }
    // Safeguard #1: Preserve original content preparer (preparedBy) while tracking submitter separately
    return {
      draftId: draft.id,
      action,
      nextStatus: 'IN_REVIEW',
      actorRole,
      preparedBy: draft.preparedBy,
      submittedBy: actor.id,
      submittedAt: nowIso,
      reviewedBy: draft.reviewedBy,
      approvedBy: null,
      approvedAt: null,
      answerKeyVerifiedBy: null,
      answerKeyVerifiedAt: null,
      reviewNotes: trimmedNotes ?? draft.reviewNotes,
    };
  }

  assertStaffCapability(actor, 'review_extracted_questions');
  const actorRole = pickPrimaryStaffRole(actor, 'review_extracted_questions');

  if (action === 'reject') {
    if (!trimmedNotes) {
      throw new InvalidAdminInputError('Review notes are required when rejecting an extracted draft.');
    }
    return {
      draftId: draft.id,
      action,
      nextStatus: 'REJECTED',
      actorRole,
      preparedBy: draft.preparedBy,
      submittedBy: draft.submittedBy ?? null,
      submittedAt: draft.submittedAt ?? null,
      reviewedBy: actor.id,
      approvedBy: null,
      approvedAt: null,
      answerKeyVerifiedBy: null,
      answerKeyVerifiedAt: null,
      reviewNotes: trimmedNotes,
    };
  }

  if (
    draft.reviewStatus !== 'PENDING' &&
    draft.reviewStatus !== 'EDITED' &&
    draft.reviewStatus !== 'IN_REVIEW'
  ) {
    throw new InvalidLifecycleTransitionError(
      `Draft in "${draft.reviewStatus}" state cannot be approved.`
    );
  }
  if (draft.preparedBy === actor.id) {
    throw new FourEyesViolationError(
      'Four-eyes verification forbids the uploader/editor from self-approving an extracted draft.'
    );
  }
  const ans = draft.suggestedCorrectOption?.trim().toUpperCase() ?? '';
  if (!['A', 'B', 'C', 'D'].includes(ans)) {
    throw new InvalidAdminInputError(
      'A verified answer option (A, B, C, or D) is required before approving an extracted draft.'
    );
  }
  if (!(draft.options[ans]?.trim() ?? '')) {
    throw new InvalidAdminInputError(
      `Option "${ans}" text must be non-empty before approving this draft.`
    );
  }
  assertNoBlockingExtractionErrors(draft);

  // Safeguard #5: Answer-key verification is recorded solely upon independent four-eyes approval
  return {
    draftId: draft.id,
    action,
    nextStatus: 'APPROVED',
    actorRole,
    preparedBy: draft.preparedBy,
    submittedBy: draft.submittedBy ?? null,
    submittedAt: draft.submittedAt ?? null,
    reviewedBy: actor.id,
    approvedBy: actor.id,
    approvedAt: nowIso,
    answerKeyVerifiedBy: actor.id,
    answerKeyVerifiedAt: nowIso,
    reviewNotes: trimmedNotes ?? draft.reviewNotes,
  };
}

export type IngestionQualityReportScope = 'batch' | 'document' | 'exam';

export interface DetailedIngestionQualitySummary {
  readonly lineageStrategy: 'CHECKSUM_EXAM_CLASS_YEAR';
  readonly lineageLimitationNote: string;
  readonly totalSourceDocuments: number;
  readonly deduplicatedDocumentCount: number;
  readonly supersededReprocessCount: number;
  readonly totalPagesProcessed: number;
  readonly totalExtractedQuestions: number;
  readonly questionsPerPage: number | null;
  readonly pagesWithZeroQuestionsCount: number;
  readonly blockingErrorCount: number;
  readonly draftsWithBlockingErrorsCount: number;
  readonly advisoryWarningCount: number;
  readonly flagCounts: Readonly<Record<string, number>>;
  readonly validationCodeCounts: Readonly<Record<string, number>>;
  readonly pdfKindDistribution: Readonly<Record<PdfKind, number>>;
  readonly lowLegibilityPageCount: number;
  readonly lowLegibilityQuestionCount: number;
  readonly diagramReviewRequiredCount: number;
  readonly unknownTaxonomyCount: number;
  readonly withSuggestedAnswerCount: number;
  readonly missingAnswerKeyCount: number;
  readonly humanVerifiedAnswerKeyCount: number;
  readonly aiSuggestedAnswerEligibleCount: number;
  readonly answerKeyMismatchCount: number;
  readonly unresolvedAnswerKeyReviewCount: number;
  readonly duplicateMetricsStatus: 'CANDIDATES_ONLY';
  readonly duplicateMetricsLimitationNote: string;
  readonly nearDuplicateCandidateCount: number;
  readonly confirmedDuplicateCount: null;
  readonly falsePositiveDuplicateCount: null;
  readonly duplicateRate: null;
  readonly pendingCount: number;
  readonly editedCount: number;
  readonly inReviewCount: number;
  readonly approvedCount: number;
  readonly rejectedCount: number;
  readonly promotedCount: number;
  readonly fourEyesApprovedCount: number;
  readonly fourEyesCompletionRate: number | null;
  readonly draftsBlockedByValidationCount: number;
  readonly awaitingSecondReviewerCount: number;
  readonly averageReviewTurnaroundSeconds: number | null;
  readonly medianReviewTurnaroundSeconds: number | null;
}

export interface IngestionQualityBreakdownRow {
  readonly scopeKey: string;
  readonly label: string;
  readonly batchId: string | null;
  readonly sourceDocumentId: string | null;
  readonly examId: string | null;
  readonly examName: string | null;
  readonly targetClass: 6 | 9 | null;
  readonly reprocessRevision: number | null;
  readonly documentCount: number;
  readonly totalPagesProcessed: number;
  readonly totalExtractedQuestions: number;
  readonly draftsWithBlockingErrorsCount: number;
  readonly humanVerifiedAnswerKeyCount: number;
  readonly approvedOrPromotedCount: number;
  readonly rejectedCount: number;
}

export interface IngestionAuditEventRecord {
  readonly eventId: string;
  readonly eventSource: 'content_review_history' | 'admin_audit_logs';
  readonly action: string;
  readonly actorUserId: string;
  readonly actorRole: string;
  readonly actorDisplayName: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly batchId: string | null;
  readonly batchName: string | null;
  readonly sourceDocumentId: string | null;
  readonly documentFilename: string | null;
  readonly examId: string | null;
  readonly examName: string | null;
  readonly targetClass: 6 | 9 | null;
  readonly questionNumber: number | null;
  readonly sourcePage: number | null;
  readonly notes: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export const LINEAGE_LIMITATION_NOTE =
  'EXPLICIT_REPROCESS uploads sharing (sha256_checksum, exam_id, target_class, year) are deduplicated to the latest effective extracted revision; distinct-checksum re-scans remain independent documents.';
export const DUPLICATE_METRICS_LIMITATION_NOTE =
  'Only candidate near-duplicate IDs are reported; confirmed duplicate, false-positive, and duplicate-rate metrics depend on future cross-source duplicate adjudication.';

