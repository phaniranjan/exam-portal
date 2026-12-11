import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';
import type {
  StudentActiveAttemptDto,
  StudentAvailableExamDto,
  StudentDashboardDto,
} from '@/src/application/dto/studentDashboard';
import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';

export interface DashboardStudentContext {
  readonly expiresAt: string;
  readonly student: StudentPrincipalDto;
}

export interface StudentDashboardPaperRecord {
  readonly id: string;
  readonly examId: string;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly title: string;
  readonly year: number;
  readonly targetClass: number;
  readonly durationMinutes: number;
  readonly totalMarks: number;
  readonly sections: readonly string[];
  readonly isPublished: boolean;
  readonly questionCount: number;
}

export interface StudentDashboardAttemptRecord {
  readonly id: string;
  readonly userId: string | null;
  readonly paperId: string;
  readonly status: string;
  readonly startedAt: string | null;
  readonly expiresAt: string | null;
  readonly responses: Readonly<Record<string, string>>;
  readonly lastSyncVersion: number;
}

export interface StudentDashboardRepository {
  listPublishedPapersWithExams(): Promise<readonly StudentDashboardPaperRecord[]>;
  listInProgressAttemptsForStudent(
    studentUserId: string
  ): Promise<readonly StudentDashboardAttemptRecord[]>;
}

/**
 * Determines whether a paper is published, backed by questions, and eligible
 * for the student's target class (Class 6, Class 9, or unassigned null).
 */
export function isPaperEligibleForStudent(
  paper: StudentDashboardPaperRecord,
  studentTargetClass: 6 | 9 | null
): boolean {
  if (!paper.isPublished || paper.questionCount <= 0) {
    return false;
  }
  if (studentTargetClass === null) {
    return true;
  }
  return paper.targetClass === studentTargetClass;
}

export class StudentDashboardService {
  constructor(
    private readonly repo: StudentDashboardRepository,
    private readonly nowProvider: () => string = () => new Date().toISOString()
  ) {}

  async getDashboard(context: DashboardStudentContext): Promise<StudentDashboardDto> {
    const { student } = context;

    if (student.accountType !== 'student' || !student.roles.includes('student')) {
      throw new StudentAuthForbiddenError('Student role assignment is required.');
    }
    if (student.accountStatus !== 'active') {
      throw new StudentAuthForbiddenError(
        `Student account is not active (status: "${student.accountStatus}").`
      );
    }

    const [papers, attempts] = await Promise.all([
      this.repo.listPublishedPapersWithExams(),
      this.repo.listInProgressAttemptsForStudent(student.id),
    ]);

    const nowIso = this.nowProvider();
    const nowMs = Date.parse(nowIso);

    const eligiblePapers = papers.filter((paper) =>
      isPaperEligibleForStudent(paper, student.targetClass)
    );
    const eligibleByPaperId = new Map(eligiblePapers.map((p) => [p.id, p]));

    let activeAttempt: StudentActiveAttemptDto | null = null;
    let expiredUnfinalizedCount = 0;

    const studentInProgress = attempts
      .filter((att) => att.userId === student.id && att.status === 'IN_PROGRESS')
      .sort((a, b) => Date.parse(b.startedAt ?? '') - Date.parse(a.startedAt ?? ''));

    for (const att of studentInProgress) {
      const matchedPaper = eligibleByPaperId.get(att.paperId);
      if (!matchedPaper) {
        continue;
      }

      const expiresMs = att.expiresAt ? Date.parse(att.expiresAt) : Number.NaN;
      if (!Number.isFinite(expiresMs) || nowMs >= expiresMs) {
        expiredUnfinalizedCount += 1;
        continue;
      }

      if (!activeAttempt && att.startedAt && att.expiresAt) {
        const remainingSeconds = Math.max(0, Math.floor((expiresMs - nowMs) / 1000));
        const answeredCount = Object.values(att.responses).filter(
          (val) => typeof val === 'string' && val.trim().length > 0
        ).length;

        activeAttempt = {
          attemptId: att.id,
          paperId: matchedPaper.id,
          paperTitle: matchedPaper.title,
          examName: matchedPaper.examName,
          targetClass: matchedPaper.targetClass,
          durationMinutes: matchedPaper.durationMinutes,
          status: 'IN_PROGRESS',
          startedAt: att.startedAt,
          expiresAt: att.expiresAt,
          remainingSeconds,
          answeredCount,
          lastSyncVersion: att.lastSyncVersion,
        };
      }
    }

    const availableExaminations: StudentAvailableExamDto[] = eligiblePapers.map((paper) => ({
      id: paper.id,
      examId: paper.examId,
      examSlug: paper.examSlug,
      examName: paper.examName,
      title: paper.title,
      year: paper.year,
      targetClass: paper.targetClass,
      durationMinutes: paper.durationMinutes,
      totalMarks: paper.totalMarks,
      sections: [...paper.sections],
      questionCount: paper.questionCount,
      hasActiveAttempt: activeAttempt?.paperId === paper.id,
    }));

    return {
      serverTime: nowIso,
      profile: {
        id: student.id,
        displayName: student.displayName,
        targetClass: student.targetClass,
        accountStatus: student.accountStatus,
        sessionStatus: 'active',
        sessionExpiresAt: context.expiresAt,
      },
      activeAttempt,
      availableExaminations,
      expiredUnfinalizedCount,
    };
  }
}
