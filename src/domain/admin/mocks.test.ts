import { describe, expect, it } from 'vitest';
import {
  FourEyesViolationError,
  InvalidAdminInputError,
  type AdminPrincipal,
} from '@/src/domain/admin';
import {
  filterEligibleMockCandidates,
  resolveOptionDisplayLabel,
  selectQuestionsForMockBlueprint,
  transitionGeneratedMockLifecycle,
  validateAndNormalizeMockBlueprintInput,
  type MockCandidateQuestion,
} from '@/src/domain/admin/mocks';

function makeCandidate(
  overrides: Partial<MockCandidateQuestion> & { questionId: string }
): MockCandidateQuestion {
  return {
    questionVersionId: `qv-${overrides.questionId}`,
    versionNumber: 1,
    examId: 'exam-aissee',
    targetClass: 6,
    subjectId: 'subj-math',
    sectionId: 'sec-math',
    sectionName: 'Mathematics',
    topicLabel: 'Fractions',
    difficulty: 'easy',
    lifecycleStatus: 'published',
    isMockEligible: true,
    hasApprovedCurrentAnswerKey: true,
    questionText: `Question ${overrides.questionId}`,
    options: { A: '1', B: '2', C: '3', D: '4' },
    ...overrides,
  };
}

describe('Phase 3.1 Mock Generation Domain Engine', () => {
  it('validates exam/class, sections, topics, difficulty, and marks without hardcoded AISSEE assumptions', () => {
    const normalized = validateAndNormalizeMockBlueprintInput(
      {
        examId: 'exam-jnvst',
        targetClass: 6,
        title: 'JNVST Pattern Blueprint',
        totalQuestions: 4,
        durationMinutes: 60,
        marksPerQuestion: 2,
        negativeMarksPerQuestion: 0.5,
        negativeMarkingEnabled: true,
        sectionsConfig: [
          {
            sectionName: 'Mental Ability',
            questionCount: 2,
            topicDistribution: [{ topicLabel: 'Mirror Image', questionCount: 1 }],
          },
          {
            sectionName: 'Arithmetic',
            questionCount: 2,
            marksPerQuestion: 3,
          },
        ],
        difficultyDistribution: { easy: 2, medium: 1, difficult: 1 },
      },
      [6]
    );
    expect(normalized.totalMarks).toBe(10); // 2*2 + 2*3
    expect(normalized.negativeMarksPerQuestion).toBe(0.5);

    expect(() =>
      validateAndNormalizeMockBlueprintInput(
        {
          examId: 'exam-jnvst',
          targetClass: 9,
          title: 'Bad Class',
          totalQuestions: 2,
          durationMinutes: 15,
          marksPerQuestion: 1,
          sectionsConfig: [{ sectionName: 'Math', questionCount: 2 }],
          difficultyDistribution: { easy: 2, medium: 0, difficult: 0 },
        },
        [6]
      )
    ).toThrow(InvalidAdminInputError);
  });

  it('excludes draft/approved/ineligible/cross-pool questions, blocks duplicate logical question_ids, prefers fresh questions, and fails closed on shortfalls', () => {
    const blueprint = validateAndNormalizeMockBlueprintInput(
      {
        examId: 'exam-aissee',
        targetClass: 6,
        title: 'AISSEE Math & GK',
        totalQuestions: 3,
        durationMinutes: 30,
        marksPerQuestion: 3,
        sectionsConfig: [
          {
            sectionName: 'Mathematics',
            questionCount: 2,
            topicDistribution: [{ topicLabel: 'Fractions', questionCount: 1 }],
          },
          {
            sectionName: 'General Knowledge',
            questionCount: 1,
          },
        ],
        difficultyDistribution: { easy: 1, medium: 1, difficult: 1 },
      },
      [6, 9]
    );

    const candidates: MockCandidateQuestion[] = [
      // Draft, approved (not published), ineligible, missing key, wrong exam/class -> all excluded!
      makeCandidate({ questionId: 'q-draft', lifecycleStatus: 'draft' }),
      makeCandidate({ questionId: 'q-approved', lifecycleStatus: 'approved' }),
      makeCandidate({ questionId: 'q-ineligible', isMockEligible: false }),
      makeCandidate({ questionId: 'q-nokey', hasApprovedCurrentAnswerKey: false }),
      makeCandidate({ questionId: 'q-wrong-exam', examId: 'exam-jnvst' }),
      makeCandidate({ questionId: 'q-wrong-class', targetClass: 9 }),
      // Multiple versions of q1 -> only 1 version eligible
      makeCandidate({
        questionId: 'q1',
        questionVersionId: 'qv-q1-v1',
        versionNumber: 1,
        topicLabel: 'Fractions',
        difficulty: 'easy',
      }),
      makeCandidate({
        questionId: 'q1',
        questionVersionId: 'qv-q1-v2',
        versionNumber: 2,
        topicLabel: 'Fractions',
        difficulty: 'easy',
      }),
      // q2 seen recently vs q2b fresh in same bucket -> q2b preferred!
      makeCandidate({
        questionId: 'q2-recent',
        topicLabel: 'Decimals',
        difficulty: 'medium',
      }),
      makeCandidate({
        questionId: 'q2-fresh',
        topicLabel: 'Decimals',
        difficulty: 'medium',
      }),
      // GK difficult
      makeCandidate({
        questionId: 'q3-gk',
        sectionId: 'sec-gk',
        sectionName: 'General Knowledge',
        topicLabel: 'History',
        difficulty: 'difficult',
      }),
    ];

    const eligible = filterEligibleMockCandidates(candidates, blueprint);
    expect(eligible.map((c) => c.questionId).sort()).toEqual([
      'q1',
      'q2-fresh',
      'q2-recent',
      'q3-gk',
    ]);
    expect(eligible.find((c) => c.questionId === 'q1')?.questionVersionId).toBe('qv-q1-v2');

    const ok = selectQuestionsForMockBlueprint({
      blueprint,
      candidates,
      recentQuestionIds: new Set(['q2-recent']),
      seed: 'seed-mock-1',
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.selectedQuestionCount).toBe(3);
      expect(ok.selectedQuestions.map((q) => q.questionId)).toContain('q2-fresh');
      expect(ok.selectedQuestions.map((q) => q.questionId)).not.toContain('q2-recent');
      expect(ok.reusedRecentCount).toBe(0);
    }

    // Strict recency exclusion blocking q3-gk fails closed with diagnostics
    const strictBlueprint = { ...blueprint, strictRecencyExclusion: true };
    const shortfall = selectQuestionsForMockBlueprint({
      blueprint: strictBlueprint,
      candidates,
      recentQuestionIds: new Set(['q3-gk']),
      seed: 'seed-mock-shortfall',
    });
    expect(shortfall.ok).toBe(false);
    if (!shortfall.ok) {
      expect(shortfall.diagnostics.requestedQuestionCount).toBe(3);
      expect(shortfall.diagnostics.selectedQuestionCount).toBe(2);
      expect(shortfall.diagnostics.missingByDifficulty.some((d) => d.bucket === 'difficult')).toBe(
        true
      );
      expect(shortfall.diagnostics.unsatisfiedConstraints.length).toBeGreaterThan(0);
    }
  });

  it('enforces four-eyes approval on generated mocks and maps canonical option IDs to display letters', () => {
    const cm: AdminPrincipal = {
      id: 'staff-cm-1',
      accountType: 'staff',
      accountStatus: 'active',
      displayName: 'CM',
      email: 'cm@example.org',
      roles: ['admin', 'content_manager'],
    };
    const rev: AdminPrincipal = {
      id: 'staff-rev-1',
      accountType: 'staff',
      accountStatus: 'active',
      displayName: 'Rev',
      email: 'rev@example.org',
      roles: ['reviewer'],
    };

    expect(() =>
      transitionGeneratedMockLifecycle({
        paper: {
          id: 'mock-1',
          lifecycleStatus: 'in_review',
          preparedBy: cm.id,
          questionCount: 10,
        },
        action: 'approve',
        actor: cm,
      })
    ).toThrow(FourEyesViolationError);

    const approved = transitionGeneratedMockLifecycle({
      paper: {
        id: 'mock-1',
        lifecycleStatus: 'in_review',
        preparedBy: cm.id,
        questionCount: 10,
      },
      action: 'approve',
      actor: rev,
    });
    expect(approved.nextStatus).toBe('approved');

    // Canonical option 'C' rendered at slot index 0 -> display label 'A'
    expect(resolveOptionDisplayLabel('C', ['C', 'A', 'D', 'B'])).toBe('A');
    expect(resolveOptionDisplayLabel('B', ['C', 'A', 'D', 'B'])).toBe('D');
  });
});
