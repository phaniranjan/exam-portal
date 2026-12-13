import {
  InvalidAdminInputError,
  type QuestionDifficulty,
} from '@/src/domain/admin';
import type { RegisterPdfDocumentInput } from '@/src/application/services/adminIngestionService';

function asRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InvalidAdminInputError('Request body must be a JSON object.');
  }
  return raw as Record<string, unknown>;
}

function decodeBase64Pdf(rawBase64: string): Uint8Array {
  const cleaned = rawBase64.replace(/^data:application\/pdf;base64,/i, '').trim();
  if (!cleaned) {
    throw new InvalidAdminInputError('PDF binary payload is empty.');
  }
  return new Uint8Array(Buffer.from(cleaned, 'base64'));
}

export async function parseIngestionBatchUploadRequest(req: Request): Promise<{
  readonly batchName: string;
  readonly documents: readonly RegisterPdfDocumentInput[];
}> {
  const contentType = req.headers.get('content-type') ?? '';

  if (contentType.toLowerCase().includes('multipart/form-data')) {
    const formData = await req.formData();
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

    const documents: RegisterPdfDocumentInput[] = [];
    for (let i = 0; i < files.length; i += 1) {
      const entry = files[i];
      const meta = asRecord(manifest[i]);
      if (!(entry instanceof File)) {
        throw new InvalidAdminInputError('Expected File upload entry in multipart files.');
      }
      const bytes = new Uint8Array(await entry.arrayBuffer());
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
    rawBody = await req.json();
  } catch {
    throw new InvalidAdminInputError('Invalid JSON request body.');
  }

  const body = asRecord(rawBody);
  const batchName = typeof body.batchName === 'string' ? body.batchName : '';
  const rawDocs = Array.isArray(body.documents) ? body.documents : [];
  if (rawDocs.length === 0) {
    throw new InvalidAdminInputError('documents array must include at least 1 PDF entry.');
  }

  const documents: RegisterPdfDocumentInput[] = rawDocs.map((item) => {
    const doc = asRecord(item);
    const contentBase64 = typeof doc.contentBase64 === 'string' ? doc.contentBase64 : '';
    return {
      examId: typeof doc.examId === 'string' ? doc.examId : '',
      targetClass: Number(doc.targetClass),
      year: Number(doc.year),
      languageCode: typeof doc.languageCode === 'string' ? doc.languageCode : 'en',
      historicalPaperId:
        typeof doc.historicalPaperId === 'string' ? doc.historicalPaperId : null,
      originalFilename: typeof doc.originalFilename === 'string' ? doc.originalFilename : '',
      mimeType: typeof doc.mimeType === 'string' ? doc.mimeType : 'application/pdf',
      bytes: decodeBase64Pdf(contentBase64),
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
    };
  });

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

  return {
    action,
    reviewNotes: typeof body.reviewNotes === 'string' ? body.reviewNotes : null,
    subjectId: typeof body.subjectId === 'string' ? body.subjectId : undefined,
    sectionId: typeof body.sectionId === 'string' ? body.sectionId : undefined,
    topicLabel: typeof body.topicLabel === 'string' ? body.topicLabel : null,
    difficulty,
  };
}

export function parseDraftEditBody(raw: unknown): {
  readonly edits: Record<string, unknown>;
  readonly reviewNotes: string | null;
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

  return {
    edits,
    reviewNotes: typeof body.reviewNotes === 'string' ? body.reviewNotes : null,
  };
}
