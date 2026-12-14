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
