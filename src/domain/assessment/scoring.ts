import { InvalidResponseError, InvalidScoringConfigurationError } from './errors';
import type {
  AssessmentQuestion,
  AssessmentResult,
  CanonicalOptionId,
  EvaluateQuestionInput,
  QuestionAnswerKey,
  QuestionEvaluation,
  ScoreAssessmentInput,
  ScoringConfig,
  SectionScoreSummary,
  StudentResponse,
} from './types';

const SCORE_SCALE = 1_000_000;
const PERCENTAGE_PRECISION_FACTOR = 10_000;

interface ScaledConfig {
  readonly defaultPositiveMarksScaled: number | undefined;
  readonly defaultNegativeMarksScaled: number | undefined;
  readonly negativeMarkingEnabled: boolean;
  readonly scoreFloorScaled: number | null;
}

interface InternalQuestionEvaluation {
  readonly evaluation: QuestionEvaluation;
  readonly maxMarksScaled: number;
  readonly marksAwardedScaled: number;
}

interface SectionAccumulator {
  readonly section: string;
  totalQuestions: number;
  correctCount: number;
  incorrectCount: number;
  unansweredCount: number;
  rawScoreScaled: number;
  maxScoreScaled: number;
}

function assertNonNegativeFinite(value: number, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new InvalidScoringConfigurationError(
      `${fieldName} must be a non-negative finite number.`
    );
  }
  const scaled = Math.round(value * SCORE_SCALE);
  if (!Number.isSafeInteger(scaled)) {
    throw new InvalidScoringConfigurationError(
      `${fieldName} exceeds safe integer scaling bounds.`
    );
  }
  return scaled;
}

function fromScaled(scaled: number): number {
  return scaled === 0 ? 0 : scaled / SCORE_SCALE;
}

function parseScoringConfig(config?: ScoringConfig): ScaledConfig {
  if (config === undefined) {
    return {
      defaultPositiveMarksScaled: undefined,
      defaultNegativeMarksScaled: undefined,
      negativeMarkingEnabled: true,
      scoreFloorScaled: 0,
    };
  }

  const defaultPositiveMarksScaled =
    config.defaultPositiveMarks !== undefined
      ? assertNonNegativeFinite(config.defaultPositiveMarks, 'config.defaultPositiveMarks')
      : undefined;

  const defaultNegativeMarksScaled =
    config.defaultNegativeMarks !== undefined
      ? assertNonNegativeFinite(config.defaultNegativeMarks, 'config.defaultNegativeMarks')
      : undefined;

  let scoreFloorScaled: number | null = 0;
  if (config.scoreFloor === null) {
    scoreFloorScaled = null;
  } else if (config.scoreFloor !== undefined) {
    if (
      typeof config.scoreFloor !== 'number' ||
      !Number.isFinite(config.scoreFloor) ||
      config.scoreFloor > 0
    ) {
      throw new InvalidScoringConfigurationError(
        'config.scoreFloor must be null or a finite number <= 0.'
      );
    }
    const scaled = Math.round(config.scoreFloor * SCORE_SCALE);
    scoreFloorScaled = scaled === 0 ? 0 : scaled;
  }

  return {
    defaultPositiveMarksScaled,
    defaultNegativeMarksScaled,
    negativeMarkingEnabled: config.negativeMarkingEnabled ?? true,
    scoreFloorScaled,
  };
}

