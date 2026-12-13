import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { AdminHistoricalPaperService } from '@/src/application/services/adminHistoricalPaperService';
import {
  AdminConflictError,
  AdminForbiddenError,
  InvalidAdminInputError,
  InvalidLifecycleTransitionError,
  type AdminAuditLogInput,
  type AdminExamSummary,
  type AdminPrincipal,
  type HistoricalPaperQuestionProvenance,
  type HistoricalPaperRecord,
} from '@/src/domain/admin';

function makePrincipal(overrides: Partial<AdminPrincipal> = {}): AdminPrincipal {
  return {
    id: 'staff-cm-1',
    accountType: 'staff',
    accountStatus: 'active',
    displayName: 'Content Manager',
    email: 'cm@example.org',
    roles: ['content_manager'],
    ...overrides,
  };
}

describe('Phase 2.9 AdminHistoricalPaperService (TDD)', () => {
  const aisseeExam: AdminExamSummary = {
    id: 'exam-aissee',
    slug: 'aissee',
    name: 'AISSEE',
    targetClasses: [6],
    createdAt: '2026-12-01T00:00:00.000Z',
  };

  function createRepoStub() {
    const papers: HistoricalPaperRecord[] = [];
    const audits: AdminAuditLogInput[] = [];
    const linkedQuestions = new Map<string, HistoricalPaperQuestionProvenance[]>();

    return {
      papers,
      audits,
      repo: {
        findExamById: vi.fn(async (id: string) => (id === aisseeExam.id ? aisseeExam : null)),
        listHistoricalPapers: vi.fn(async () => [...papers]),
        findHistoricalPaperById: vi.fn(async (id: string) => papers.find((p) => p.id === id) ?? null),
        listPaperQuestionProvenance: vi.fn(
          async (paperId: string) => linkedQuestions.get(paperId) ?? []
        ),
        createHistoricalPaperWithAudit: vi.fn(async (input) => {
          const dup = papers.find(
            (p) =>
              p.lifecycleStatus !== 'archived' &&
              p.examId === input.examId &&
              p.targetClass === input.targetClass &&
              p.year === input.year &&
              (p.sessionLabel ?? '').toLowerCase() === (input.sessionLabel ?? '').toLowerCase() &&
              (p.paperSetCode ?? '').toLowerCase() === (input.paperSetCode ?? '').toLowerCase() &&
              p.languageCode === input.languageCode
          );
          if (dup) {
            throw new AdminConflictError('Duplicate historical paper metadata exists.');
          }
          const created: HistoricalPaperRecord = {
            id: `paper-${papers.length + 1}`,
            examId: input.examId,
            examSlug: aisseeExam.slug,
            examName: aisseeExam.name,
            targetClass: input.targetClass,
            title: input.title,
            year: input.year,
            sessionLabel: input.sessionLabel,
            paperSetCode: input.paperSetCode,
            languageCode: input.languageCode,
            officialSource: input.officialSource,
            officialSourceUrl: input.officialSourceUrl,
            provenanceNotes: input.provenanceNotes,
            sourceChecksumSha256: input.sourceChecksumSha256,
            originProvenanceType: 'OFFICIAL_ARCHIVE',
            paperOrigin: 'HISTORICAL_OFFICIAL',
            durationMinutes: input.durationMinutes,
            totalMarks: input.totalMarks,
            sections: input.sections,
            lifecycleStatus: 'draft',
            isPublished: false,
            preparedBy: input.actorUserId,
            reviewedBy: null,
            approvedBy: null,
            publishedBy: null,
            archivedBy: null,
            reviewNotes: null,
            submittedForReviewAt: null,
            approvedAt: null,
            publishedAt: null,
            archivedAt: null,
            createdAt: '2026-12-13T05:00:00.000Z',
            updatedAt: '2026-12-13T05:00:00.000Z',
            questionCount: 0,
          };
          papers.push(created);
          audits.push({
            actorUserId: input.actorUserId,
            actorRole: input.actorRole,
            action: 'HISTORICAL_PAPER_CREATED',
            targetType: 'test_paper',
            targetId: created.id,
            metadata: { year: created.year },
          });
          return created;
        }),
        updateHistoricalPaperWithAudit: vi.fn(async (input) => {
          const idx = papers.findIndex((p) => p.id === input.paperId);
          const curr = papers[idx]!;
          if (curr.updatedAt !== input.expectedUpdatedAt) {
            throw new AdminConflictError('Concurrent paper update conflict.');
          }
          const updated: HistoricalPaperRecord = {
            ...curr,
            title: input.title,
            officialSource: input.officialSource,
            provenanceNotes: input.provenanceNotes,
            updatedAt: '2026-12-13T05:05:00.000Z',
          };
          papers[idx] = updated;
          return updated;
        }),
        applyHistoricalPaperLifecycleTransitionWithAudit: vi.fn(async (transition) => {
          const idx = papers.findIndex((p) => p.id === transition.paperId);
          const curr = papers[idx]!;
          if (curr.lifecycleStatus !== transition.previousStatus) {
            throw new AdminConflictError('Concurrent lifecycle conflict.');
          }
          const updated: HistoricalPaperRecord = {
            ...curr,
            lifecycleStatus: transition.nextStatus,
            isPublished: transition.nextStatus === 'published',
            reviewedBy: transition.reviewedBy,
            approvedBy: transition.approvedBy,
            publishedBy: transition.publishedBy,
            archivedBy: transition.archivedBy,
            reviewNotes: transition.reviewNotes,
            submittedForReviewAt: transition.submittedForReviewAt,
            approvedAt: transition.approvedAt,
            publishedAt: transition.publishedAt,
            archivedAt: transition.archivedAt,
            updatedAt: '2026-12-13T05:10:00.000Z',
          };
          papers[idx] = updated;
          return updated;
        }),
        linkQuestionToHistoricalPaperWithAudit: vi.fn(async (input) => {
          const list = linkedQuestions.get(input.paperId) ?? [];
          const item: HistoricalPaperQuestionProvenance = {
            questionId: input.questionId,
            latestVersionId: 'qv-linked-1',
            questionNumber: input.questionNumber,
            sectionName: 'Mathematics',
            questionText: 'Historical linked question stem',
            originSource: 'MANUAL_AUTHORED',
            originYear: 2024,
            lifecycleStatus: 'draft',
            versionNumber: 1,
          };
          linkedQuestions.set(input.paperId, [...list, item]);
          return item;
        }),
      },
    };
  }

  it('validates exam/class, blocks duplicates & reviewer writes, and blocks published edits', async () => {
    const { repo } = createRepoStub();
    const service = new AdminHistoricalPaperService(repo, () => '2026-12-13T05:00:00.000Z');
    const cm = makePrincipal();

    // Unsupported Class 9 for AISSEE (only configured for Class 6 in fixture) fails
    await expect(
      service.createPaper(cm, {
        examId: aisseeExam.id,
        targetClass: 9,
        title: 'AISSEE 2024 Class 9',
        year: 2024,
        languageCode: 'en',
        officialSource: 'NTA',
        durationMinutes: 150,
        totalMarks: 400,
        sections: ['Mathematics'],
      })
    ).rejects.toThrow(InvalidAdminInputError);

    // Reviewer cannot create papers (403)
    await expect(
      service.createPaper(makePrincipal({ id: 'rev-1', roles: ['reviewer'] }), {
        examId: aisseeExam.id,
        targetClass: 6,
        title: 'AISSEE 2024 Class 6',
        year: 2024,
        languageCode: 'en',
        officialSource: 'NTA',
        durationMinutes: 150,
        totalMarks: 300,
        sections: ['Mathematics'],
      })
    ).rejects.toThrow(AdminForbiddenError);

    const created = await service.createPaper(cm, {
      examId: aisseeExam.id,
      targetClass: 6,
      title: 'AISSEE 2024 Official Paper - Class 6',
      year: 2024,
      sessionLabel: 'Annual',
      paperSetCode: 'Set A',
      languageCode: 'en',
      officialSource: 'NTA Official Archive',
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics', 'Intelligence'],
    });
    expect(created.lifecycleStatus).toBe('draft');
    expect(() => assertSafeStudentPayload(created)).not.toThrow();

    // Duplicate registration rejected with AdminConflictError
    await expect(
      service.createPaper(cm, {
        examId: aisseeExam.id,
        targetClass: 6,
        title: 'AISSEE 2024 Official Paper - Class 6 Duplicate',
        year: 2024,
        sessionLabel: 'annual',
        paperSetCode: 'set a',
        languageCode: 'en',
        officialSource: 'NTA Official Archive',
        durationMinutes: 150,
        totalMarks: 300,
        sections: ['Mathematics'],
      })
    ).rejects.toThrow(AdminConflictError);

    // Submit -> Approve -> Publish -> Block subsequent metadata mutation
    await service.transitionPaperLifecycle(cm, {
      paperId: created.id,
      expectedStatus: 'draft',
      action: 'submit_for_review',
    });
    const rev = makePrincipal({ id: 'rev-1', roles: ['reviewer'] });
    await service.transitionPaperLifecycle(rev, {
      paperId: created.id,
      expectedStatus: 'in_review',
      action: 'approve',
      reviewNotes: 'Looks accurate',
    });
    const published = await service.transitionPaperLifecycle(rev, {
      paperId: created.id,
      expectedStatus: 'approved',
      action: 'publish',
    });
    expect(published.isPublished).toBe(true);

    await expect(
      service.updatePaper(cm, {
        paperId: created.id,
        expectedUpdatedAt: published.updatedAt,
        examId: aisseeExam.id,
        targetClass: 6,
        title: 'Mutated published title',
        year: 2024,
        languageCode: 'en',
        officialSource: 'NTA',
        durationMinutes: 150,
        totalMarks: 300,
        sections: ['Mathematics'],
      })
    ).rejects.toThrow(InvalidLifecycleTransitionError);
  });

  it('supports draft paper editing, question-to-paper provenance linking, and safe student-key-free detail DTOs', async () => {
    const { repo } = createRepoStub();
    const service = new AdminHistoricalPaperService(repo, () => '2026-12-13T05:00:00.000Z');
    const cm = makePrincipal();

    const paper = await service.createPaper(cm, {
      examId: aisseeExam.id,
      targetClass: 6,
      title: 'AISSEE 2022 Class 6',
      year: 2022,
      languageCode: 'en',
      officialSource: 'NTA Official Archive',
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics'],
    });

    const updated = await service.updatePaper(cm, {
      paperId: paper.id,
      expectedUpdatedAt: paper.updatedAt,
      examId: aisseeExam.id,
      targetClass: 6,
      title: 'AISSEE 2022 Class 6 (Verified Title)',
      year: 2022,
      languageCode: 'en',
      officialSource: 'NTA Official Archive',
      provenanceNotes: 'Checked booklet scan #2',
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics'],
    });
    expect(updated.title).toContain('Verified Title');

    const linked = await service.linkQuestionToPaper(cm, {
      paperId: paper.id,
      questionId: 'q-100',
      questionNumber: 1,
    });
    expect(linked.questionNumber).toBe(1);

    const detail = await service.getPaperDetail(
      makePrincipal({ id: 'rev-1', roles: ['reviewer'] }),
      paper.id
    );
    expect(detail.questions).toHaveLength(1);
    expect(() => assertSafeStudentPayload(detail)).not.toThrow();
  });

  it('delegates historical paper filtering and pagination to repository queryHistoricalPapers when available', async () => {
    const { repo } = createRepoStub();
    const paginatedResult = {
      items: [],
      pagination: {
        page: 2,
        pageSize: 10,
        totalItems: 14,
        totalPages: 2,
        hasNextPage: false,
        hasPreviousPage: true,
      },
    };
    const queryHistoricalPapers = vi.fn(async () => paginatedResult);
    const service = new AdminHistoricalPaperService(
      {
        ...repo,
        queryHistoricalPapers,
      },
      () => '2026-12-13T05:00:00.000Z'
    );

    const listed = await service.listPapers(makePrincipal(), {
      examId: ' exam-aissee ',
      targetClass: 6,
      year: 2024,
      languageCode: 'en',
      lifecycleStatus: 'published',
      searchQuery: '  AISSEE  ',
      page: 2,
      pageSize: 10,
    });

    expect(queryHistoricalPapers).toHaveBeenCalledTimes(1);
    expect(queryHistoricalPapers).toHaveBeenCalledWith({
      examId: 'exam-aissee',
      targetClass: 6,
      year: 2024,
      languageCode: 'en',
      lifecycleStatus: 'published',
      searchQuery: 'AISSEE',
      page: 2,
      pageSize: 10,
    });
    expect(repo.listHistoricalPapers).not.toHaveBeenCalled();
    expect(listed.pagination).toEqual(paginatedResult.pagination);
  });
});
