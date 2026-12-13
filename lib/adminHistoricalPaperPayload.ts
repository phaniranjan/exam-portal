import {
  InvalidAdminInputError,
  type HistoricalPaperInput,
  type PaperLifecycleAction,
} from '@/src/domain/admin';

const VALID_LIFECYCLE_ACTIONS: readonly PaperLifecycleAction[] = [
  'submit_for_review',
  'approve',
  'reject',
  'return_to_draft',
  'publish',
  'archive',
];

function asRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InvalidAdminInputError('Request body must be a JSON object.');
  }
  return raw as Record<string, unknown>;
}

export function parseHistoricalPaperBody(raw: unknown): HistoricalPaperInput {
  const body = asRecord(raw);

  const rawSections = Array.isArray(body.sections)
    ? body.sections.map((s) => (typeof s === 'string' ? s : String(s ?? '')))
    : typeof body.sections === 'string'
      ? body.sections
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  return {
    examId: typeof body.examId === 'string' ? body.examId : '',
    targetClass: Number(body.targetClass),
    title: typeof body.title === 'string' ? body.title : '',
    year: Number(body.year),
    sessionLabel: typeof body.sessionLabel === 'string' ? body.sessionLabel : null,
    paperSetCode: typeof body.paperSetCode === 'string' ? body.paperSetCode : null,
    languageCode: typeof body.languageCode === 'string' ? body.languageCode : '',
    officialSource: typeof body.officialSource === 'string' ? body.officialSource : null,
    officialSourceUrl: typeof body.officialSourceUrl === 'string' ? body.officialSourceUrl : null,
    provenanceNotes: typeof body.provenanceNotes === 'string' ? body.provenanceNotes : null,
    sourceChecksumSha256:
      typeof body.sourceChecksumSha256 === 'string' ? body.sourceChecksumSha256 : null,
    durationMinutes: Number(body.durationMinutes),
    totalMarks:
      typeof body.totalMarks === 'number' ? body.totalMarks : Number(body.totalMarks),
    sections: rawSections,
  };
}

export function parseHistoricalPaperUpdateBody(
  raw: unknown
): HistoricalPaperInput & { readonly expectedUpdatedAt: string } {
  const body = asRecord(raw);
  const expectedUpdatedAt =
    typeof body.expectedUpdatedAt === 'string' ? body.expectedUpdatedAt : '';
  return {
    ...parseHistoricalPaperBody(body),
    expectedUpdatedAt,
  };
}

export function parseHistoricalPaperLifecycleBody(raw: unknown): {
  readonly action: PaperLifecycleAction;
  readonly expectedStatus: string;
  readonly reviewNotes: string | null;
} {
  const body = asRecord(raw);
  const action = typeof body.action === 'string' ? body.action.trim() : '';
  if (!VALID_LIFECYCLE_ACTIONS.includes(action as PaperLifecycleAction)) {
    throw new InvalidAdminInputError(
      `Invalid lifecycle action "${action}". Expected one of: ${VALID_LIFECYCLE_ACTIONS.join(', ')}.`
    );
  }
  const expectedStatus =
    typeof body.expectedStatus === 'string' ? body.expectedStatus.trim() : '';
  if (!expectedStatus) {
    throw new InvalidAdminInputError('expectedStatus is required.');
  }
  const reviewNotes = typeof body.reviewNotes === 'string' ? body.reviewNotes : null;
  return {
    action: action as PaperLifecycleAction,
    expectedStatus,
    reviewNotes,
  };
}

export function parseHistoricalPaperLinkQuestionBody(raw: unknown): {
  readonly questionId: string;
  readonly questionNumber: number;
} {
  const body = asRecord(raw);
  const questionId = typeof body.questionId === 'string' ? body.questionId.trim() : '';
  const questionNumber =
    typeof body.questionNumber === 'number'
      ? body.questionNumber
      : Number(body.questionNumber);
  return {
    questionId,
    questionNumber,
  };
}