function extractOptionIds(question: AssessmentQuestion): ReadonlySet<CanonicalOptionId> {
  if (typeof question.id !== 'string' || question.id.trim().length === 0) {
    throw new InvalidScoringConfigurationError('Question id must be a non-empty string.');
  }
  if (typeof question.section !== 'string' || question.section.trim().length === 0) {
    throw new InvalidScoringConfigurationError(
      `Question "${question.id}" must specify a non-empty section.`
    );
  }
  if (!Number.isInteger(question.questionNumber) || question.questionNumber < 0) {
    throw new InvalidScoringConfigurationError(
      `Question "${question.id}" must specify a valid non-negative integer questionNumber.`
    );
  }
  if (!Array.isArray(question.options) || question.options.length === 0) {
    throw new InvalidScoringConfigurationError(
      `Question "${question.id}" must define at least one option.`
    );
  }

  const optionIds = new Set<CanonicalOptionId>();
  for (const option of question.options) {
    if (!option || typeof option.id !== 'string' || option.id.trim().length === 0) {
      throw new InvalidScoringConfigurationError(
        `Question "${question.id}" contains an option with an invalid id.`
      );
    }
    if (optionIds.has(option.id)) {
      throw new InvalidScoringConfigurationError(
        `Question "${question.id}" contains duplicate option id "${option.id}".`
      );
    }
    optionIds.add(option.id);
  }

  return optionIds;
}

function resolveQuestionMarks(
  question: AssessmentQuestion,
  answerKey: QuestionAnswerKey,
  scaledConfig: ScaledConfig
): { maxMarksScaled: number; negativeMarksScaled: number } {
  const qPositive =
    question.positiveMarks !== undefined
      ? assertNonNegativeFinite(question.positiveMarks, `question[${question.id}].positiveMarks`)
      : undefined;
  const kPositive =
    answerKey.positiveMarks !== undefined
      ? assertNonNegativeFinite(
          answerKey.positiveMarks,
          `answerKey[${question.id}].positiveMarks`
        )
      : undefined;

  const maxMarksScaled = kPositive ?? qPositive ?? scaledConfig.defaultPositiveMarksScaled;
  if (maxMarksScaled === undefined) {
    throw new InvalidScoringConfigurationError(
      `Missing positiveMarks for question "${question.id}" and no defaultPositiveMarks configured.`
    );
  }

  const qNegative =
    question.negativeMarks !== undefined
      ? assertNonNegativeFinite(question.negativeMarks, `question[${question.id}].negativeMarks`)
      : undefined;
  const kNegative =
    answerKey.negativeMarks !== undefined
      ? assertNonNegativeFinite(
          answerKey.negativeMarks,
          `answerKey[${question.id}].negativeMarks`
        )
      : undefined;

  const negativeMarksScaled = scaledConfig.negativeMarkingEnabled
    ? (kNegative ?? qNegative ?? scaledConfig.defaultNegativeMarksScaled ?? 0)
    : 0;

  return { maxMarksScaled, negativeMarksScaled };
}

function validateResponseShape(response: StudentResponse): void {
  if (!response || typeof response.questionId !== 'string' || response.questionId.trim().length === 0) {
    throw new InvalidResponseError(
      'MALFORMED_RESPONSE',
      'Student response must contain a non-empty questionId.'
    );
  }
  if (
    response.selectedOptionId !== null &&
    (typeof response.selectedOptionId !== 'string' || response.selectedOptionId.trim().length === 0)
  ) {
    throw new InvalidResponseError(
      'MALFORMED_RESPONSE',
      `Response for question "${response.questionId}" has a malformed selectedOptionId.`
    );
  }
}

