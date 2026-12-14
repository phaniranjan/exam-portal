import {
  parseOptionalTargetClassParam,
  parsePositiveBoundedLimit,
} from '@/lib/adminIngestionPayload';
import { InvalidAdminInputError } from '@/src/domain/admin';
import type {
  CoverageIngestionState,
  CoverageMatrixFilter,
  CoverageMatrixSortBy,
  CoverageReadinessFilterStatus,
} from '@/src/domain/admin/coverageReadiness';
import type { PdfKind } from '@/src/domain/admin/ingestion';

const VALID_PDF_KINDS: readonly PdfKind[] = ['DIGITAL', 'SCANNED', 'MIXED', 'UNKNOWN'];
const VALID_INGESTION_STATES: readonly CoverageIngestionState[] = [
  'NOT_INGESTED',
  'QUEUED',
  'PROCESSING',
  'EXTRACTED',
  'FAILED',
  'CANCELLED',
  'DEAD_LETTER',
];
const VALID_READINESS_STATES: readonly CoverageReadinessFilterStatus[] = [
  'READY',
  'PENDING_FIRST_REVIEW',
  'PENDING_SECOND_REVIEW',
  'PENDING_REVIEW',
  'BLOCKED',
  'UNMEASURED',
];
const VALID_SORT_BY: readonly CoverageMatrixSortBy[] = [
  'year_desc',
  'year_asc',
  'title_asc',
  'readiness_asc',
];

function parseOptionalIntParam(raw: string | null, label: string): number | undefined {
  if (raw === null || !raw.trim()) return undefined;
  const num = Number(raw.trim());
  if (!Number.isInteger(num)) {
    throw new InvalidAdminInputError(`${label} must be an integer.`);
  }
  return num;
}

export function parseCoverageFilterFromSearchParams(sp: URLSearchParams): CoverageMatrixFilter {
  const rawPdfKind = sp.get('pdfKind')?.trim().toUpperCase();
  if (rawPdfKind && !VALID_PDF_KINDS.includes(rawPdfKind as PdfKind)) {
    throw new InvalidAdminInputError(`pdfKind must be one of: ${VALID_PDF_KINDS.join(', ')}.`);
  }

  const rawIngestion = sp.get('ingestionStatus')?.trim().toUpperCase();
  if (rawIngestion && !VALID_INGESTION_STATES.includes(rawIngestion as CoverageIngestionState)) {
    throw new InvalidAdminInputError(
      `ingestionStatus must be one of: ${VALID_INGESTION_STATES.join(', ')}.`
    );
  }

  const rawReadiness = sp.get('readinessStatus')?.trim().toUpperCase();
  if (rawReadiness && !VALID_READINESS_STATES.includes(rawReadiness as CoverageReadinessFilterStatus)) {
    throw new InvalidAdminInputError(
      `readinessStatus must be one of: ${VALID_READINESS_STATES.join(', ')}.`
    );
  }

  const rawSort = sp.get('sortBy')?.trim().toLowerCase();
  if (rawSort && !VALID_SORT_BY.includes(rawSort as CoverageMatrixSortBy)) {
    throw new InvalidAdminInputError(`sortBy must be one of: ${VALID_SORT_BY.join(', ')}.`);
  }

  return {
    examId: sp.get('examId')?.trim() || undefined,
    targetClass: parseOptionalTargetClassParam(sp.get('targetClass')),
    year: parseOptionalIntParam(sp.get('year'), 'year'),
    yearFrom: parseOptionalIntParam(sp.get('yearFrom'), 'yearFrom'),
    yearTo: parseOptionalIntParam(sp.get('yearTo'), 'yearTo'),
    pdfKind: (rawPdfKind as PdfKind | undefined) || undefined,
    ingestionStatus: (rawIngestion as CoverageIngestionState | undefined) || undefined,
    readinessStatus: (rawReadiness as CoverageReadinessFilterStatus | undefined) || undefined,
    searchQuery: sp.get('search')?.trim() || undefined,
    sortBy: (rawSort as CoverageMatrixSortBy | undefined) || 'year_desc',
    page: parseOptionalIntParam(sp.get('page'), 'page') ?? 1,
    pageSize: parsePositiveBoundedLimit(sp.get('pageSize'), 25, 100),
  };
}

const FORBIDDEN_ACTOR_IMPERSONATION_KEYS = [
  'actorUserId',
  'actor_user_id',
  'actorRole',
  'actor_role',
  'verifiedBy',
  'verified_by',
  'expectedQuestionCountVerifiedBy',
  'expected_question_count_verified_by',
  'attestedBy',
  'attested_by',
  'expectedQuestionCountAttestedBy',
  'expected_question_count_attested_by',
  'expectedQuestionCountPdfCompared',
  'expected_question_count_pdf_compared',
  'classificationVerifiedBy',
  'classification_verified_by',
  'preparedBy',
  'prepared_by',
  'approvedBy',
  'approved_by',
] as const;

function assertSafeAdminMutationObject(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InvalidAdminInputError('Request body must be a JSON object.');
  }
  const body = raw as Record<string, unknown>;
  for (const key of FORBIDDEN_ACTOR_IMPERSONATION_KEYS) {
    if (Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined) {
      throw new InvalidAdminInputError(
        `Client-supplied actor or verification provenance field "${key}" is forbidden; actor identity is derived exclusively from the verified session.`
      );
    }
  }
  return body;
}

export function parseExpectedQuestionCountBody(raw: unknown): {
  readonly expectedQuestionCount: number | null;
  readonly sourcePdfCompared: boolean;
} {
  const body = assertSafeAdminMutationObject(raw);
  if (
    body.expectedQuestionCount !== null &&
    (typeof body.expectedQuestionCount !== 'number' || !Number.isInteger(body.expectedQuestionCount))
  ) {
    throw new InvalidAdminInputError('expectedQuestionCount must be an integer or null.');
  }
  if (body.sourcePdfCompared !== undefined && typeof body.sourcePdfCompared !== 'boolean') {
    throw new InvalidAdminInputError('sourcePdfCompared must be a boolean.');
  }
  const sourcePdfCompared = body.sourcePdfCompared === true;
  if (body.expectedQuestionCount !== null && !sourcePdfCompared) {
    throw new InvalidAdminInputError(
      'Explicit confirmation (sourcePdfCompared: true) that expectedQuestionCount was compared against the source PDF is required.'
    );
  }
  return {
    expectedQuestionCount: body.expectedQuestionCount,
    sourcePdfCompared: body.expectedQuestionCount !== null && sourcePdfCompared,
  };
}

export function parseVerifyClassificationBody(raw: unknown): {
  readonly subjectId: string;
  readonly sectionId: string;
  readonly topicLabel: string;
  readonly notes: string | null;
} {
  const body = assertSafeAdminMutationObject(raw);
  if (
    typeof body.subjectId !== 'string' ||
    typeof body.sectionId !== 'string' ||
    typeof body.topicLabel !== 'string'
  ) {
    throw new InvalidAdminInputError('subjectId, sectionId, and topicLabel strings are required.');
  }
  if (body.notes !== undefined && body.notes !== null && typeof body.notes !== 'string') {
    throw new InvalidAdminInputError('notes must be a string or null.');
  }
  return {
    subjectId: body.subjectId,
    sectionId: body.sectionId,
    topicLabel: body.topicLabel,
    notes: typeof body.notes === 'string' ? body.notes : null,
  };
}
