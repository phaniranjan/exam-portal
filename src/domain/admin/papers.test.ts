import { describe, expect, it } from 'vitest';
import {
  AdminForbiddenError,
  assertStaffCapability,
  filterAndPaginateHistoricalPapers,
  FourEyesViolationError,
  InvalidAdminInputError,
  InvalidLifecycleTransitionError,
  transitionHistoricalPaperLifecycle,
  validateAndNormalizeHistoricalPaperInput,
  type AdminPrincipal,
  type HistoricalPaperRecord,
} from '@/src/domain/admin';

function makeStaff(roles: AdminPrincipal['roles'], id = 'staff-1'): AdminPrincipal {
  return {
    id,
    accountType: 'staff',
    accountStatus: 'active',
    displayName: 'Staff User',
    email: 'staff@example.org',
    roles,
  };
}

function makePaper(overrides: Partial<HistoricalPaperRecord> = {}): HistoricalPaperRecord {
  return {
    id: 'paper-1',
    examId: 'exam-aissee',
    examSlug: 'aissee',
    examName: 'AISSEE',
    targetClass: 6,
    title: 'AISSEE 2024 Official Paper - Class 6',
    year: 2024,
    sessionLabel: 'Annual',
    paperSetCode: 'Set A',
    languageCode: 'en',
    officialSource: 'NTA AISSEE Official',
    officialSourceUrl: 'https://exams.nta.ac.in/AISSEE/',
    provenanceNotes: 'Verified against official NTA archive booklet.',
    sourceChecksumSha256: null,
    originProvenanceType: 'OFFICIAL_ARCHIVE',
    paperOrigin: 'HISTORICAL_OFFICIAL',
    durationMinutes: 150,
    totalMarks: 300,
    sections: ['Mathematics', 'Intelligence', 'Language', 'General Knowledge'],
    lifecycleStatus: 'draft',
    isPublished: false,
    preparedBy: 'staff-cm-1',
    reviewedBy: null,
    approvedBy: null,
    publishedBy: null,
    archivedBy: null,
    reviewNotes: null,
    submittedForReviewAt: null,
    approvedAt: null,
    publishedAt: null,
    archivedAt: null,
    createdAt: '2026-12-13T00:00:00.000Z',
    updatedAt: '2026-12-13T00:00:00.000Z',
    questionCount: 0,
    ...overrides,
  };
}

