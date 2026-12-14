export interface GcpIamCondition {
  readonly title?: string;
  readonly expression?: string;
  readonly description?: string;
}

export interface GcpIamBinding {
  readonly role: string;
  readonly members: readonly string[];
  readonly condition?: GcpIamCondition | null;
}

export interface GcpIamPolicy {
  readonly bindings?: readonly GcpIamBinding[];
}

export interface GcpIamAuditInput {
  readonly projectId: string;
  readonly projectNumber: string;
  readonly githubRepo: string;
  readonly region: string;
  readonly artifactRepo: string;
  readonly projectPolicy: GcpIamPolicy;
  readonly artifactRepoPolicy?: GcpIamPolicy | null;
  readonly serviceAccountPolicies?: {
    readonly deployer?: GcpIamPolicy | null;
    readonly webRuntime?: GcpIamPolicy | null;
    readonly workerRuntime?: GcpIamPolicy | null;
  };
  readonly secretPolicies?: Readonly<Record<string, GcpIamPolicy | null>>;
  readonly cloudRunPolicies?: {
    readonly web?: GcpIamPolicy | null;
    readonly worker?: GcpIamPolicy | null;
  };
}

export interface GcpIamAuditFinding {
  readonly resource: string;
  readonly role: string;
  readonly member: string;
  readonly conditionTitle?: string;
  readonly reason: string;
}

export interface GcpIamAuditOptions {
  readonly mode: 'preMutation' | 'postProvision';
}

export interface GcpIamAuditResult {
  readonly passed: boolean;
  readonly mode: 'preMutation' | 'postProvision';
  readonly findings: readonly GcpIamAuditFinding[];
  readonly temporaryExceptions: readonly string[];
}

const PUBLIC_MEMBERS = new Set(['allUsers', 'allAuthenticatedUsers']);

function isGoogleManagedServiceAgent(member: string, projectNumber: string): boolean {
  if (!member.startsWith('serviceAccount:')) {
    return false;
  }
  const email = member.slice('serviceAccount:'.length);
  const serviceAgentPrefix = `service-${projectNumber}@`;
  if (
    email.startsWith(serviceAgentPrefix) &&
    /^service-[0-9]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/i.test(email)
  ) {
    return true;
  }
  return email === `${projectNumber}@cloudservices.gserviceaccount.com`;
}

function isSensitiveProjectRole(role: string): boolean {
  return (
    /^roles\/secretmanager\./i.test(role) ||
    /^roles\/run\./i.test(role) ||
    /^roles\/artifactregistry\./i.test(role) ||
    role === 'roles/iam.workloadIdentityUser' ||
    role === 'roles/iam.serviceAccountUser' ||
    role === 'roles/iam.serviceAccountTokenCreator' ||
    role === 'roles/iam.serviceAccountOpenIdTokenCreator' ||
    role === 'roles/iam.serviceAccountAdmin'
  );
}

function isAllowedGoogleManagedProjectBinding(
  role: string,
  member: string,
  projectNumber: string
): boolean {
  if (!isGoogleManagedServiceAgent(member, projectNumber)) {
    return false;
  }
  if (/\.serviceAgent$/i.test(role) || role === 'roles/cloudsql.client') {
    return true;
  }
  return (
    member === `serviceAccount:${projectNumber}@cloudservices.gserviceaccount.com` &&
    role === 'roles/editor'
  );
}

interface ExpectedRoleAllowlist {
  readonly [role: string]: ReadonlySet<string>;
}

