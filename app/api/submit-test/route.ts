import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  assertBodyUserIdMatchesActor,
  assertSameOriginForCookieMutation,
  authenticateRequest,
  readBoundedJsonBody,
} from '@/lib/authServer';
import { isDemoFallbackAllowed } from '@/lib/examService';
import { mockQuestions, mockTestPaper } from '@/lib/mockData';
import { isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { toSubmissionErrorResponse } from '@/lib/submissionHttpError';
import type {
  EvaluatedAttemptReview,
  EvaluatedQuestionReview,
} from '@/src/application/dto/exam';
import {
  scoreAssessment,
  type AssessmentQuestion,
  type QuestionAnswerKey as DomainAnswerKey,
  type StudentResponse,
} from '@/src/domain/assessment';
import { createSubmissionServiceForUser } from '@/src/infrastructure/supabase/attemptSubmissionRepository';

export interface SubmitTestRequestBody {
  paperId: string;
  attemptId?: string;
  sessionToken?: string;
  idempotencyKey?: string;
  userId?: string | null;
  responses: Record<string, string>;
  paletteStatus?: Record<string, string>;
}

export type QuestionAnswerDetail = EvaluatedQuestionReview;
export type SubmitTestResponse = EvaluatedAttemptReview;

function scoreUnpersistedDevDemo(responses: Record<string, string>, paperId: string): SubmitTestResponse {
  const domainQuestions: AssessmentQuestion[] = mockQuestions.map((q) => ({
    id: q.id,
    questionNumber: q.question_number,
    section: q.section,
    options: Object.entries(q.options).map(([id, content]) => ({ id, content })),
    positiveMarks: Number(q.marks),
    negativeMarks: Number(q.negative_marks),
  }));

  const domainKeys: DomainAnswerKey[] = mockQuestions.map((q) => ({
    questionId: q.id,
    correctOptionId: q.correct_option,
    positiveMarks: Number(q.marks),
    negativeMarks: Number(q.negative_marks),
  }));

  const domainResponses: StudentResponse[] = mockQuestions.map((q) => ({
    questionId: q.id,
    selectedOptionId: responses[q.id] ?? null,
  }));

  const result = scoreAssessment({
    questions: domainQuestions,
    answerKeys: domainKeys,
    responses: domainResponses,
    config: {
      negativeMarkingEnabled: mockQuestions.some((q) => Number(q.negative_marks) > 0),
      scoreFloor: 0,
    },
  });

  const qById = new Map(mockQuestions.map((q) => [q.id, q]));
  const answerKey: EvaluatedQuestionReview[] = result.questionEvaluations.map((ev) => {
    const q = qById.get(ev.questionId)!;
    return {
      questionId: q.id,
      questionNumber: q.question_number,
      section: q.section,
      questionText: q.question_text,
      userOption: ev.selectedOptionId,
      correctOption: q.correct_option,
      isCorrect: ev.isCorrect,
      marks: ev.marksAwarded,
      explanation: q.explanation,
    };
  });

  return {
    attemptId: `mock-attempt-${randomUUID()}`,
    paperId: paperId || mockTestPaper.id,
    score: result.totalScore,
    maxScore: result.maxScore,
    percentage: result.percentage,
    correctCount: result.correctCount,
    incorrectCount: result.incorrectCount,
    unansweredCount: result.unansweredCount,
    timeTakenSeconds: 0,
    answerKey,
  };
}

export async function POST(req: NextRequest) {
  try {
    assertSameOriginForCookieMutation(req);

    const body = await readBoundedJsonBody<Partial<SubmitTestRequestBody>>(req, 256 * 1024);

    const paperId = typeof body.paperId === 'string' ? body.paperId.trim() : '';
    const attemptId = typeof body.attemptId === 'string' ? body.attemptId.trim() : '';
    const responses =
      body.responses && typeof body.responses === 'object' && !Array.isArray(body.responses)
        ? body.responses
        : {};

    if (!isSupabaseServerConfigured()) {
      if (isDemoFallbackAllowed()) {
        if (!paperId) {
          return NextResponse.json(
            { error: 'paperId is required.' },
            { status: 400, headers: { 'Cache-Control': 'no-store' } }
          );
        }
        return NextResponse.json(scoreUnpersistedDevDemo(responses, paperId), {
          status: 200,
          headers: { 'Cache-Control': 'no-store' },
        });
      }
      return NextResponse.json(
        { error: 'Submission service is not configured.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // 1. Authenticate caller via verified Supabase JWT (never trust body.userId)
    const actor = await authenticateRequest(req);
    assertBodyUserIdMatchesActor(actor.userId, body.userId);

    if (!attemptId) {
      return NextResponse.json(
        { error: 'attemptId is required; start an attempt via POST /api/attempts first.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const idempotencyKey =
      req.headers.get('idempotency-key')?.trim() ||
      (typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '');

    if (!idempotencyKey) {
      return NextResponse.json(
        { error: 'Idempotency-Key header or idempotencyKey is required.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // 2. Delegate to owner-verified, server-timed, idempotent submission & evaluation service
    const service = createSubmissionServiceForUser(actor.userId);
    const review = await service.submitAndEvaluateAttempt({
      attemptId,
      actorUserId: actor.userId,
      idempotencyKey,
      sessionToken: typeof body.sessionToken === 'string' ? body.sessionToken : undefined,
      responses,
      paletteStatus: body.paletteStatus,
    });

    return NextResponse.json(review, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return toSubmissionErrorResponse(err);
  }
}
