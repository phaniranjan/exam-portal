import {
  AdminPayloadTooLargeError,
  InvalidAdminInputError,
  type QuestionDifficulty,
} from '@/src/domain/admin';
import {
  INGESTION_MAX_BATCH_PDF_BYTES,
  INGESTION_MAX_FILES_PER_BATCH,
  INGESTION_MAX_JSON_REQUEST_BYTES,
  INGESTION_MAX_MULTIPART_REQUEST_BYTES,
  INGESTION_MAX_PDF_BYTES,
} from '@/src/domain/admin/ingestion';
import type { RegisterPdfDocumentInput } from '@/src/application/services/adminIngestionService';

export interface IngestionUploadRequestLimits {
  readonly maxFileBytes: number;
  readonly maxBatchPdfBytes: number;
  readonly maxFiles: number;
  readonly maxMultipartRequestBytes: number;
  readonly maxJsonRequestBytes: number;
}

export const DEFAULT_INGESTION_UPLOAD_LIMITS: IngestionUploadRequestLimits = {
  maxFileBytes: INGESTION_MAX_PDF_BYTES,
  maxBatchPdfBytes: INGESTION_MAX_BATCH_PDF_BYTES,
  maxFiles: INGESTION_MAX_FILES_PER_BATCH,
  maxMultipartRequestBytes: INGESTION_MAX_MULTIPART_REQUEST_BYTES,
  maxJsonRequestBytes: INGESTION_MAX_JSON_REQUEST_BYTES,
};

function asRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InvalidAdminInputError('Request body must be a JSON object.');
  }
  return raw as Record<string, unknown>;
}

function estimateBase64DecodedByteLength(cleanedBase64: string): number {
  const trimmed = cleanedBase64.replace(/=+$/, '');
  return Math.floor((trimmed.length * 3) / 4);
}

function decodeBase64Pdf(rawBase64: string, maxFileBytes: number): Uint8Array {
  const cleaned = rawBase64.replace(/^data:application\/pdf;base64,/i, '').trim();
  if (!cleaned) {
    throw new InvalidAdminInputError('PDF binary payload is empty.');
  }
  const estimatedBytes = estimateBase64DecodedByteLength(cleaned);
  if (estimatedBytes > maxFileBytes) {
    throw new AdminPayloadTooLargeError(
      `Uploaded PDF exceeds the ${maxFileBytes}-byte per-file limit.`
    );
  }
  const decoded = new Uint8Array(Buffer.from(cleaned, 'base64'));
  if (decoded.byteLength === 0) {
    throw new InvalidAdminInputError('PDF binary payload is empty.');
  }
  if (decoded.byteLength > maxFileBytes) {
    throw new AdminPayloadTooLargeError(
      `Uploaded PDF (${decoded.byteLength} bytes) exceeds the ${maxFileBytes}-byte per-file limit.`
    );
  }
  return decoded;
}

export function assertIngestionUploadContentLengthWithinLimit(
  req: Request,
  limits: IngestionUploadRequestLimits = DEFAULT_INGESTION_UPLOAD_LIMITS
): void {
  const contentType = (req.headers.get('content-type') ?? '').toLowerCase();
  const isMultipart = contentType.includes('multipart/form-data');
  const maxRequestBytes = isMultipart
    ? limits.maxMultipartRequestBytes
    : limits.maxJsonRequestBytes;

  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const parsedLength = Number(contentLengthHeader.trim());
    if (Number.isFinite(parsedLength) && parsedLength > maxRequestBytes) {
      throw new AdminPayloadTooLargeError(
        `Upload request Content-Length (${parsedLength} bytes) exceeds the ${maxRequestBytes}-byte limit.`
      );
    }
  }
}