function auditResourcePolicy(
  resourceLabel: string,
  policy: GcpIamPolicy | null | undefined,
  allowlist: ExpectedRoleAllowlist,
  projectNumber: string,
  mode: 'preMutation' | 'postProvision',
  findings: GcpIamAuditFinding[],
  options: { readonly allowServiceAgentRoles?: ReadonlySet<string> } = {}
): void {
  if (!policy) {
    if (mode === 'postProvision') {
      findings.push({
        resource: resourceLabel,
        role: '*',
        member: '*',
        reason: 'Expected provisioned resource IAM policy is missing.',
      });
    }
    return;
  }

  const seenMembersByRole = new Map<string, Set<string>>();
  for (const binding of policy.bindings ?? []) {
    const role = String(binding.role || '');
    const conditionTitle = binding.condition?.title ?? (binding.condition ? '<conditional>' : undefined);
    const hasCondition = Boolean(binding.condition);
    const allowedMembers = allowlist[role];

    for (const member of binding.members ?? []) {
      if (
        options.allowServiceAgentRoles?.has(role) &&
        isGoogleManagedServiceAgent(member, projectNumber)
      ) {
        continue;
      }

      if (!allowedMembers || !allowedMembers.has(member)) {
        findings.push({
          resource: resourceLabel,
          role,
          member,
          ...(conditionTitle ? { conditionTitle } : {}),
          reason: PUBLIC_MEMBERS.has(member)
            ? `Disallowed public/broad IAM principal '${member}' on ${resourceLabel}.`
            : `Unexpected IAM binding '${member}' for '${role}' on ${resourceLabel}.`,
        });
        continue;
      }

      if (hasCondition) {
        findings.push({
          resource: resourceLabel,
          role,
          member,
          ...(conditionTitle ? { conditionTitle } : {}),
          reason: `Unexpected conditional IAM binding on '${role}' for '${member}' on ${resourceLabel}.`,
        });
        continue;
      }

      let seen = seenMembersByRole.get(role);
      if (!seen) {
        seen = new Set<string>();
        seenMembersByRole.set(role, seen);
      }
      seen.add(member);
    }
  }

  if (mode === 'postProvision') {
    for (const [expectedRole, expectedMembers] of Object.entries(allowlist)) {
      const seen = seenMembersByRole.get(expectedRole) ?? new Set<string>();
      for (const expectedMember of expectedMembers) {
        if (!seen.has(expectedMember)) {
          findings.push({
            resource: resourceLabel,
            role: expectedRole,
            member: expectedMember,
            reason: `Required IAM binding '${expectedMember}' for '${expectedRole}' missing on ${resourceLabel}.`,
          });
        }
      }
    }
  }
}

