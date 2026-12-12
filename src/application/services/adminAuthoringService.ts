import type {
  AdminPrincipalDto,
  AdminQuestionAnswerKeyDto,
  AdminQuestionDetailDto,
  AdminQuestionVersionDetailDto,
} from '@/src/application/dto/admin';
import {
  AdminNotFoundError,
  assertQuestionVersionEditableForNewRevision,
  assertStaffCapability,
  computeNextQuestionVersionNumber,
  InvalidAdminInputError,
  pickPrimaryStaffRole,
  validateAndNormalizeQuestionContent,
  type AdminExamSectionSummary,
  type AdminExamSummary,
  type AdminPrincipal,
  type AdminSubjectSummary,
  type AuthorQuestionInput,
  type NormalizedAuthorQuestionContent,
  type QuestionVersionRecord,
} from '@/src/domain/admin';

export interface StoredQuestionVersionWithKey {
  readonly version: QuestionVersionRecord;
  readonly answerKey: AdminQuestionAnswerKeyDto;
}

export interface CreateQuestionPersistenceInput extends NormalizedAuthorQuestionContent {
  readonly actorUserId: string;
  readonly actorRole: 'admin' | 'content_manager';
}

export interface CreateQuestionVersionPersistenceInput extends NormalizedAuthorQuestionContent {
  readonly actorUserId: string;
  readonly actorRole: 'admin' | 'content_manager';
  readonly questionId: string;
  readonly baseVersionId: string;
  readonly expectedLatestVersionNumber?: number;
}

export interface AdminAuthoringRepository {
  findExamById(examId: string): Promise<AdminExamSummary | null>;
  findSubjectById(subjectId: string): Promise<AdminSubjectSummary | null>;
  findExamSectionById(sectionId: string): Promise<AdminExamSectionSummary | null>;
  createQuestionWithAnswerKeyAndAudit(
    input: CreateQuestionPersistenceInput
  ): Promise<StoredQuestionVersionWithKey>;
  getQuestionAuthoringHistory(
    questionId: string
  ): Promise<readonly StoredQuestionVersionWithKey[]>;
  createQuestionVersionWithAnswerKeyAndAudit(
    input: CreateQuestionVersionPersistenceInput
  ): Promise<StoredQuestionVersionWithKey>;
}

function toPrincipalDto(principal: AdminPrincipal): AdminPrincipalDto {
  return {
    id: principal.id,
    displayName: principal.displayName,
    email: principal.email,
    accountType: 'staff',
    accountStatus: principal.accountStatus,
    roles: principal.roles,
  };
}

export interface CreateNewQuestionVersionCommand extends AuthorQuestionInput {
  readonly questionId: string;
  readonly baseVersionId: string;
  readonly expectedLatestVersionNumber?: number;
}

export class AdminAuthoringService {
  constructor(private readonly repo: AdminAuthoringRepository) {}

  private async assertValidTaxonomy(
    normalized: NormalizedAuthorQuestionContent
  ): Promise<void> {
    const [exam, subject, section] = await Promise.all([
      this.repo.findExamById(normalized.examId),
      this.repo.findSubjectById(normalized.subjectId),
      this.repo.findExamSectionById(normalized.sectionId),
    ]);

    if (!exam) {
      throw new InvalidAdminInputError('Selected exam was not found.');
    }
    if (!exam.targetClasses.includes(normalized.targetClass)) {
      throw new InvalidAdminInputError(
        `Exam "${exam.name}" does not support Class ${normalized.targetClass}.`
      );
    }

    if (!subject) {
      throw new InvalidAdminInputError('Selected subject was not found.');
    }
    if (subject.examId !== normalized.examId || subject.targetClass !== normalized.targetClass) {
      throw new InvalidAdminInputError(
        'Selected subject does not match the chosen examId and targetClass.'
      );
    }

    if (!section) {
      throw new InvalidAdminInputError('Selected section was not found.');
    }
    if (section.examId !== normalized.examId || section.targetClass !== normalized.targetClass) {
      throw new InvalidAdminInputError(
        'Selected section does not match the chosen examId and targetClass.'
      );
    }
    if (section.subjectId && section.subjectId !== normalized.subjectId) {
      throw new InvalidAdminInputError(
        'Selected section belongs to a different subject than the one chosen.'
      );
    }
  }

  async createQuestion(
    principal: AdminPrincipal,
    input: AuthorQuestionInput
  ): Promise<AdminQuestionVersionDetailDto> {
    assertStaffCapability(principal, 'author_questions');
    const normalized = validateAndNormalizeQuestionContent(input);
    await this.assertValidTaxonomy(normalized);

    const role = pickPrimaryStaffRole(principal, 'author_questions');
    const actorRole: 'admin' | 'content_manager' =
      role === 'admin' ? 'admin' : 'content_manager';

    return this.repo.createQuestionWithAnswerKeyAndAudit({
      ...normalized,
      actorUserId: principal.id,
      actorRole,
    });
  }

  async getQuestionDetail(
    principal: AdminPrincipal,
    questionId: string
  ): Promise<AdminQuestionDetailDto> {
    assertStaffCapability(principal, 'view_admin_portal');
    const normalizedQuestionId = questionId?.trim() ?? '';
    if (!normalizedQuestionId) {
      throw new InvalidAdminInputError('questionId is required.');
    }

    const history = await this.repo.getQuestionAuthoringHistory(normalizedQuestionId);
    if (history.length === 0) {
      throw new AdminNotFoundError(`Question "${normalizedQuestionId}" was not found.`);
    }

    return {
      principal: toPrincipalDto(principal),
      questionId: normalizedQuestionId,
      versions: history,
    };
  }

  async createNewVersion(
    principal: AdminPrincipal,
    input: CreateNewQuestionVersionCommand
  ): Promise<AdminQuestionVersionDetailDto> {
    assertStaffCapability(principal, 'author_questions');
    const questionId = input.questionId?.trim() ?? '';
    const baseVersionId = input.baseVersionId?.trim() ?? '';
    if (!questionId) throw new InvalidAdminInputError('questionId is required.');
    if (!baseVersionId) throw new InvalidAdminInputError('baseVersionId is required.');

    if (
      input.expectedLatestVersionNumber !== undefined &&
      (!Number.isInteger(input.expectedLatestVersionNumber) ||
        input.expectedLatestVersionNumber < 1)
    ) {
      throw new InvalidAdminInputError(
        'expectedLatestVersionNumber must be a positive integer.'
      );
    }

    const normalized = validateAndNormalizeQuestionContent(input);
    await this.assertValidTaxonomy(normalized);

    const history = await this.repo.getQuestionAuthoringHistory(questionId);
    if (history.length === 0) {
      throw new AdminNotFoundError(`Question "${questionId}" was not found.`);
    }

    const baseEntry = history.find((entry) => entry.version.id === baseVersionId);
    if (!baseEntry) {
      throw new AdminNotFoundError(
        `Base question version "${baseVersionId}" does not belong to question "${questionId}".`
      );
    }

    assertQuestionVersionEditableForNewRevision(baseEntry.version);
    computeNextQuestionVersionNumber(
      history.map((h) => h.version),
      input.expectedLatestVersionNumber
    );

    const role = pickPrimaryStaffRole(principal, 'author_questions');
    const actorRole: 'admin' | 'content_manager' =
      role === 'admin' ? 'admin' : 'content_manager';

    return this.repo.createQuestionVersionWithAnswerKeyAndAudit({
      ...normalized,
      questionId,
      baseVersionId,
      expectedLatestVersionNumber: input.expectedLatestVersionNumber,
      actorUserId: principal.id,
      actorRole,
    });
  }
}