function evaluateQuestionInternal(
  question: AssessmentQuestion,
  answerKey: QuestionAnswerKey,
  response: StudentResponse | undefined,
  scaledConfig: ScaledConfig
): InternalQuestionEvaluation {
  const optionIds = extractOptionIds(question);

  if (!answerKey || answerKey.questionId !== question.id) {
    throw new InvalidScoringConfigurationError(
      `Answer key questionId does not match question "${question.id}".`
    );
  }
  if (typeof answerKey.correctOptionId !== 'string' || !optionIds.has(answerKey.correctOptionId)) {
    throw new InvalidScoringConfigurationError(
      `Answer key correctOptionId "${String(answerKey.correctOptionId)}" does not exist in options for question "${question.id}".`
    );
  }

  const { maxMarksScaled, negativeMarksScaled } = resolveQuestionMarks(
    question,
    answerKey,
    scaledConfig
  );

  if (response !== undefined) {
    validateResponseShape(response);
    if (response.questionId !== question.id) {
      throw new InvalidResponseError(
        'UNKNOWN_QUESTION',
        `Response questionId "${response.questionId}" does not match question "${question.id}".`
      );
    }
  }

  const selectedOptionId = response?.selectedOptionId ?? null;
  if (selectedOptionId === null) {
    return {
      evaluation: {
        questionId: question.id,
        questionNumber: question.questionNumber,
        section: question.section,
        selectedOptionId: null,
        status: 'unanswered',
        isCorrect: false,
        maxMarks: fromScaled(maxMarksScaled),
        marksAwarded: 0,
      },
      maxMarksScaled,
      marksAwardedScaled: 0,
    };
  }

  if (!optionIds.has(selectedOptionId)) {
    throw new InvalidResponseError(
      'INVALID_OPTION_ID',
      `Selected option "${selectedOptionId}" is not a valid canonical option for question "${question.id}".`
    );
  }

  const isCorrect = selectedOptionId === answerKey.correctOptionId;
  const marksAwardedScaled = isCorrect
    ? maxMarksScaled
    : negativeMarksScaled === 0
      ? 0
      : -negativeMarksScaled;

  return {
    evaluation: {
      questionId: question.id,
      questionNumber: question.questionNumber,
      section: question.section,
      selectedOptionId,
      status: isCorrect ? 'correct' : 'incorrect',
      isCorrect,
      maxMarks: fromScaled(maxMarksScaled),
      marksAwarded: fromScaled(marksAwardedScaled),
    },
    maxMarksScaled,
    marksAwardedScaled,
  };
}

function applyFloor(rawScaled: number, scoreFloorScaled: number | null): number {
  if (scoreFloorScaled === null) {
    return rawScaled;
  }
  return Math.max(scoreFloorScaled, rawScaled);
}

function computePercentage(scoreScaled: number, maxScoreScaled: number): number {
  if (maxScoreScaled <= 0 || scoreScaled <= 0) {
    return 0;
  }
  return Math.round((scoreScaled * PERCENTAGE_PRECISION_FACTOR) / maxScoreScaled) / 100;
}

function computeAccuracy(correctCount: number, incorrectCount: number): number {
  const attempted = correctCount + incorrectCount;
  if (attempted === 0) {
    return 0;
  }
  return Math.round((correctCount * PERCENTAGE_PRECISION_FACTOR) / attempted) / 100;
}

/**
 * Evaluates a single student response against a question and its protected answer key.
 */
export function evaluateQuestionResponse(input: EvaluateQuestionInput): QuestionEvaluation {
  const scaledConfig = parseScoringConfig(input.config);
  return evaluateQuestionInternal(
    input.question,
    input.answerKey,
    input.response,
    scaledConfig
  ).evaluation;
}

/**
 * Scores a complete assessment deterministically in fixed-precision scaled integer math
 * and aggregates overall and section-wise summaries without exposing answer keys.
 */