export function auditStagingIamPosture(
  input: GcpIamAuditInput,
  options: GcpIamAuditOptions
): GcpIamAuditResult {
  const findings: GcpIamAuditFinding[] = [];
  const { projectId, projectNumber, githubRepo, region, artifactRepo } = input;

  const deployerMember = `serviceAccount:exam-portal-staging-deployer@${projectId}.iam.gserviceaccount.com`;
  const webRtMember = `serviceAccount:exam-portal-staging-web-rt@${projectId}.iam.gserviceaccount.com`;
  const workerRtMember = `serviceAccount:exam-portal-staging-worker-rt@${projectId}.iam.gserviceaccount.com`;
  const stagingManagedPrincipals = new Set([deployerMember, webRtMember, workerRtMember]);
  const expectedWifPrincipal = `principalSet://iam.googleapis.com/projects/${projectNumber}/locations/global/workloadIdentityPools/github-staging-pool/attribute.repo_env/${githubRepo}:staging`;

  // 1. Inherited Project-Level IAM Audit (always fail-closed on excess project grants)
  for (const binding of input.projectPolicy.bindings ?? []) {
    const role = String(binding.role || '');
    const conditionTitle = binding.condition?.title ?? (binding.condition ? '<conditional>' : undefined);

    for (const member of binding.members ?? []) {
      if (PUBLIC_MEMBERS.has(member) || member.startsWith('principalSet://')) {
        findings.push({
          resource: `project:${projectId}`,
          role,
          member,
          ...(conditionTitle ? { conditionTitle } : {}),
          reason: `Disallowed project-level principal '${member}' on '${role}'.`,
        });
        continue;
      }

      if (isAllowedGoogleManagedProjectBinding(role, member, projectNumber)) {
        continue;
      }

      if (stagingManagedPrincipals.has(member)) {
        findings.push({
          resource: `project:${projectId}`,
          role,
          member,
          ...(conditionTitle ? { conditionTitle } : {}),
          reason: `Staging identity '${member}' must not hold project-level role '${role}'; use narrow resource/service bindings.`,
        });
        continue;
      }

      if (isSensitiveProjectRole(role)) {
        findings.push({
          resource: `project:${projectId}`,
          role,
          member,
          ...(conditionTitle ? { conditionTitle } : {}),
          reason: `Disallowed inherited project-level role '${role}' for '${member}'. Grant at resource/service level only.`,
        });
      }
    }
  }

  // 2. Artifact Registry Repository
  auditResourcePolicy(
    `artifactRegistry:projects/${projectId}/locations/${region}/repositories/${artifactRepo}`,
    input.artifactRepoPolicy,
    {
      'roles/artifactregistry.writer': new Set([deployerMember]),
    },
    projectNumber,
    options.mode,
    findings,
    { allowServiceAgentRoles: new Set(['roles/artifactregistry.serviceAgent']) }
  );

  // 3. Service Accounts (deployer WIF, web-rt impersonation, worker-rt impersonation)
  auditResourcePolicy(
    deployerMember,
    input.serviceAccountPolicies?.deployer,
    {
      'roles/iam.workloadIdentityUser': new Set([expectedWifPrincipal]),
    },
    projectNumber,
    options.mode,
    findings
  );

  auditResourcePolicy(
    webRtMember,
    input.serviceAccountPolicies?.webRuntime,
    {
      'roles/iam.serviceAccountUser': new Set([deployerMember]),
    },
    projectNumber,
    options.mode,
    findings
  );

  auditResourcePolicy(
    workerRtMember,
    input.serviceAccountPolicies?.workerRuntime,
    {
      'roles/iam.serviceAccountUser': new Set([deployerMember]),
    },
    projectNumber,
    options.mode,
    findings
  );

  // 4. Secret Manager Secrets (explicit separation + temporary shared key exception)
  const expectedSecrets: Readonly<Record<string, ReadonlySet<string>>> = {
    'staging-supabase-service-role-key': new Set([webRtMember, workerRtMember]),
    'staging-student-session-secret': new Set([webRtMember]),
    'staging-observability-bearer-token': new Set([webRtMember]),
    'staging-ingestion-database-url': new Set([workerRtMember]),
    'staging-gemini-api-key': new Set([workerRtMember]),
  };

  for (const [secretName, expectedMembers] of Object.entries(expectedSecrets)) {
    auditResourcePolicy(
      `secret:${secretName}`,
      input.secretPolicies?.[secretName],
      {
        'roles/secretmanager.secretAccessor': expectedMembers,
      },
      projectNumber,
      options.mode,
      findings,
      { allowServiceAgentRoles: new Set(['roles/secretmanager.serviceAgent']) }
    );
  }

  // 5. Cloud Run Services (service-level developer + explicit public/private invoker isolation)
  auditResourcePolicy(
    `cloudRun:exam-portal-web-staging`,
    input.cloudRunPolicies?.web,
    {
      'roles/run.invoker': new Set(['allUsers']),
      'roles/run.developer': new Set([deployerMember]),
    },
    projectNumber,
    options.mode,
    findings,
    { allowServiceAgentRoles: new Set(['roles/run.serviceAgent']) }
  );

  auditResourcePolicy(
    `cloudRun:exam-portal-ingestion-staging`,
    input.cloudRunPolicies?.worker,
    {
      'roles/run.invoker': new Set([deployerMember]),
      'roles/run.developer': new Set([deployerMember]),
    },
    projectNumber,
    options.mode,
    findings,
    { allowServiceAgentRoles: new Set(['roles/run.serviceAgent']) }
  );

  return {
    passed: findings.length === 0,
    mode: options.mode,
    findings,
    temporaryExceptions: [
      'staging-supabase-service-role-key shared between exam-portal-staging-web-rt and exam-portal-staging-worker-rt pending PrivateSupabaseStorageClient scoped Storage credentials follow-up.',
    ],
  };
}
