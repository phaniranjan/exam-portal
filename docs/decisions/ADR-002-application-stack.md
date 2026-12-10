# ADR-002: Application and Technology Stack

**Status:** Accepted  
**Date:** 2026-12-10

---

## Context

The repository already establishes a working baseline using Next.js (`16.4.2`), React (`19.3.0`), TypeScript, Tailwind CSS v4, KaTeX (`0.19.0`), `lucide-react`, `@supabase/supabase-js`, and PostgreSQL migrations, with Python 3 (`pdf2image`, `psycopg2-binary`, `google-genai`) planned for PDF ingestion.

## Decision

Standardize on the existing core stack:
- **Web & API:** Next.js App Router, React, TypeScript (strict mode), Tailwind CSS v4, KaTeX (`trust: false`).
- **Database & Initial BaaS Candidate:** PostgreSQL via Supabase (`@supabase/supabase-js`) with standard SQL migrations so the schema remains cloud-agnostic and portable.
- **Background AI/PDF Ingestion:** Python 3 workers using `pdf2image` and `google-genai` (Gemini API).
- **Testing & CI (Planned — Not Yet Configured):** Vitest (Phase 1 unit/integration), Playwright (Phase 2+ E2E), `pytest` (Phase 4 Python ingestion), and GitHub Actions CI gates.

## Alternatives Considered

1. **Separate Express/FastAPI Backend for All APIs:** Rejected because Next.js Route Handlers already host `/api/submit-test` and colocate frontend/API types without managing an extra web runtime.
2. **MathJax instead of KaTeX:** Rejected because KaTeX is already integrated, significantly faster on low-end mobile devices used by students, and produces crisp static math markup.

## Consequences

- **Positive:** Preserves all existing working CBT code, avoids costly rewrites, leverages strong TypeScript compilation and Turbopack builds.
- **Negative:** `next.config.ts` enables `cacheComponents: true` and `partialPrefetching: true` on Next.js 16, requiring explicit `<Suspense>` boundaries for dynamic user/attempt routes.

## Risks

- Node.js / `commander` engine warning observed in baseline (`package-lock.json` includes `commander@15.0.0` requiring Node `>= 22.12.0` while baseline runtime used Node `v20.20.2`) must be aligned in CI and deployment environments.
- Reliance on Supabase-specific auth/storage helpers must be wrapped behind infrastructure adapters to preserve cloud portability (`ADR-008`).

## Revisit Conditions

- If Next.js `cacheComponents` experimental behavior introduces instability in production or if Python FastAPI is needed to expose synchronous ML/OMR endpoints.
