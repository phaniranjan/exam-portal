import { NextRequest, NextResponse } from 'next/server';
import { supabase, isSupabaseConfigured } from '@/lib/supabaseClient';
import { mockQuestions, mockTestPaper } from '@/lib/mockData';
import type { Question } from '@/types/database';

export interface SubmitTestRequestBody {
  paperId: string;
  userId?: string | null;
  responses: Record<string, string>;
  paletteStatus?: Record<string, string>;
  startedAt?: string;
  completedAt?: string;
}

export interface QuestionAnswerDetail {
  questionId: string;
  questionNumber: number;
  section: string;
  questionText: string;
  userOption: string | null;
  correctOption: string;
  isCorrect: boolean;
  marks: number;
  explanation: string | null;
}

export interface SubmitTestResponse {
  attemptId: string;
  paperId: string;
  score: number;
  maxScore: number;
  percentage: number;
  correctCount: number;
  incorrectCount: number;
  unansweredCount: number;
  timeTakenSeconds: number;
  answerKey: QuestionAnswerDetail[];
}

export async function POST(req: NextRequest) {
  try {
    const body: SubmitTestRequestBody = await req.json();
    const { paperId, userId, responses = {}, paletteStatus = {}, startedAt, completedAt } = body;

    if (!paperId) {
      return NextResponse.json({ error: 'paperId is required' }, { status: 400 });
    }

    // 1. Retrieve the authoritative questions for this paper
    let questions: Question[] = [];

    if (isSupabaseConfigured()) {
      const { data: dbQuestions, error } = await supabase
        .from('questions')
        .select('*')
        .eq('paper_id', paperId)
        .order('question_number', { ascending: true });

      if (!error && dbQuestions && dbQuestions.length > 0) {
        questions = dbQuestions as Question[];
      }
    }

    // Fall back to mock questions if Supabase questions not found
    if (questions.length === 0) {
      questions = mockQuestions;
    }

    // 2. Perform server-side scoring validation
    let score = 0;
    let maxScore = 0;
    let correctCount = 0;
    let incorrectCount = 0;
    let unansweredCount = 0;

    const answerKey: QuestionAnswerDetail[] = questions.map((q) => {
      const userChoice = responses[q.id] || null;
      const isAnswered = Boolean(userChoice);
      const isCorrect = isAnswered && userChoice?.toUpperCase() === q.correct_option?.toUpperCase();
      const qMarks = Number(q.marks) || 1;
      const qNegative = Number(q.negative_marks) || 0;

      maxScore += qMarks;

      if (!isAnswered) {
        unansweredCount++;
      } else if (isCorrect) {
        correctCount++;
        score += qMarks;
      } else {
        incorrectCount++;
        score -= qNegative;
      }

      return {
        questionId: q.id,
        questionNumber: q.question_number,
        section: q.section,
        questionText: q.question_text,
        userOption: userChoice,
        correctOption: q.correct_option,
        isCorrect,
        marks: isCorrect ? qMarks : 0,
        explanation: q.explanation,
      };
    });

    const finalScore = Math.max(0, score);
    const percentage = maxScore > 0 ? Math.round((finalScore / maxScore) * 100) : 0;

    // Calculate time taken
    const startMs = startedAt ? new Date(startedAt).getTime() : Date.now() - 60000;
    const endMs = completedAt ? new Date(completedAt).getTime() : Date.now();
    const timeTakenSeconds = Math.max(0, Math.floor((endMs - startMs) / 1000));

    // 3. Persist attempt record into Supabase (if configured)
    let attemptId = `mock-attempt-${Date.now()}`;

    if (isSupabaseConfigured()) {
      try {
        const { data: attemptRow, error: insertError } = await supabase
          .from('user_attempts')
          .insert({
            paper_id: paperId === mockTestPaper.id ? 'b0000000-0000-0000-0000-000000000001' : paperId,
            user_id: userId || null,
            started_at: startedAt || new Date(startMs).toISOString(),
            completed_at: completedAt || new Date(endMs).toISOString(),
            score: finalScore,
            max_score: maxScore,
            responses,
            palette_status: paletteStatus,
            is_submitted: true,
          })
          .select('id')
          .single();

        if (!insertError && attemptRow) {
          attemptId = attemptRow.id;
        } else if (insertError) {
          console.warn('[submit-test] Failed to insert attempt into database:', insertError.message);
        }
      } catch (dbErr) {
        console.error('[submit-test] Database persistence exception:', dbErr);
      }
    }

    const responsePayload: SubmitTestResponse = {
      attemptId,
      paperId,
      score: finalScore,
      maxScore,
      percentage,
      correctCount,
      incorrectCount,
      unansweredCount,
      timeTakenSeconds,
      answerKey,
    };

    return NextResponse.json(responsePayload, { status: 200 });
  } catch (err) {
    console.error('[submit-test] Route exception:', err);
    return NextResponse.json(
      { error: 'An unexpected error occurred while processing test submission.' },
      { status: 500 }
    );
  }
}
