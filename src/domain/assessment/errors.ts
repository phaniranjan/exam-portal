export type AssessmentScoringErrorCode =
  | 'INVALID_SCORING_CONFIGURATION'
  | 'DUPLICATE_RESPONSE'
  | 'UNKNOWN_QUESTION'
  | 'INVALID_OPTION_ID'
  | 'MALFORMED_RESPONSE';

export class AssessmentScoringError extends Error {
  readonly code: AssessmentScoringErrorCode;

  constructor(code: AssessmentScoringErrorCode, message: string) {
    super(message);
    this.name = 'AssessmentScoringError';
    this.code = code;
  }
}

export class InvalidScoringConfigurationError extends AssessmentScoringError {
  constructor(message: string) {
    super('INVALID_SCORING_CONFIGURATION', message);
    this.name = 'InvalidScoringConfigurationError';
  }
}

export class InvalidResponseError extends AssessmentScoringError {
  constructor(
    code: Extract<
      AssessmentScoringErrorCode,
      'DUPLICATE_RESPONSE' | 'UNKNOWN_QUESTION' | 'INVALID_OPTION_ID' | 'MALFORMED_RESPONSE'
    >,
    message: string
  ) {
    super(code, message);
    this.name = 'InvalidResponseError';
  }
}
