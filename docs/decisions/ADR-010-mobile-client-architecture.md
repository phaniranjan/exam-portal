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

2. **Complementary API Contract Responsibilities & DTO Separation:**
   - **OpenAPI** defines the HTTP API surface: endpoints, HTTP methods, authentication/authorization requirements, endpoint-level request/response DTOs, and standard error responses.
   - **JSON Schema** defines reusable payload structures (question content, response sync diffs, extraction payloads, and shared domain sub-schemas) referenced by OpenAPI rather than acting as a competing source of truth.
   - **Generated Client Types:** Derive/generate client types from the relevant OpenAPI and JSON Schema contracts (`TypeScript` for Web/React Native; target-language models such as `Dart` if an alternative mobile stack is chosen).
   - **API DTOs:** Keep API request/response DTOs strictly independent of database row models, enforce server-side request validation, and avoid premature URI versioning (`/v2`) until breaking contract changes justify it.

3. **Strict Client vs. Backend Boundary (No UI Component Reuse Assumption):**
   - Backend remains authoritative for auth/RBAC, exam rules & permitted languages (`ADR-009`), paper/question versions, answer validation, scoring, attempt lifecycle, deadlines (`now >= expires_at` UTC), sync/idempotency, results, and audit history.
   - Clients own platform UI/navigation, local recovery buffer, device secure storage, connectivity detection, display-only countdown, camera/upload UX (`Phase 8+`), accessibility, and advisory push handling (push notifications are **never** authoritative for timing or submission).
   - Share **only** API contracts, generated types, and suitable pure non-UI utilities—Next.js UI components are web-only and cannot be reused in native mobile applications.

4. **Separated Authentication Sessions vs. Examination Attempt Sessions:**
   - **Authentication / Device Session (Identity Layer):** Future mobile clients use **OAuth 2.0 / OIDC Authorization Code Flow with PKCE** (where supported by the identity provider), storing tokens in **Android Keystore-backed encrypted storage** and **iOS Keychain**. Supports refresh rotation, logout, and remote device/session revocation so revoked devices cannot make further authenticated API calls. Never embed `service_role` keys, database credentials, or internal secrets in mobile binaries (`APK`/`IPA`).
   - **Examination Attempt Session (`active_session_token`, Attempt Concurrency Layer per `ADR-004`):** Controls synchronization ownership for a specific attempt, prevents stale tabs/devices from overwriting newer responses (`409 Conflict` for stale tokens), and supports explicit attempt-session takeover with audit history (`TAB_TAKEOVER`).
   - **Lifecycle Isolation:** Authentication/device sessions and examination attempt sessions have distinct token lifecycles. Remote device revocation blocks further API calls from that device without silently rewriting, extending, or bypassing an attempt's server-authoritative UTC deadline (`now >= expires_at`, zero grace period), idempotency rules, or automatic submission (`TIME_EXPIRED`) of the last successfully synchronized answers (`ADR-004`).
   - Mobile clients uphold the same completely ad-free, child-safe experience (`SEC-011`).

5. **Recommended Future Mobile Technology Direction (Reversible Candidate):**
   - **Preferred Candidate:** **React Native with Expo**.
   - **Alternative:** **Flutter**.
   - **Trade-Off Evaluation:**
     - *Language & Ecosystem:* React Native + Expo uses TypeScript/React, aligning directly with the existing Next.js codebase and team ecosystem; Flutter uses Dart, introducing a separate language and package ecosystem alongside the TypeScript backend/web stack.
     - *Sharing Generated API Contracts & Types:* React Native + Expo directly consumes TypeScript types generated from OpenAPI/JSON Schema as well as pure non-UI TypeScript utilities (validators, formatters); Flutter requires generating Dart DTOs/clients separately from the same OpenAPI/JSON Schema contracts and cannot directly reuse TypeScript utilities.
     - *Native Platform Integration:* Both provide mature access to Android Keystore, iOS Keychain, encrypted local storage, camera/document uploads, and push notifications (React Native via Expo SDK/native modules; Flutter via platform channels and official/community plugins).
     - *Development Tooling & Team Familiarity:* React Native + Expo leverages existing JavaScript/TypeScript tooling, IDE workflows, and team familiarity; Flutter offers cohesive first-party SDK tooling and hot reload, requiring team ramp-up in Dart.
     - *Accessibility & Offline Capabilities:* Both support encrypted local storage/SQLite recovery buffers and native platform accessibility (`TalkBack` on Android, `VoiceOver` on iOS)—React Native maps directly to native UI accessibility primitives, while Flutter exposes a dedicated semantics tree to `TalkBack`/`VoiceOver`.
     - *Performance & Maintainability:* Both deliver responsive native mobile UX suitable for CBT exams, reading passages, and math rendering; React Native + Expo offers stronger cross-team maintainability with a unified TypeScript stack, while Flutter remains a strong alternative if uniform custom UI rendering across OS versions or Dart expertise becomes a priority.
   - **No Premature Commitment or Monorepo Now:** Mobile technology selection remains `Proposed` and reversible until **Phase 9**. Do **not** create a mobile monorepo or add React Native/Flutter dependencies during Web MVP Phases 1–6.

## Alternatives Considered

1. **Dedicated Mobile Backend (e.g., FastAPI BFF for Mobile):** Rejected because duplicating exam rules, scoring, deadline enforcement, and sync logic across two backends risks rule drift and doubles maintenance.
2. **Direct Supabase Client Queries from Mobile Apps:** Rejected because it bypasses centralized API rate limiting, idempotent orchestration, and uniform multi-client DTO contracts, and risks misconfigured RLS exposure.
3. **Create a Turborepo/Monorepo with Mobile Packages Immediately:** Rejected to avoid tooling overhead while MVP Phases 1–6 focus exclusively on the web platform.

## Consequences

- **Positive:** Single source of truth for exam logic and security; clean separation between device auth tokens and attempt concurrency locks; smooth future onboarding of Android/iOS apps in Phase 9 via OpenAPI/JSON Schema contracts; zero disruption to MVP Phases 1–6.
- **Negative:** Requires discipline in Phases 1–6 to keep `src/domains/` and `src/application/` framework-independent and keep API DTOs independent of database row shapes.

## Risks

- Accidental API contract drift if Route Handlers evolve without OpenAPI/JSON Schema contract tests.
- Conflating auth/device revocation with attempt-session state if `active_session_token` and auth tokens are not modeled independently.

## Revisit Conditions

- Revisit at the start of **Phase 9** before initializing Android/iOS projects, or earlier if an official partner/school mandate requires native offline exams prior to Phase 9.