describe('Phase 2.9 Historical Paper Management Domain (TDD)', () => {
  it('enforces historical paper RBAC matrix across manage, review, publish, and archive capabilities', () => {
    const admin = makeStaff(['admin'], 'adm-1');
    const cm = makeStaff(['content_manager'], 'cm-1');
    const reviewer = makeStaff(['reviewer'], 'rev-1');

    expect(() => assertStaffCapability(admin, 'manage_historical_papers')).not.toThrow();
    expect(() => assertStaffCapability(cm, 'manage_historical_papers')).not.toThrow();
    expect(() => assertStaffCapability(reviewer, 'manage_historical_papers')).toThrow(
      AdminForbiddenError
    );

    expect(() =>
      assertStaffCapability(reviewer, 'review_historical_paper_decision')
    ).not.toThrow();
    expect(() => assertStaffCapability(cm, 'review_historical_paper_decision')).toThrow(
      AdminForbiddenError
    );

    expect(() => assertStaffCapability(admin, 'archive_historical_paper')).not.toThrow();
    expect(() => assertStaffCapability(cm, 'archive_historical_paper')).toThrow(
      AdminForbiddenError
    );
    expect(() => assertStaffCapability(reviewer, 'archive_historical_paper')).toThrow(
      AdminForbiddenError
    );
  });

  it('validates historical paper metadata, URLs, language codes, checksum format, and sections', () => {
    const normalized = validateAndNormalizeHistoricalPaperInput({
      examId: 'exam-aissee',
      targetClass: 6,
      title: '  AISSEE 2023 Class 6 Booklet  ',
      year: 2023,
      sessionLabel: '  Main  ',
      paperSetCode: '  Set B  ',
      languageCode: 'en',
      officialSource: '  NTA Official Portal  ',
      officialSourceUrl: 'https://exams.nta.ac.in/aissee-2023.pdf',
      provenanceNotes: '  Scanned reference  ',
      durationMinutes: 150,
      totalMarks: 300,
      sections: [' Mathematics ', 'Intelligence', 'Mathematics'],
    });

    expect(normalized.title).toBe('AISSEE 2023 Class 6 Booklet');
    expect(normalized.sessionLabel).toBe('Main');
    expect(normalized.paperSetCode).toBe('Set B');
    expect(normalized.sections).toEqual(['Mathematics', 'Intelligence']);

    expect(() =>
      validateAndNormalizeHistoricalPaperInput({
        examId: 'exam-aissee',
        targetClass: 6,
        title: 'AISSEE 2023 Class 6 Booklet',
        year: 2023,
        languageCode: 'en',
        officialSourceUrl: 'javascript:alert(1)',
        durationMinutes: 150,
        totalMarks: 300,
        sections: ['Mathematics'],
      })
    ).toThrow(InvalidAdminInputError);

    expect(() =>
      validateAndNormalizeHistoricalPaperInput({
        examId: 'exam-aissee',
        targetClass: 6,
        title: 'AISSEE 2023 Class 6 Booklet',
        year: 2023,
        languageCode: 'fr',
        durationMinutes: 150,
        totalMarks: 300,
        sections: ['Mathematics'],
      })
    ).toThrow(InvalidAdminInputError);
  });

  it('enforces draft -> in_review -> approved -> published -> archived transitions, required metadata, and four-eyes', () => {
    const cm = makeStaff(['content_manager'], 'staff-cm-1');
    const reviewer = makeStaff(['reviewer'], 'staff-rev-1');
    const admin = makeStaff(['admin'], 'staff-adm-1');
    const now = '2026-12-13T05:00:00.000Z';

    // Cannot submit for review without officialSource
    expect(() =>
      transitionHistoricalPaperLifecycle({
        paper: makePaper({ officialSource: null }),
        action: 'submit_for_review',
        actor: cm,
        nowIso: now,
      })
    ).toThrow(InvalidAdminInputError);

    // Cannot skip straight from draft -> published
    expect(() =>
      transitionHistoricalPaperLifecycle({
        paper: makePaper(),
        action: 'publish',
        actor: admin,
        nowIso: now,
      })
    ).toThrow(InvalidLifecycleTransitionError);

    // Self-approval blocked by four-eyes
    const inReview = makePaper({ lifecycleStatus: 'in_review', preparedBy: 'staff-cm-1' });
    expect(() =>
      transitionHistoricalPaperLifecycle({
        paper: inReview,
        action: 'approve',
        actor: makeStaff(['reviewer'], 'staff-cm-1'),
        nowIso: now,
      })
    ).toThrow(FourEyesViolationError);

    // Rejection requires notes
    expect(() =>
      transitionHistoricalPaperLifecycle({
        paper: inReview,
        action: 'reject',
        actor: reviewer,
        reviewNotes: '   ',
        nowIso: now,
      })
    ).toThrow(InvalidAdminInputError);

    const approved = transitionHistoricalPaperLifecycle({
      paper: inReview,
      action: 'approve',
      actor: reviewer,
      reviewNotes: 'Metadata verified against booklet',
      nowIso: now,
    });
    expect(approved.nextStatus).toBe('approved');
    expect(approved.approvedBy).toBe('staff-rev-1');

    const published = transitionHistoricalPaperLifecycle({
      paper: makePaper({
        lifecycleStatus: 'approved',
        approvedBy: 'staff-rev-1',
        approvedAt: now,
      }),
      action: 'publish',
      actor: reviewer,
      nowIso: now,
    });
    expect(published.nextStatus).toBe('published');

    // Only admin can archive published paper, and archived is terminal
    expect(() =>
      transitionHistoricalPaperLifecycle({
        paper: makePaper({ lifecycleStatus: 'published', isPublished: true }),
        action: 'archive',
        actor: reviewer,
        nowIso: now,
      })
    ).toThrow(AdminForbiddenError);

    const archived = transitionHistoricalPaperLifecycle({
      paper: makePaper({ lifecycleStatus: 'published', isPublished: true }),
      action: 'archive',
      actor: admin,
      reviewNotes: 'Superseded by corrected edition metadata',
      nowIso: now,
    });
    expect(archived.nextStatus).toBe('archived');

    expect(() =>
      transitionHistoricalPaperLifecycle({
        paper: makePaper({ lifecycleStatus: 'archived' }),
        action: 'return_to_draft',
        actor: admin,
        nowIso: now,
      })
    ).toThrow(InvalidLifecycleTransitionError);
  });

  it('filters and paginates historical papers cleanly', () => {
    const records = [
      makePaper({ id: 'p-1', year: 2024, languageCode: 'en', lifecycleStatus: 'published' }),
      makePaper({ id: 'p-2', year: 2023, languageCode: 'hi', lifecycleStatus: 'draft' }),
    ];

    const filtered = filterAndPaginateHistoricalPapers(records, {
      year: 2023,
      languageCode: 'hi',
      lifecycleStatus: 'draft',
    });
    expect(filtered.items.map((p) => p.id)).toEqual(['p-2']);
  });
});
