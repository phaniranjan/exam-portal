import { InvalidAdminInputError } from '@/src/domain/admin';
import type { MockBlueprintInput, MockPaperLifecycleAction } from '@/src/domain/admin/mocks';

function asRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InvalidAdminInputError('Request body must be a JSON object.');
  }
  return raw as Record<string, unknown>;
}

export function parseMockBlueprintBody(
  raw: unknown
): MockBlueprintInput & { readonly blueprintId?: string | null } {
  const body = asRecord(raw);
  const diffRaw = asRecord(body.difficultyDistribution ?? {});
  const sectionsRaw = Array.isArray(body.sectionsConfig) ? body.sectionsConfig : [];

  return {
    blueprintId: typeof body.blueprintId === 'string' ? body.blueprintId : null,
    examId: typeof body.examId === 'string' ? body.examId : '',
    targetClass: Number(body.targetClass),
    title: typeof body.title === 'string' ? body.title : '',
    description: typeof body.description === 'string' ? body.description : null,
    status: typeof body.status === 'string' ? body.status : 'active',
    totalQuestions: Number(body.totalQuestions),
    durationMinutes: Number(body.durationMinutes),
    marksPerQuestion: Number(body.marksPerQuestion),
    negativeMarksPerQuestion:
      body.negativeMarksPerQuestion !== undefined ? Number(body.negativeMarksPerQuestion) : 0,
    negativeMarkingEnabled: Boolean(body.negativeMarkingEnabled),
    languageCode: typeof body.languageCode === 'string' ? body.languageCode : 'en',
    shuffleQuestions: body.shuffleQuestions === undefined ? true : Boolean(body.shuffleQuestions),
    shuffleOptions: body.shuffleOptions === undefined ? true : Boolean(body.shuffleOptions),
    recentExclusionLimit:
      body.recentExclusionLimit !== undefined ? Number(body.recentExclusionLimit) : 3,
    strictRecencyExclusion: Boolean(body.strictRecencyExclusion),
    allowCrossPoolOverride: Boolean(body.allowCrossPoolOverride),
    sectionsConfig: sectionsRaw.map((sec) => {
      const s = asRecord(sec);
      const topicsRaw = Array.isArray(s.topicDistribution) ? s.topicDistribution : [];
      return {
        sectionId: typeof s.sectionId === 'string' ? s.sectionId : null,
        sectionName: typeof s.sectionName === 'string' ? s.sectionName : '',
        subjectId: typeof s.subjectId === 'string' ? s.subjectId : null,
        questionCount: Number(s.questionCount),
        marksPerQuestion: s.marksPerQuestion !== undefined ? Number(s.marksPerQuestion) : undefined,
        negativeMarksPerQuestion:
          s.negativeMarksPerQuestion !== undefined ? Number(s.negativeMarksPerQuestion) : undefined,
        topicDistribution: topicsRaw.map((tp) => {
          const t = asRecord(tp);
          return {
            topicLabel: typeof t.topicLabel === 'string' ? t.topicLabel : '',
            questionCount: Number(t.questionCount),
          };
        }),
      };
    }),
    difficultyDistribution: {
      easy: Number(diffRaw.easy ?? 0),
      medium: Number(diffRaw.medium ?? 0),
      difficult: Number(diffRaw.difficult ?? 0),
    },
  };
}

export function parseMockGenerateBody(raw: unknown): {
  readonly blueprintId: string;
  readonly title?: string | null;
  readonly year?: number | null;
  readonly targetStudentUserId?: string | null;
  readonly seed?: string | null;
} {
  const body = asRecord(raw);
  return {
    blueprintId: typeof body.blueprintId === 'string' ? body.blueprintId : '',
    title: typeof body.title === 'string' ? body.title : null,
    year: body.year !== undefined && body.year !== null ? Number(body.year) : null,
    targetStudentUserId:
      typeof body.targetStudentUserId === 'string' ? body.targetStudentUserId : null,
    seed: typeof body.seed === 'string' ? body.seed : null,
  };
}

export function parseMockLifecycleBody(raw: unknown): {
  readonly action: MockPaperLifecycleAction;
  readonly reviewNotes: string | null;
} {
  const body = asRecord(raw);
  const action = typeof body.action === 'string' ? body.action.trim() : '';
  if (
    action !== 'submit_for_review' &&
    action !== 'approve' &&
    action !== 'reject' &&
    action !== 'return_to_draft' &&
    action !== 'publish' &&
    action !== 'archive'
  ) {
    throw new InvalidAdminInputError(
      'action must be one of submit_for_review, approve, reject, return_to_draft, publish, or archive.'
    );
  }
  return {
    action,
    reviewNotes: typeof body.reviewNotes === 'string' ? body.reviewNotes : null,
  };
}
