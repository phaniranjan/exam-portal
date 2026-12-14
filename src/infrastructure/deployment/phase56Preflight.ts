import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export interface Phase56PreflightOptions {
  readonly repoRoot?: string;
  readonly hasGcpProjectApproval?: boolean;
  readonly hasSupabaseProjectApproval?: boolean;
  readonly hasBillingBudgetApproval?: boolean;
  readonly hasGithubStagingEnvironment?: boolean;
  readonly approvedWebOrigins?: readonly string[];
  readonly approvedWorkerOrigins?: readonly string[];
  readonly approvedTelemetryOrigins?: readonly string[];
  readonly approvedDbHosts?: readonly string[];
  readonly migrationDbUrlSample?: string;
  readonly ingestionDbUrlSample?: string;
}

export interface Phase56PreflightResult {
  readonly status: 'BLOCKED' | 'READY_FOR_ACTIVATION';
  readonly evidenceLevel: 'NONE_LIVE_BLOCKED' | 'PREFLIGHT_APPROVED_UNVERIFIED';
  readonly evaluatedAt: string;
  readonly missingPrerequisites: readonly string[];
  readonly checks: {
    readonly gcpProjectApproved: boolean;
    readonly supabaseProjectApproved: boolean;
    readonly billingBudgetApproved: boolean;
    readonly githubStagingEnvironmentReady: boolean;
    readonly webAllowlistConfigured: boolean;
    readonly workerAllowlistConfigured: boolean;
    readonly telemetryAllowlistConfigured: boolean;
    readonly dbAllowlistConfigured: boolean;
    readonly distinctDatabaseRolesVerified: boolean;
  };
}

function readJsonAllowlistOrigins(filePath: string, key: string): string[] {
  if (!existsSync(filePath)) {
    return [];
  }
  const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  const rawList = Array.isArray(parsed[key]) ? parsed[key] : [];
  const results: string[] = [];
  for (const entry of rawList) {
    if (typeof entry === 'string' && entry.trim()) {
      results.push(entry.trim());
    } else if (entry && typeof entry === 'object') {
      const record = entry as Record<string, unknown>;
      const val =
        (typeof record.origin === 'string' && record.origin) ||
        (typeof record.url === 'string' && record.url) ||
        (typeof record.host === 'string' && record.host) ||
        '';
      if (val.trim()) {
        results.push(val.trim());
      }
    }
  }
  return results;
}

function hasProtectedProductionMarker(value: string): boolean {
  return /(^|\.)(prod|production|live)(\.|$)|examportal\.in|exam-portal\.(in|com|org)/i.test(
    value
  );
}

/**
 * Fail-closed Phase 5.6 cloud staging activation preflight.
 * Never echoes credentials, database URIs, or secret values in its result payload.
 */
