# AGENTS.md - Exam Portal MVP

## Overview
A fast, clean examination portal for AISSEE (Sainik School) and JNVST (Navodaya) entrance exams (Class 6 & 9).
- Frontend: Next.js 15 (App Router), TypeScript, Tailwind CSS, Lucide Icons, KaTeX (for math notation).
- Backend / DB: PostgreSQL via Supabase (`@supabase/supabase-js`), Next.js Route Handlers.
- Ingestion: Python 3 (`pdf2image`, `psycopg2-binary`, `google-genai`).

## Directory Layout
- `/app`: Pages (`/dashboard`, `/test/[paperId]`, `/results/[attemptId]`) and API routes.
- `/components/exam`: QuestionCard, QuestionPalette, TimerHeader, SubmitModal.
- `/lib`: Supabase client, test store / state, scoring helpers.
- `/types`: TypeScript interfaces (`database.ts`).
- `/ingestion`: Python parsing scripts.

## Rules
- CBT test state must save to `localStorage` to survive refreshes.
- Zero ads inside active exam sessions.
- Keep the interface clean and responsive for students aged 10–14.
- Always use the WSL / bash terminal to execute commands. Do not use Windows PowerShell or CMD.
