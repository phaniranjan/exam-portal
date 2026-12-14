import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const CM_ID = '88888888-8888-8888-8888-888888880901';
const REV_ID = '88888888-8888-8888-8888-888888880902';

function makePrincipal(actorId: string, roles: readonly string[]) {
  return {
    id: actorId,
    displayName: actorId === CM_ID ? 'Content Manager One' : 'Independent Reviewer Two',
    email: actorId === CM_ID ? 'cm@example.org' : 'reviewer@example.org',
    accountType: 'staff' as const,
    accountStatus: 'active',
    roles,
  };
}

test.describe('Phase 4.1.2 Admin Ingestion Quality, Audit & Human-Review Lifecycle E2E', () => {
  test(
    'runs complete inline edit, blocking error retention vs resolution, four-eyes guardrails, quality reports, CSV export, mobile layout, and axe AA checks',
    { tag: '@smoke' },
    async ({ page }) => {
      let currentActorId = CM_ID;
      let currentRoles: readonly string[] = ['admin', 'content_manager', 'reviewer'];

      let draftBlocked = {
        id: 'draft-e2e-1',
        batchId: 'batch-e2e-1',
        sourceDocumentId: 'doc-e2e-1',
        ingestionJobId: 'job-e2e-1',
        extractionOrigin: 'AUTO_EXTRACTED' as const,
        sourcePage: 1,
        questionNumber: 1,
        pageImagePath: null,
        bbox: null,
        croppedDiagramPath: null,
        rawExtractionJson: { q: 1, suggested_correct_option: 'A' },
        questionText: 'Evaluate $\\frac{1}{2$',
        options: { A: '1/2', B: '1/3', C: '1/4', D: '1/5' },
        suggestedCorrectOption: 'A',
        suggestedMarks: 3,
        suggestedNegativeMarks: 0,
        suggestedExplanation: 'Half',
        passageText: null,
        languageCode: 'en',
        suggestedSubjectId: 'subj-1',
        suggestedSectionId: 'sec-1',
        suggestedTopicLabel: 'Arithmetic',
        suggestedDifficulty: 'easy',
        confidenceScore: 0.74,
        textFingerprint: 'fp-1',
        nearDuplicateCandidateIds: [],
        extractionFlags: ['INVALID_LATEX'],
        validationErrors: [
          {
            code: 'UNBALANCED_LATEX_BRACES',
            severity: 'error',
            field: 'question_text',
            message: "Unclosed '{' brace inside math mode.",
          },
        ],
        reviewStatus: 'PENDING',
        preparedBy: CM_ID,
        submittedBy: null as string | null,
        submittedAt: null as string | null,
        reviewedBy: null as string | null,
        approvedBy: null as string | null,
        answerKeyVerifiedBy: null as string | null,
        answerKeyVerifiedAt: null as string | null,
        validationReconciledAt: null as string | null,
        reviewNotes: null as string | null,
        reviewedAt: null as string | null,
        approvedAt: null as string | null,
        promotedQuestionId: null as string | null,
        promotedQuestionVersionId: null as string | null,
        createdAt: '2026-12-14T05:00:00.000Z',
        updatedAt: '2026-12-14T05:00:00.000Z',
      };

      const draftRejected = {
        ...draftBlocked,
        id: 'draft-e2e-2',
        questionNumber: 2,
        questionText: 'What is $3 + 4$?',
        extractionFlags: [] as string[],
        validationErrors: [] as unknown[],
        reviewStatus: 'REJECTED',
        reviewedBy: REV_ID,
        reviewNotes: 'Illegible option C in source PDF',
        confidenceScore: 0.91,
      };

      const auditEvents: Array<Record<string, unknown>> = [
        {
          eventId: 'crh:e2e-0',
          eventSource: 'content_review_history',
          action: 'AUTO_EXTRACTED',
          actorUserId: CM_ID,
          actorRole: 'system_worker',
          actorDisplayName: 'Content Manager One',
          targetType: 'extracted_question',
          targetId: draftBlocked.id,
          batchId: 'batch-e2e-1',
          batchName: 'AISSEE 2024 Official Batch',
          sourceDocumentId: 'doc-e2e-1',
          documentFilename: 'aissee_2024.pdf',
          examId: 'exam-1',
          examName: 'AISSEE',
          targetClass: 6,
          questionNumber: 1,
          sourcePage: 1,
          notes: 'Extracted asynchronously by worker.',
          metadata: {},
          createdAt: '2026-12-14T05:00:00.000Z',
        },
      ];

      await page.route('**/api/admin/taxonomy', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            principal: makePrincipal(currentActorId, currentRoles),
            exams: [
              {
                id: 'exam-1',
                slug: 'aissee',
                name: 'AISSEE',
                targetClasses: [6, 9],
                createdAt: '2026-12-10T00:00:00.000Z',
              },
            ],
            subjects: [
              {
                id: 'subj-1',
                examId: 'exam-1',
                targetClass: 6,
                slug: 'mathematics',
                name: 'Mathematics',
                displayOrder: 1,
                isActive: true,
                createdAt: '2026-12-10T00:00:00.000Z',
              },
            ],
            sections: [
              {
                id: 'sec-1',
                examId: 'exam-1',
                targetClass: 6,
                subjectId: 'subj-1',
                slug: 'mathematics',
                name: 'Mathematics',
                displayOrder: 1,
                defaultQuestionCount: 25,
                defaultMarksPerQuestion: 3,
                isActive: true,
                createdAt: '2026-12-10T00:00:00.000Z',
              },
            ],
          }),
        });
      });

      await page.route('**/api/admin/ingestion/batches', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            principal: makePrincipal(currentActorId, currentRoles),
            batches: [
              {
                id: 'batch-e2e-1',
                name: 'AISSEE 2024 Official Batch',
                description: null,
                totalDocuments: 1,
                status: 'COMPLETED',
                createdBy: CM_ID,
                cancelledBy: null,
                cancelledAt: null,
                createdAt: '2026-12-14T05:00:00.000Z',
                updatedAt: '2026-12-14T05:05:00.000Z',
                completedAt: '2026-12-14T05:05:00.000Z',
              },
            ],
            qualitySummary: {
              totalDrafts: 2,
              pendingCount: draftBlocked.reviewStatus === 'PROMOTED' ? 0 : 1,
              approvedCount: draftBlocked.reviewStatus === 'APPROVED' ? 1 : 0,
              promotedCount: draftBlocked.reviewStatus === 'PROMOTED' ? 1 : 0,
              lowConfidenceCount: 1,
              flagCounts: draftBlocked.extractionFlags.length ? { INVALID_LATEX: 1 } : {},
            },
          }),
        });
      });

      await page.route('**/api/admin/ingestion/drafts?**', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            principal: makePrincipal(currentActorId, currentRoles),
            qualitySummary: {
              totalDrafts: 2,
              pendingCount: 1,
              approvedCount: draftBlocked.reviewStatus === 'APPROVED' ? 1 : 0,
              promotedCount: draftBlocked.reviewStatus === 'PROMOTED' ? 1 : 0,
              lowConfidenceCount: 1,
              flagCounts: {},
            },
            items: [
              {
                draft: draftBlocked,
                lowConfidence: draftBlocked.confidenceScore < 0.85,
                signedPageImageUrl: null,
                signedDiagramUrl: null,
              },
              {
                draft: draftRejected,
                lowConfidence: false,
                signedPageImageUrl: null,
                signedDiagramUrl: null,
              },
            ],
          }),
        });
      });

      await page.route('**/api/admin/ingestion/quality-report/export**', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'text/csv; charset=utf-8',
          headers: {
            'Cache-Control': 'no-store',
            'Content-Disposition': 'attachment; filename="ingestion-quality-batch-2026-12-14.csv"',
          },
          body: 'record_type,scope,total_extracted_questions,human_verified_answer_keys\r\nSUMMARY,batch,2,0\r\n',
        });
      });

      await page.route('**/api/admin/ingestion/quality-report?**', async (route) => {
        const reqUrl = new URL(route.request().url());
        const scope = reqUrl.searchParams.get('scope') ?? 'batch';
        const isResolved = draftBlocked.validationErrors.length === 0;
        const isVerified = Boolean(draftBlocked.answerKeyVerifiedAt);

        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            principal: makePrincipal(currentActorId, currentRoles),
            scope,
            filters: {
              batchId: null,
              sourceDocumentId: null,
              examId: null,
              targetClass: null,
              from: null,
              to: null,
            },
            generatedAt: '2026-12-14T06:25:00.000Z',
            summary: {
              lineageStrategy: 'CHECKSUM_EXAM_CLASS_YEAR',
              lineageLimitationNote:
                'EXPLICIT_REPROCESS uploads sharing (sha256_checksum, exam_id, target_class, year) are deduplicated.',
              totalSourceDocuments: 1,
              deduplicatedDocumentCount: 1,
              supersededReprocessCount: 0,
              totalPagesProcessed: 10,
              totalExtractedQuestions: 2,
              questionsPerPage: 0.2,
              pagesWithZeroQuestionsCount: 0,
              blockingErrorCount: isResolved ? 0 : 1,
              draftsWithBlockingErrorsCount: isResolved ? 0 : 1,
              advisoryWarningCount: 0,
              flagCounts: isResolved ? {} : { INVALID_LATEX: 1 },
              validationCodeCounts: isResolved ? {} : { UNBALANCED_LATEX_BRACES: 1 },
              pdfKindDistribution: { DIGITAL: 0, SCANNED: 1, MIXED: 0, UNKNOWN: 0 },
              lowLegibilityPageCount: 0,
              lowLegibilityQuestionCount: 0,
              diagramReviewRequiredCount: 0,
              unknownTaxonomyCount: 0,
              withSuggestedAnswerCount: 2,
              missingAnswerKeyCount: 0,
              humanVerifiedAnswerKeyCount: isVerified ? 1 : 0,
              aiSuggestedAnswerEligibleCount: 2,
              answerKeyMismatchCount: 0,
              unresolvedAnswerKeyReviewCount: isVerified ? 0 : 1,
              duplicateMetricsStatus: 'CANDIDATES_ONLY',
              duplicateMetricsLimitationNote: 'Only candidate near-duplicate counts are available.',
              nearDuplicateCandidateCount: 0,
              confirmedDuplicateCount: null,
              falsePositiveDuplicateCount: null,
              duplicateRate: null,
              pendingCount: draftBlocked.reviewStatus === 'PENDING' ? 1 : 0,
              editedCount: draftBlocked.reviewStatus === 'EDITED' ? 1 : 0,
              inReviewCount: draftBlocked.reviewStatus === 'IN_REVIEW' ? 1 : 0,
              approvedCount: draftBlocked.reviewStatus === 'APPROVED' ? 1 : 0,
              rejectedCount: 1,
              promotedCount: draftBlocked.reviewStatus === 'PROMOTED' ? 1 : 0,
              fourEyesApprovedCount: isVerified ? 1 : 0,
              fourEyesCompletionRate: isVerified ? 0.5 : 0,
              draftsBlockedByValidationCount: isResolved ? 0 : 1,
              awaitingSecondReviewerCount: isResolved && !isVerified ? 1 : 0,
              averageReviewTurnaroundSeconds: isVerified ? 180 : null,
              medianReviewTurnaroundSeconds: isVerified ? 180 : null,
            },
            breakdowns: [
              {
                scopeKey: scope === 'exam' ? 'exam-1:6' : 'batch-e2e-1',
                label: scope === 'exam' ? 'AISSEE Class 6' : 'AISSEE 2024 Official Batch',
                batchId: scope === 'batch' ? 'batch-e2e-1' : null,
                sourceDocumentId: null,
                examId: 'exam-1',
                examName: 'AISSEE',
                targetClass: 6,
                reprocessRevision: null,
                documentCount: 1,
                totalPagesProcessed: 10,
                totalExtractedQuestions: 2,
                draftsWithBlockingErrorsCount: isResolved ? 0 : 1,
                humanVerifiedAnswerKeyCount: isVerified ? 1 : 0,
                approvedOrPromotedCount: isVerified ? 1 : 0,
                rejectedCount: 1,
              },
            ],
          }),
        });
      });

      await page.route('**/api/admin/ingestion/audit-history**', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            principal: makePrincipal(currentActorId, currentRoles),
            items: auditEvents,
            nextCursor: null,
            hasMore: false,
          }),
        });
      });

      await page.route('**/api/admin/ingestion/drafts/draft-e2e-1', async (route) => {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        expect(body.expectedUpdatedAt).toBe(draftBlocked.updatedAt);

        const newText =
          typeof body.questionText === 'string'
            ? body.questionText
            : draftBlocked.questionText;
        const stillBroken = newText.includes('$\\frac{1}{2$') && !newText.includes('$\\frac{1}{2}$');

        draftBlocked = {
          ...draftBlocked,
          questionText: newText,
          suggestedTopicLabel:
            typeof body.suggestedTopicLabel === 'string'
              ? body.suggestedTopicLabel
              : draftBlocked.suggestedTopicLabel,
          reviewStatus: 'EDITED',
          preparedBy: currentActorId,
          extractionFlags: stillBroken ? ['INVALID_LATEX'] : [],
          validationErrors: stillBroken
            ? [
                {
                  code: 'UNBALANCED_LATEX_BRACES',
                  severity: 'error',
                  field: 'question_text',
                  message: "Unclosed '{' brace inside math mode.",
                },
              ]
            : [],
          validationReconciledAt: '2026-12-14T06:15:00.000Z',
          updatedAt: stillBroken ? '2026-12-14T06:10:00.000Z' : '2026-12-14T06:15:00.000Z',
        };

        auditEvents.unshift({
          eventId: `crh:edit-${auditEvents.length}`,
          eventSource: 'content_review_history',
          action: 'EDITED',
          actorUserId: currentActorId,
          actorRole: 'content_manager',
          actorDisplayName: 'Content Manager One',
          targetType: 'extracted_question',
          targetId: draftBlocked.id,
          batchId: 'batch-e2e-1',
          batchName: 'AISSEE 2024 Official Batch',
          sourceDocumentId: 'doc-e2e-1',
          documentFilename: 'aissee_2024.pdf',
          examId: 'exam-1',
          examName: 'AISSEE',
          targetClass: 6,
          questionNumber: 1,
          sourcePage: 1,
          notes: stillBroken ? 'Edited topic only' : 'Fixed LaTeX brace',
          metadata: {},
          createdAt: draftBlocked.updatedAt,
        });

        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({ draft: draftBlocked }),
        });
      });

      await page.route('**/api/admin/ingestion/drafts/draft-e2e-1/review', async (route) => {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        const action = String(body.action);

        if (action === 'approve' && currentActorId === draftBlocked.preparedBy) {
          await route.fulfill({
            status: 403,
            contentType: 'application/json',
            body: JSON.stringify({
              error: 'Four-eyes verification forbids the uploader/editor from self-approving an extracted draft.',
            }),
          });
          return;
        }

        if (action === 'approve' && draftBlocked.validationErrors.length > 0) {
          await route.fulfill({
            status: 400,
            contentType: 'application/json',
            body: JSON.stringify({
              error:
                'Draft has blocking validation errors and cannot be approved or promoted until resolved: UNBALANCED_LATEX_BRACES',
            }),
          });
          return;
        }

        if (action === 'submit_for_review') {
          draftBlocked = {
            ...draftBlocked,
            reviewStatus: 'IN_REVIEW',
            submittedBy: currentActorId,
            submittedAt: '2026-12-14T06:16:00.000Z',
            updatedAt: '2026-12-14T06:16:00.000Z',
          };
        } else if (action === 'approve') {
          draftBlocked = {
            ...draftBlocked,
            reviewStatus: 'APPROVED',
            reviewedBy: currentActorId,
            approvedBy: currentActorId,
            answerKeyVerifiedBy: currentActorId,
            reviewedAt: '2026-12-14T06:18:00.000Z',
            approvedAt: '2026-12-14T06:18:00.000Z',
            answerKeyVerifiedAt: '2026-12-14T06:18:00.000Z',
            updatedAt: '2026-12-14T06:18:00.000Z',
          };
          auditEvents.unshift({
            eventId: 'crh:e2e-approved',
            eventSource: 'content_review_history',
            action: 'APPROVED',
            actorUserId: REV_ID,
            actorRole: 'reviewer',
            actorDisplayName: 'Independent Reviewer Two',
            targetType: 'extracted_question',
            targetId: draftBlocked.id,
            batchId: 'batch-e2e-1',
            batchName: 'AISSEE 2024 Official Batch',
            sourceDocumentId: 'doc-e2e-1',
            documentFilename: 'aissee_2024.pdf',
            examId: 'exam-1',
            examName: 'AISSEE',
            targetClass: 6,
            questionNumber: 1,
            sourcePage: 1,
            notes: 'Approved after fixing LaTeX',
            metadata: { answerKeyVerified: true },
            createdAt: '2026-12-14T06:18:00.000Z',
          });
        } else if (action === 'promote') {
          draftBlocked = {
            ...draftBlocked,
            reviewStatus: 'PROMOTED',
            promotedQuestionId: 'q-promoted-e2e',
            promotedQuestionVersionId: 'qv-promoted-e2e',
            updatedAt: '2026-12-14T06:20:00.000Z',
          };
          await route.fulfill({
            status: 201,
            contentType: 'application/json',
            headers: { 'Cache-Control': 'no-store' },
            body: JSON.stringify({
              version: { id: 'qv-promoted-e2e', lifecycleStatus: 'draft' },
            }),
          });
          return;
        }

        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({ draft: draftBlocked }),
        });
      });

      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto('/admin/ingestion');

      // 1. Verify blocking validation errors & unverified state render, and rejected draft cannot promote
      const blockedCard = page.getByRole('article', { name: 'Draft Q1 Page 1' });
      await expect(blockedCard).toBeVisible();
      await expect(blockedCard.getByText('Blocking Validation Errors (1)')).toBeVisible();
      await expect(blockedCard.getByText('UNBALANCED_LATEX_BRACES')).toBeVisible();

      const rejectedCard = page.getByRole('article', { name: 'Draft Q2 Page 1' });
      await expect(rejectedCard.getByRole('button', { name: 'Promote Draft to Bank' })).toHaveCount(0);
      await expect(blockedCard.getByRole('button', { name: 'Promote Draft to Bank' })).toHaveCount(0);

      // 2. Unrelated edit (topic only) must retain blocking errors
      await blockedCard.getByRole('button', { name: 'Edit Draft' }).click();
      await page.locator('#edit-topic-draft-e2e-1').fill('Fractions');
      await blockedCard.getByRole('button', { name: 'Save Edits' }).click();
      await expect(blockedCard.getByRole('button', { name: 'Edit Draft' })).toBeVisible();
      await expect(blockedCard.getByText('Blocking Validation Errors (1)')).toBeVisible();

      // 3. Same-user self-approval rejected (403 alert)
      await blockedCard.getByRole('button', { name: 'Approve (4-Eyes)' }).click();
      await expect(page.getByRole('alert').filter({ hasText: /four-eyes/i })).toBeVisible();
      await expect(blockedCard.getByRole('button', { name: 'Edit Draft' })).toBeEnabled();

      // 4. Fixing actual malformed LaTeX clears blocking errors cleanly
      await blockedCard.getByRole('button', { name: 'Edit Draft' }).click();
      await page.locator('#edit-stem-draft-e2e-1').fill('Evaluate $\\frac{1}{2}$');
      await blockedCard.getByRole('button', { name: 'Save Edits' }).click();
      await expect(blockedCard.getByRole('button', { name: 'Edit Draft' })).toBeVisible();
      await expect(blockedCard.getByText('Blocking Validation Errors (1)')).toHaveCount(0);

      // Submit for review -> switch actor to distinct reviewer -> Approve -> Promote
      await blockedCard.getByRole('button', { name: 'Submit for Review' }).click();
      await expect(blockedCard.getByText('IN_REVIEW')).toBeVisible();
      currentActorId = REV_ID;
      currentRoles = ['reviewer'];

      await expect(blockedCard.getByRole('button', { name: 'Approve (4-Eyes)' })).toBeEnabled();
      await blockedCard.getByRole('button', { name: 'Approve (4-Eyes)' }).click();
      await expect(blockedCard.getByText('Answer Key Human-Verified')).toBeVisible();

      await blockedCard.getByRole('button', { name: 'Promote Draft to Bank' }).click();
      await expect(page.getByRole('status')).toContainText('non-published draft version');

      // 5. Quality report scope switch + CSV download works
      await page.locator('#report-scope').selectOption('exam');
      await expect(page.getByText('AISSEE Class 6')).toBeVisible();

      const csvFetchStatus = await page.evaluate(async () => {
        const res = await fetch('/api/admin/ingestion/quality-report/export?scope=exam');
        const text = await res.text();
        return { status: res.status, hasHeader: text.includes('human_verified_answer_keys') };
      });
      expect(csvFetchStatus).toEqual({ status: 200, hasHeader: true });

      // 6. Axe WCAG AA audit on Desktop
      const desktopAxe = await new AxeBuilder({ page }).analyze();
      expect(desktopAxe.violations).toEqual([]);

      // 7. Mobile viewport responsive layout & Axe WCAG AA audit
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByRole('heading', { name: 'PDF Ingestion Pipeline' })).toBeVisible();
      const mobileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      );
      expect(mobileOverflow).toBe(true);

      const mobileAxe = await new AxeBuilder({ page }).analyze();
      expect(mobileAxe.violations).toEqual([]);
    }
  );
});