export function evaluatePhase56ActivationReadiness(
  options: Phase56PreflightOptions = {}
): Phase56PreflightResult {
  const root = options.repoRoot ?? process.cwd();
  const missingPrerequisites: string[] = [];

  const gcpProjectApproved = options.hasGcpProjectApproval === true;
  if (!gcpProjectApproved) {
    missingPrerequisites.push(
      'OD-ARCH-01: Explicit owner approval for non-production GCP project ID, region (asia-south1), and IAM bootstrap missing.'
    );
  }

  const supabaseProjectApproved = options.hasSupabaseProjectApproval === true;
  if (!supabaseProjectApproved) {
    missingPrerequisites.push(
      'OD-ARCH-01 / OD-OPS-01: Explicit owner approval for dedicated non-production Supabase Pro project (ap-south-1) missing.'
    );
  }

  const billingBudgetApproved = options.hasBillingBudgetApproval === true;
  if (!billingBudgetApproved) {
    missingPrerequisites.push(
      'Cost Guardrail: Approved monthly staging spending ceiling and billing alert configuration missing.'
    );
  }

  const githubStagingEnvironmentReady = options.hasGithubStagingEnvironment === true;
  if (!githubStagingEnvironmentReady) {
    missingPrerequisites.push(
      'GitHub Environment: Protected "staging" environment, WIF secrets, and STAGING_SECRET_VER_* pins missing (total_count=0).'
    );
  }

  const webAllowlist =
    options.approvedWebOrigins ??
    readJsonAllowlistOrigins(path.join(root, 'load-tests/config/approved-targets.json'), 'approvedStagingTargets');
  const validWebOrigins = webAllowlist.filter(
    (origin) => origin.startsWith('https://') && !hasProtectedProductionMarker(origin)
  );
  const webAllowlistConfigured = validWebOrigins.length > 0;
  if (!webAllowlistConfigured) {
    missingPrerequisites.push(
      'Allowlist: load-tests/config/approved-targets.json approvedStagingTargets has zero approved non-production https:// origins (OD-TEST-02).'
    );
  }

  const serviceTargetsPath = path.join(root, 'infra/staging/approved-service-targets.json');
  const workerAllowlist =
    options.approvedWorkerOrigins ??
    readJsonAllowlistOrigins(serviceTargetsPath, 'approvedWorkerTargets');
  const validWorkerOrigins = workerAllowlist.filter(
    (origin) => origin.startsWith('https://') && !hasProtectedProductionMarker(origin)
  );
  const workerAllowlistConfigured = validWorkerOrigins.length > 0;
  if (!workerAllowlistConfigured) {
    missingPrerequisites.push(
      'Allowlist: infra/staging/approved-service-targets.json approvedWorkerTargets has zero approved https:// worker origins.'
    );
  }

  const telemetryAllowlist =
    options.approvedTelemetryOrigins ??
    readJsonAllowlistOrigins(serviceTargetsPath, 'approvedTelemetryTargets');
  const validTelemetryOrigins = telemetryAllowlist.filter(
    (origin) => origin.startsWith('https://') && !hasProtectedProductionMarker(origin)
  );
  const telemetryAllowlistConfigured = validTelemetryOrigins.length > 0;
  if (!telemetryAllowlistConfigured) {
    missingPrerequisites.push(
      'Allowlist: infra/staging/approved-service-targets.json approvedTelemetryTargets has zero approved https:// telemetry sinks (OD-OPS-01).'
    );
  }

  const dbAllowlist =
    options.approvedDbHosts ??
    readJsonAllowlistOrigins(path.join(root, 'infra/staging/approved-db-targets.json'), 'approvedStagingDbTargets');
  const validDbHosts = dbAllowlist.filter((host) => !hasProtectedProductionMarker(host));
  const dbAllowlistConfigured = validDbHosts.length > 0;
  if (!dbAllowlistConfigured) {
    missingPrerequisites.push(
      'Allowlist: infra/staging/approved-db-targets.json approvedStagingDbTargets has zero registered non-production staging DB targets.'
    );
  }

  let distinctDatabaseRolesVerified = true;
  if (options.migrationDbUrlSample && options.ingestionDbUrlSample) {
    const mig = options.migrationDbUrlSample.trim();
    const ing = options.ingestionDbUrlSample.trim();
    if (!mig || !ing || mig === ing) {
      distinctDatabaseRolesVerified = false;
      missingPrerequisites.push(
        'Credential Isolation: STAGING_MIGRATION_DB_URL and staging-ingestion-database-url must be distinct least-privilege PostgreSQL credentials.'
      );
    }
  }

  const blocked = missingPrerequisites.length > 0;
  return {
    status: blocked ? 'BLOCKED' : 'READY_FOR_ACTIVATION',
    evidenceLevel: blocked ? 'NONE_LIVE_BLOCKED' : 'PREFLIGHT_APPROVED_UNVERIFIED',
    evaluatedAt: new Date().toISOString(),
    missingPrerequisites,
    checks: {
      gcpProjectApproved,
      supabaseProjectApproved,
      billingBudgetApproved,
      githubStagingEnvironmentReady,
      webAllowlistConfigured,
      workerAllowlistConfigured,
      telemetryAllowlistConfigured,
      dbAllowlistConfigured,
      distinctDatabaseRolesVerified,
    },
  };
}
