import type { AuthorQuestionInput } from '@/src/domain/admin';

export function parseAuthorQuestionBody(raw: unknown): AuthorQuestionInput {
  const body =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  return {
    examId: typeof body.examId === 'string' ? body.examId : '',
    targetClass: Number(body.targetClass),
    subjectId: typeof body.subjectId === 'string' ? body.subjectId : '',
    sectionId: typeof body.sectionId === 'string' ? body.sectionId : '',
    topicLabel: typeof body.topicLabel === 'string' ? body.topicLabel : null,
    difficulty: typeof body.difficulty === 'string' ? body.difficulty : '',
    questionText: typeof body.questionText === 'string' ? body.questionText : '',
    options:
      body.options && typeof body.options === 'object' && !Array.isArray(body.options)
        ? (body.options as Readonly<Record<string, unknown>>)
        : {},
    correctOption: typeof body.correctOption === 'string' ? body.correctOption : '',
    marks: typeof body.marks === 'number' ? body.marks : Number(body.marks),
    negativeMarks:
      body.negativeMarks === undefined || body.negativeMarks === null || body.negativeMarks === ''
        ? 0
        : typeof body.negativeMarks === 'number'
          ? body.negativeMarks
          : Number(body.negativeMarks),
    explanation: typeof body.explanation === 'string' ? body.explanation : null,
    diagramUrl: typeof body.diagramUrl === 'string' ? body.diagramUrl : null,
    originYear:
      body.originYear === undefined || body.originYear === null || body.originYear === ''
        ? null
        : Number(body.originYear),
  };
}