export function scoreAssessment(input: ScoreAssessmentInput): AssessmentResult {
  const scaledConfig = parseScoringConfig(input.config);

  const questionById = new Map<string, AssessmentQuestion>();
  for (const question of input.questions) {
    extractOptionIds(question);
    if (questionById.has(question.id)) {
      throw new InvalidScoringConfigurationError(
        `Duplicate question id "${question.id}" found in assessment.`
      );
    }
    questionById.set(question.id, question);
  }

  const answerKeyByQuestionId = new Map<string, QuestionAnswerKey>();
  for (const key of input.answerKeys) {
    if (!key || typeof key.questionId !== 'string' || key.questionId.trim().length === 0) {
      throw new InvalidScoringConfigurationError('Answer key must contain a valid questionId.');
    }
    if (answerKeyByQuestionId.has(key.questionId)) {
      throw new InvalidScoringConfigurationError(
        `Duplicate answer key for question "${key.questionId}".`
      );
    }
    if (!questionById.has(key.questionId)) {
      throw new InvalidScoringConfigurationError(
        `Answer key references unknown question "${key.questionId}".`
      );
    }
    answerKeyByQuestionId.set(key.questionId, key);
  }

  const responseByQuestionId = new Map<string, StudentResponse>();
  for (const response of input.responses) {
    validateResponseShape(response);
    if (responseByQuestionId.has(response.questionId)) {
      throw new InvalidResponseError(
        'DUPLICATE_RESPONSE',
        `Duplicate response supplied for question "${response.questionId}".`
      );
    }
    if (!questionById.has(response.questionId)) {
      throw new InvalidResponseError(
        'UNKNOWN_QUESTION',
        `Response references unknown question "${response.questionId}".`
      );
    }
    responseByQuestionId.set(response.questionId, response);
  }

  const questionEvaluations: QuestionEvaluation[] = [];
  const sectionAccumulators = new Map<string, SectionAccumulator>();

  let rawScoreScaled = 0;
  let maxScoreScaled = 0;
  let correctCount = 0;
  let incorrectCount = 0;
  let unansweredCount = 0;

  for (const question of input.questions) {
    const answerKey = answerKeyByQuestionId.get(question.id);
    if (!answerKey) {
      throw new InvalidScoringConfigurationError(
        `Missing answer key for question "${question.id}".`
      );
    }

    const evaluated = evaluateQuestionInternal(
      question,
      answerKey,
      responseByQuestionId.get(question.id),
      scaledConfig
    );

    questionEvaluations.push(evaluated.evaluation);
    rawScoreScaled += evaluated.marksAwardedScaled;
    maxScoreScaled += evaluated.maxMarksScaled;

    let sectionAcc = sectionAccumulators.get(question.section);
    if (!sectionAcc) {
      sectionAcc = {
        section: question.section,
        totalQuestions: 0,
        correctCount: 0,
        incorrectCount: 0,
        unansweredCount: 0,
        rawScoreScaled: 0,
        maxScoreScaled: 0,
      };
      sectionAccumulators.set(question.section, sectionAcc);
    }

    sectionAcc.totalQuestions += 1;
    sectionAcc.rawScoreScaled += evaluated.marksAwardedScaled;
    sectionAcc.maxScoreScaled += evaluated.maxMarksScaled;

    if (evaluated.evaluation.status === 'correct') {
      correctCount += 1;
      sectionAcc.correctCount += 1;
    } else if (evaluated.evaluation.status === 'incorrect') {
      incorrectCount += 1;
      sectionAcc.incorrectCount += 1;
    } else {
      unansweredCount += 1;
      sectionAcc.unansweredCount += 1;
    }
  }

  const totalScoreScaled = applyFloor(rawScoreScaled, scaledConfig.scoreFloorScaled);

  const sectionSummaries: SectionScoreSummary[] = Array.from(
    sectionAccumulators.values(),
    (sec) => {
      const flooredSectionScaled = applyFloor(sec.rawScoreScaled, scaledConfig.scoreFloorScaled);
      return {
        section: sec.section,
        totalQuestions: sec.totalQuestions,
        correctCount: sec.correctCount,
        incorrectCount: sec.incorrectCount,
        unansweredCount: sec.unansweredCount,
        rawScore: fromScaled(sec.rawScoreScaled),
        score: fromScaled(flooredSectionScaled),
        maxScore: fromScaled(sec.maxScoreScaled),
        percentage: computePercentage(flooredSectionScaled, sec.maxScoreScaled),
        accuracy: computeAccuracy(sec.correctCount, sec.incorrectCount),
      };
    }
  );

  return {
    totalQuestions: questionEvaluations.length,
    totalScore: fromScaled(totalScoreScaled),
    rawScore: fromScaled(rawScoreScaled),
    maxScore: fromScaled(maxScoreScaled),
    percentage: computePercentage(totalScoreScaled, maxScoreScaled),
    accuracy: computeAccuracy(correctCount, incorrectCount),
    correctCount,
    incorrectCount,
    unansweredCount,
    questionEvaluations,
    sectionSummaries,
  };
}
