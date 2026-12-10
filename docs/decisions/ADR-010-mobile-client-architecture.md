# ADR-010: Multi-Client API-First Architecture and Future Mobile Direction

**Status:** Proposed
**Date:** 2026-12-10

---

## Context

Exam Portal starts as a responsive Next.js web application (`Phases 1–6`), with Android and iOS applications planned on the long-term roadmap (`Phase 9`). Building mobile applications in the future must not require duplicating business logic, creating a separate mobile backend, weakening security or exam deadline guarantees, or prematurely restructuring the current web repository into a mobile monorepo during MVP delivery.

## Decision

1. **Single Shared Backend (Modular Monolith + Async Workers):**
   - Web (Next.js), future Android, and future iOS clients communicate exclusively over authenticated HTTPS APIs with the **same modular monolith backend** (`Next.js Route Handlers` + `Application`/`Domain` layers + async Python workers).
   - Do **not** introduce microservices or a separate general-purpose backend (such as FastAPI) solely to serve mobile clients.
   - Keep `src/application/` and `src/domains/` strictly independent of React, Next.js, browser APIs (`localStorage`, `window`), and client UI.
   - No mobile client may access PostgreSQL or Supabase privileged functionality (`service_role`) directly.

2. **API-First Contracts, DTO Separation & Conservative Versioning:**
   - Document backend HTTP APIs with **OpenAPI** as the contract across Web, Android, and iOS.
   - Retain **JSON Schema** as the source of truth for shared question, response sync, and extraction payloads, deriving/generating TypeScript types where appropriate.
   - Keep API DTOs strictly separate from database row models, enforce server-side request validation and consistent structured error responses, and avoid premature URI versioning (`/v2`) until breaking contract changes justify it.

3. **Strict Client vs. Backend Boundary (No UI Component Reuse Assumption):**
   - Backend remains authoritative for auth/RBAC, exam rules & permitted languages (`ADR-009`), paper/question versions, answer validation, scoring, attempt lifecycle, deadlines (`now >= expires_at` UTC), sync/idempotency, results, and audit history.
   - Clients own platform UI/navigation, local recovery buffer, device secure storage, connectivity detection, display-only countdown, camera/upload UX (`Phase 8+`), accessibility, and advisory push handling (push notifications are **never** authoritative for timing or submission).
   - Share **only** API contracts, generated types, and suitable pure non-UI utilities—Next.js UI components are web-only and cannot be reused in native mobile applications.

4. **Mobile Authentication, Security & Offline Sync Parity:**
   - Future mobile clients use **OAuth 2.0 / OIDC Authorization Code Flow with PKCE** (where supported by the identity provider), storing sensitive tokens in **Android Keystore-backed encrypted storage** and **iOS Keychain**, with refresh rotation, logout, and remote device/session revocation.
   - Never embed `service_role` keys, database credentials, or internal secrets in mobile binaries (`APK`/`IPA`).
   - Mobile clients follow the same cross-client synchronization contract (`ADR-004`): changed-only delta syncs, idempotency keys + `request_hash`, authoritative server acknowledgements, `409 Conflict` multi-device/tab protection, zero grace period at `now >= expires_at`, and completely ad-free child-safe experience (`SEC-011`).

5. **Recommended Future Mobile Technology Direction (Reversible Candidate):**
   - **Preferred Candidate:** **React Native with Expo**.
   - **Alternative:** **Flutter**.
   - **Trade-Off Evaluation:**
     - *React/TypeScript Ecosystem & Shared Contracts:* React Native + Expo aligns directly with the team's React/TypeScript skills and directly consumes OpenAPI/JSON Schema-generated TypeScript types and pure non-UI domain/validation helpers; Flutter uses Dart, requiring separate Dart codegen and tooling.
     - *Developer Productivity & Native Capabilities:* Expo provides rapid iteration, OTA/build workflows, and mature native modules for Android Keystore / iOS Keychain, encrypted local storage, camera/document picker, push notifications, and native accessibility (`TalkBack`/`VoiceOver`); Flutter also has strong native plugins and consistent custom canvas rendering.
     - *Offline Sync, Performance & Accessibility:* Both frameworks handle SQLite/encrypted offline buffers and smooth 60fps scrolling well; React Native leverages native platform UI widgets for accessibility out of the box, while Flutter renders consistently across OS versions via its own engine (with slightly larger baseline binary size and Dart bridge overhead for JS-ecosystem teams).
   - **No Premature Commitment or Monorepo Now:** Mobile technology selection remains `Proposed` (reversible until Phase 9). Do **not** create a mobile monorepo or add React Native/Flutter dependencies during Web MVP Phases 1–6.

## Alternatives Considered

1. **Dedicated Mobile Backend (e.g., FastAPI BFF for Mobile):** Rejected because duplicating exam rules, scoring, deadline enforcement, and sync logic across two backends risks rule drift and doubles maintenance.
2. **Direct Supabase Client Queries from Mobile Apps:** Rejected because it bypasses centralized API rate limiting, idempotent orchestration, and uniform multi-client DTO contracts, and risks misconfigured RLS exposure.
3. **Create a Turborepo/Monorepo with Mobile Packages Immediately:** Rejected to avoid tooling overhead while MVP Phases 1–6 focus exclusively on the web platform.

## Consequences

- **Positive:** Single source of truth for exam logic and security; smooth future onboarding of Android/iOS apps in Phase 9 via OpenAPI/JSON Schema contracts; zero disruption to MVP Phases 1–6.
- **Negative:** Requires discipline in Phases 1–6 to avoid leaking Next.js/browser assumptions into `src/domains/` and `src/application/` or coupling Route Handler DTOs directly to Supabase row shapes.

## Risks

- Accidental API contract drift if Route Handlers evolve without OpenAPI/JSON Schema validation tests.
- Replicating UI components or `hooks/useCBT.ts` web assumptions if client vs. backend boundaries blur.

## Revisit Conditions

- Revisit at the start of **Phase 9** before initializing Android/iOS projects, or earlier if an official partner/school mandate requires native offline exams prior to Phase 9.