async function readBoundedRequestBuffer(
  req: Request,
  maxRequestBytes: number
): Promise<Uint8Array<ArrayBuffer>> {
  if (!req.body) {
    throw new InvalidAdminInputError('Upload request body is missing.');
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxRequestBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AdminPayloadTooLargeError(
          `Upload request body exceeds the ${maxRequestBytes}-byte aggregate request limit.`
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(new ArrayBuffer(totalBytes));
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export async function parseIngestionBatchUploadRequest(
  req: Request,
  limits: IngestionUploadRequestLimits = DEFAULT_INGESTION_UPLOAD_LIMITS
): Promise<{
  readonly batchName: string;
  readonly documents: readonly RegisterPdfDocumentInput[];
}> {
  const contentType = req.headers.get('content-type') ?? '';
  const isMultipart = contentType.toLowerCase().includes('multipart/form-data');
  const maxRequestBytes = isMultipart
    ? limits.maxMultipartRequestBytes
    : limits.maxJsonRequestBytes;

  assertIngestionUploadContentLengthWithinLimit(req, limits);
  const rawRequestBytes = await readBoundedRequestBuffer(req, maxRequestBytes);

  if (isMultipart) {
    let formData: FormData;
    try {
      const boundedResponse = new Response(rawRequestBytes, {
        headers: { 'content-type': contentType },
      });
      formData = await boundedResponse.formData();
    } catch {
      throw new InvalidAdminInputError('Invalid multipart/form-data upload payload.');
    }

    const batchName = String(formData.get('batchName') ?? '').trim();
    const manifestRaw = String(formData.get('manifest') ?? '[]');
    let manifest: Array<Record<string, unknown>>;
    try {
      const parsed = JSON.parse(manifestRaw);
      if (!Array.isArray(parsed)) throw new Error('Expected array');
      manifest = parsed as Array<Record<string, unknown>>;
    } catch {
      throw new InvalidAdminInputError('Invalid multipart manifest JSON payload.');
    }

    const files = formData.getAll('files');
    if (files.length === 0 || files.length !== manifest.length) {
      throw new InvalidAdminInputError(
        'Multipart upload must pair each uploaded PDF file with its metadata entry.'
      );
    }
    if (files.length > limits.maxFiles) {
      throw new InvalidAdminInputError(
        `Batch must include between 1 and ${limits.maxFiles} PDF documents.`
      );
    }

    const documents: RegisterPdfDocumentInput[] = [];
    let aggregatePdfBytes = 0;

    for (let i = 0; i < files.length; i += 1) {
      const entry = files[i];
      const meta = asRecord(manifest[i]);
      if (!(entry instanceof File)) {
        throw new InvalidAdminInputError('Expected File upload entry in multipart files.');
      }
      const bytes = new Uint8Array(await entry.arrayBuffer());
      if (bytes.byteLength > limits.maxFileBytes) {
        throw new AdminPayloadTooLargeError(
          `Uploaded PDF "${entry.name || 'document.pdf'}" (${bytes.byteLength} bytes) exceeds the ${limits.maxFileBytes}-byte per-file limit.`
        );
      }
      aggregatePdfBytes += bytes.byteLength;
      if (aggregatePdfBytes > limits.maxBatchPdfBytes) {
        throw new AdminPayloadTooLargeError(
          `Aggregate batch upload size (${aggregatePdfBytes} bytes) exceeds the ${limits.maxBatchPdfBytes}-byte limit.`
        );
      }

      documents.push({
        examId: typeof meta.examId === 'string' ? meta.examId : '',
        targetClass: Number(meta.targetClass),
        year: Number(meta.year),
        languageCode: typeof meta.languageCode === 'string' ? meta.languageCode : 'en',
        historicalPaperId:
          typeof meta.historicalPaperId === 'string' ? meta.historicalPaperId : null,
        originalFilename: entry.name || 'document.pdf',
        mimeType: entry.type || 'application/pdf',
        bytes,
        pdfKind: typeof meta.pdfKind === 'string' ? meta.pdfKind : 'UNKNOWN',
        officialSource: typeof meta.officialSource === 'string' ? meta.officialSource : '',
        officialSourceUrl:
          typeof meta.officialSourceUrl === 'string' ? meta.officialSourceUrl : null,
        copyrightVerified: Boolean(meta.copyrightVerified),
        rightsNotes: typeof meta.rightsNotes === 'string' ? meta.rightsNotes : null,
        duplicateAction:
          meta.duplicateAction === 'EXPLICIT_REPROCESS' ||
          meta.duplicateAction === 'RESOLVE_METADATA_CONFLICT'
            ? meta.duplicateAction
            : undefined,
      });
    }

    return { batchName, documents };
  }

  let rawBody: unknown;
  try {
    rawBody = JSON.parse(Buffer.from(rawRequestBytes).toString('utf8'));
  } catch {
    throw new InvalidAdminInputError('Invalid JSON request body.');
  }

  const body = asRecord(rawBody);
  const batchName = typeof body.batchName === 'string' ? body.batchName : '';
  const rawDocs = Array.isArray(body.documents) ? body.documents : [];
  if (rawDocs.length === 0) {
    throw new InvalidAdminInputError('documents array must include at least 1 PDF entry.');
  }
  if (rawDocs.length > limits.maxFiles) {
    throw new InvalidAdminInputError(
      `Batch must include between 1 and ${limits.maxFiles} PDF documents.`
    );
  }

  const documents: RegisterPdfDocumentInput[] = [];
  let aggregatePdfBytes = 0;

  for (const item of rawDocs) {
    const doc = asRecord(item);
    const contentBase64 = typeof doc.contentBase64 === 'string' ? doc.contentBase64 : '';
    const bytes = decodeBase64Pdf(contentBase64, limits.maxFileBytes);
    aggregatePdfBytes += bytes.byteLength;
    if (aggregatePdfBytes > limits.maxBatchPdfBytes) {
      throw new AdminPayloadTooLargeError(
        `Aggregate batch upload size (${aggregatePdfBytes} bytes) exceeds the ${limits.maxBatchPdfBytes}-byte limit.`
      );
    }

    documents.push({
      examId: typeof doc.examId === 'string' ? doc.examId : '',
      targetClass: Number(doc.targetClass),
      year: Number(doc.year),
      languageCode: typeof doc.languageCode === 'string' ? doc.languageCode : 'en',
      historicalPaperId:
        typeof doc.historicalPaperId === 'string' ? doc.historicalPaperId : null,
      originalFilename: typeof doc.originalFilename === 'string' ? doc.originalFilename : '',
      mimeType: typeof doc.mimeType === 'string' ? doc.mimeType : 'application/pdf',
      bytes,
      pdfKind: typeof doc.pdfKind === 'string' ? doc.pdfKind : 'UNKNOWN',
      officialSource: typeof doc.officialSource === 'string' ? doc.officialSource : '',
      officialSourceUrl:
        typeof doc.officialSourceUrl === 'string' ? doc.officialSourceUrl : null,
      copyrightVerified: Boolean(doc.copyrightVerified),
      rightsNotes: typeof doc.rightsNotes === 'string' ? doc.rightsNotes : null,
      duplicateAction:
        doc.duplicateAction === 'EXPLICIT_REPROCESS' ||
        doc.duplicateAction === 'RESOLVE_METADATA_CONFLICT'
          ? doc.duplicateAction
          : undefined,
    });
  }

  return { batchName, documents };
}

export function parseJobControlBody(raw: unknown): { readonly action: 'retry' | 'cancel' } {
  const body = asRecord(raw);
  const action = typeof body.action === 'string' ? body.action.trim() : '';
  if (action !== 'retry' && action !== 'cancel') {
    throw new InvalidAdminInputError('action must be "retry" or "cancel".');
  }
  return { action };
}

export function parseDraftReviewBody(raw: unknown): {
  readonly action: 'submit_for_review' | 'approve' | 'reject' | 'promote';
  readonly reviewNotes: string | null;
  readonly expectedUpdatedAt: string | null;
  readonly subjectId?: string;
  readonly sectionId?: string;
  readonly topicLabel?: string | null;
  readonly difficulty?: QuestionDifficulty | null;
} {
  const body = asRecord(raw);
  const action = typeof body.action === 'string' ? body.action.trim() : '';
  if (
    action !== 'submit_for_review' &&
    action !== 'approve' &&
    action !== 'reject' &&
    action !== 'promote'
  ) {
    throw new InvalidAdminInputError(
      'action must be one of submit_for_review, approve, reject, or promote.'
    );
  }
  const difficulty =
    body.difficulty === 'easy' || body.difficulty === 'medium' || body.difficulty === 'difficult'
      ? body.difficulty
      : null;

  let expectedUpdatedAt: string | null = null;
  if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== null) {
    if (typeof body.expectedUpdatedAt !== 'string' || !body.expectedUpdatedAt.trim()) {
      throw new InvalidAdminInputError('expectedUpdatedAt must be a valid timestamp string.');
    }
    expectedUpdatedAt = body.expectedUpdatedAt.trim();
  }

  return {
    action,
    reviewNotes: typeof body.reviewNotes === 'string' ? body.reviewNotes : null,
    expectedUpdatedAt,
    subjectId: typeof body.subjectId === 'string' ? body.subjectId : undefined,
    sectionId: typeof body.sectionId === 'string' ? body.sectionId : undefined,
    topicLabel: typeof body.topicLabel === 'string' ? body.topicLabel : null,
    difficulty,
  };
}

export function parseDraftEditBody(raw: unknown): {
  readonly edits: Record<string, unknown>;
  readonly reviewNotes: string | null;
  readonly expectedUpdatedAt: string | null;
} {
  const body = asRecord(raw);
  const edits: Record<string, unknown> = {};
  if (typeof body.questionText === 'string') edits.questionText = body.questionText;
  if (body.options && typeof body.options === 'object' && !Array.isArray(body.options)) {
    edits.options = body.options;
  }
  if (typeof body.suggestedCorrectOption === 'string' || body.suggestedCorrectOption === null) {
    edits.suggestedCorrectOption = body.suggestedCorrectOption;
  }
  if (typeof body.suggestedExplanation === 'string' || body.suggestedExplanation === null) {
    edits.suggestedExplanation = body.suggestedExplanation;
  }
  if (typeof body.passageText === 'string' || body.passageText === null) {
    edits.passageText = body.passageText;
  }
  if (typeof body.suggestedSubjectId === 'string') edits.suggestedSubjectId = body.suggestedSubjectId;
  if (typeof body.suggestedSectionId === 'string') edits.suggestedSectionId = body.suggestedSectionId;
  if (typeof body.suggestedTopicLabel === 'string' || body.suggestedTopicLabel === null) {
    edits.suggestedTopicLabel = body.suggestedTopicLabel;
  }
  if (typeof body.suggestedDifficulty === 'string') edits.suggestedDifficulty = body.suggestedDifficulty;
  if (typeof body.suggestedMarks === 'number') edits.suggestedMarks = body.suggestedMarks;
  if (typeof body.suggestedNegativeMarks === 'number') {
    edits.suggestedNegativeMarks = body.suggestedNegativeMarks;
  }

  let expectedUpdatedAt: string | null = null;
  if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== null) {
    if (typeof body.expectedUpdatedAt !== 'string' || !body.expectedUpdatedAt.trim()) {
      throw new InvalidAdminInputError('expectedUpdatedAt must be a valid timestamp string.');
    }
    expectedUpdatedAt = body.expectedUpdatedAt.trim();
  }

  return {
    edits,
    reviewNotes: typeof body.reviewNotes === 'string' ? body.reviewNotes : null,
    expectedUpdatedAt,
  };
}

export function parseOptionalTargetClassParam(raw: string | null): 6 | 9 | undefined {
  if (raw === null || !raw.trim()) return undefined;
  const num = Number(raw.trim());
  if (num !== 6 && num !== 9) {
    throw new InvalidAdminInputError('targetClass must be 6 or 9.');
  }
  return num;
}

export function parsePositiveBoundedLimit(raw: string | null, defaultLimit = 50, maxLimit = 100): number {
  if (raw === null || !raw.trim()) return defaultLimit;
  const num = Number(raw.trim());
  if (!Number.isInteger(num) || num < 1 || num > maxLimit) {
    throw new InvalidAdminInputError(`limit must be an integer between 1 and ${maxLimit}.`);
  }
  return num;
}
