# Phase 5.4 — Infrastructure Architecture Decision & Provider Cost Comparison

**Status:** Proposal & Engineering Baseline Complete (`OD-ARCH-01` remains **Open** pending cloud account & budget owner approval)  
**Scope:** Hosting, Managed PostgreSQL, Asynchronous PDF Ingestion Worker, Private Object Storage, Telemetry, Cost, Pooling, Backup/PITR, and Data Residency  
**Related Decisions:** [ADR-001](./decisions/ADR-001-modular-monolith.md), [ADR-006](./decisions/ADR-006-ai-content-ingestion.md), [ADR-007](./decisions/ADR-007-background-processing.md), [ADR-008](./decisions/ADR-008-cloud-provider-strategy.md), [ADR-010](./decisions/ADR-010-mobile-client-architecture.md)

---

## 1. Current Workload Inventory & Architecture Fit

| Component | Repository Implementation | Runtime Requirements | Architectural Boundary |
| :--- | :--- | :--- | :--- |
| **Web SSR + Student/Admin APIs** | Next.js `16.4.2` App Router (`app/`, `lib/`, `src/`) with `@node-rs/argon2` native addon and `output: 'standalone'` Docker support (`Dockerfile`). | Stateful Node.js runtime (`>= 512 MiB` RAM for Argon2id + SSR), outbound TLS to Supabase/PostgreSQL, short request latency, zero client secrets. | Single Modular Monolith serving Web UI and API-first HTTP contracts (`ADR-001`, `ADR-010`). **No duplicate FastAPI student API** is needed or permitted. |
| **PDF Ingestion Worker** | Python 3.12 polling worker (`ingestion/worker/__main__.py`, `ingestion/Dockerfile`) using `FOR UPDATE SKIP LOCKED`, `pdf2image` (`poppler-utils`), `Pillow`, `psycopg2-binary`, `google-genai`, and lightweight `/health` + `/ready` HTTP probe (`port 8081`). | Containerized Linux runtime with `poppler-utils`, `>= 1 GiB` RAM for pagewise PDF rasterization (`<= 300` pages), outbound TLS to PostgreSQL, Private Storage, and Gemini API. | Background worker only (`ADR-006`, `ADR-007`). AI output stays `PENDING` draft until four-eyes review. |
| **Database & Private Storage** | PostgreSQL `16` (`supabase/migrations/001..024`), Stage B RLS + `question_answer_keys` isolation, `auth_sessions`, and private buckets (`exam-source-pdfs`, `exam-ingestion-artifacts`). | Managed PG 16+ with transaction pooling, PITR WAL archiving, private object storage with signed URLs, and separate `staging` vs `production` projects. | Standard SQL migrations preserve portability away from Supabase if ever required. |
| **External Telemetry** | Structured log redaction (`lib/safeLogging.ts`), operational counters & optional webhook/OTLP exporter (`lib/operationalObservability.ts`), `/api/health`, `/api/ready`. | Lightweight HTTPS collector (Grafana Cloud / Better Stack / Google Cloud Monitoring) with redacted logs and threshold alerts. | Zero student PII, PINs, session tokens, or answer keys emitted. |

---

## 2. Hosting & Database Provider Evaluation

### 2.1 Application & Ingestion Worker Compute Options

| Option | Fit for Next.js + `@node-rs/argon2` + Python Worker | Monthly Staging Est. | Monthly MVP (500 VUs) Est. | Monthly Growth (5,000 VUs) Est. | Operational Effort & Lock-in |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Option A (Recommended): Google Cloud Run (`asia-south1`, Mumbai)** | **High.** Runs standard multi-stage Docker containers (`Dockerfile` & `ingestion/Dockerfile`) cleanly with native `@node-rs/argon2`, `poppler-utils`, configurable concurrency (`80` req/container), min-instances (`1` during exam windows to avoid cold starts), native Cloud Monitoring, and Cloud Armor WAF integration. | ~\$5–\$15 *(scale-to-zero off-peak)* | ~\$35–\$70 *(1–2 Next.js instances `1 vCPU / 1 GiB` + 1 ingestion worker `1 vCPU / 1 GiB`)* | ~\$180–\$380 *(autoscaled Next.js replicas + worker pool)* | **Low ops, very low lock-in** (standard OCI containers). |
| **Option B: Vercel Pro (Next.js) + Fly.io / Cloud Run (Python Worker)** | **Medium.** Fast Next.js CI previews, but serverless function connection spikes require strict Supavisor transaction pooling (`6543`), execution timeouts limit heavy ops, and splitting compute across two billing planes increases operational surface. | ~\$25–\$35 *(Pro seat + worker)* | ~\$45–\$90 *(Pro + usage + worker)* | ~\$250–\$550+ *(serverless bandwidth & invocation cost)* | **Low ops, medium lock-in** (Vercel runtime conventions). |
| **Option C: Fly.io Machines (`bom`, Mumbai)** | **Medium-High.** Container-native (`Dockerfile` + `ingestion/Dockerfile`), persistent worker support, low latency in `bom`, simple `fly.toml`. Slightly smaller managed WAF/monitoring ecosystem than GCP. | ~\$10–\$20 | ~\$30–\$65 | ~\$150–\$320 | **Low-Medium ops, low lock-in**. |
| **Option D: AWS ECS Fargate / EKS (`ap-south-1`, Mumbai)** | **Low-Medium for MVP.** Fargate works well at larger team scale; EKS/Kubernetes violates our low-ops principle and adds unjustified control-plane cost (\$73+/mo cluster fee before workloads). | ~\$45–\$75 *(Fargate)* / \$120+ *(EKS)* | ~\$85–\$150 *(Fargate + ALB)* | ~\$250–\$500 | **High ops (`EKS` rejected)**; Medium (`Fargate`). |

### 2.2 Managed PostgreSQL, Auth & Object Storage Options

| Option | Capabilities & Pooling | Monthly Staging Est. | Monthly MVP (500 VUs) Est. | Growth (5,000 VUs) | PITR & Portability Notes |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Option 1 (Recommended for Staging & MVP 1.0): Supabase Pro (`ap-south-1`, Mumbai)** | Matches existing `@supabase/supabase-js` guardian email OAuth/OTP + Private Storage SDK cleanly, adds Supavisor transaction pooling (`port 6543`, `>= 200` pooled clients on Small/Medium compute), and supports PITR add-on for `<= 5 min` RPO. | \$25 *(Pro project; Micro compute, daily backups)* | ~\$95–\$185 *(Pro \$25 + Small/Medium compute \$15–\$60 + PITR add-on \$100 when enabled)* | ~\$250–\$600+ *(Larger compute + read replica + egress)* | **Zero PITR on Free/baseline Pro without add-on** (daily logical backups only unless PITR add-on enabled). Migrations are standard PG16 SQL -> portable to Cloud SQL/RDS later. |
| **Option 2: Google Cloud SQL (PG 16, `asia-south1`) + GCS + Managed Auth** | Enterprise PITR out of the box, IAM-native private connectivity (`VPC` connector from Cloud Run), GCS private buckets + signed URLs. Requires replacing `@supabase/supabase-js` guardian auth & storage adapter calls. | ~\$35–\$60 *(db-f1-micro / custom)* | ~\$90–\$160 *(HA regional optional)* | ~\$300–\$700 *(Read replica + PgBouncer)* | Strong long-term portability; higher upfront adapter refactor cost before Phase 5 validation. |

---

## 3. Recommended Phase 5.4 Staging & MVP 1.0 Architecture

1. **Compute (`OD-ARCH-01` Candidate):** Containerized **Google Cloud Run (`asia-south1`, Mumbai)** running:
   - `exam-portal-web-staging`: built from root `Dockerfile` (`NEXT_OUTPUT_MODE=standalone`), health checks on `/api/health` and `/api/ready`.
   - `exam-portal-ingestion-staging`: built from `ingestion/Dockerfile`, health checks on `:8081/health` and `:8081/ready`.
   - Why: Avoids Kubernetes/ECS complexity, guarantees native `@node-rs/argon2` + `poppler-utils` binary parity, supports predictable DB pool sizing per container instance, and stays 100% OCI-portable across Fly.io / ECS / self-hosted Docker Compose.
2. **Database & Private Storage (`OD-ARCH-01` Candidate):** Dedicated **non-production Supabase Pro (`ap-south-1`, Mumbai)** project completely isolated from future production:
   - Next.js app connects via **Supavisor transaction pooler** (`port 6543`, bounded `max` per Cloud Run instance so `max_instances * pool_size < backend_pool_limit`).
   - Controlled SQL migrations (`scripts/apply-staging-migrations.sh`) and Python worker `FOR UPDATE SKIP LOCKED` / advisory locks use the **session pooler or direct TLS connection** (`port 5432`) with bounded concurrency (`<= 10` connections).
   - **Data Residency:** `asia-south1` / `ap-south-1` (Mumbai) keeps minor/guardian records (DPDP compliance) and low-RTT exam sync inside India.
3. **Free-Tier Limitations & Risks Rejected for Staging Acceptance / MVP:**
   - Supabase **Free Tier** pauses projects after 7 days of inactivity, limits direct connections and egress, and provides **no PITR** — unsuitable for 100/500-VU validation or pilot readiness.
   - Cloud Run free tier scale-to-zero causes cold-start spikes during simultaneous exam starts unless `min-instances >= 1` is configured for exam windows.
4. **Total Estimated Monthly Budget:**
   - **Staging Environment:** **~\$35–\$55/month** (Supabase Pro `\$25` + Cloud Run staging low-traffic `\$5–\$15` + Grafana Cloud Free/Better Stack telemetry `\$0–\$15`).
   - **MVP 1.0 (500 Concurrent Users, with PITR):** **~\$145–\$255/month** (Cloud Run reserved exam-window instances `\$35–\$70` + Supabase Pro/Compute + PITR `\$100–\$160` + Telemetry/Logs `\$10–\$25`).

---

## 4. Decision Status (`OD-ARCH-01`)

`OD-ARCH-01` remains **`Open` (Engineering Recommendation Documented; Provisioning `BLOCKED`)** because no cloud account credentials, project IDs, or budget approval are available in this workspace. Resolving `OD-ARCH-01` requires explicit account-owner approval of provider selection, region (`ap-south-1`/`asia-south1`), and monthly staging budget.
