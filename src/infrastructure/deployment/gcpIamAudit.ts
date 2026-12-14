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

export interface AncestorIamPolicyInput {
  readonly resource: string;
  readonly inspectable: boolean;
  readonly policy?: GcpIamPolicy | null;
}

export type AncestorAuditStatus =
  | 'INSPECTED_PASS'
  | 'INSPECTED_FAIL'
  | 'UNVERIFIED_LIMITATION';

export interface GcpIamAuditInput {
  readonly projectId: string;
  readonly projectNumber: string;
  readonly githubRepo: string;
  readonly region: string;
  readonly artifactRepo: string;
  readonly approvedProjectAdmins?: readonly string[];
  readonly ancestorPolicies?: readonly AncestorIamPolicyInput[];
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
  readonly scopeBoundary: string;
  readonly ancestorAuditStatus: AncestorAuditStatus;
}

interface ExpectedManagedBinding {
  readonly role: string;
  readonly member: string;
  readonly expectedConditionExpression: string | null;
}

const PUBLIC_MEMBERS = new Set(['allUsers', 'allAuthenticatedUsers']);

const AUDIT_SCOPE_BOUNDARY =
  'Audits direct GCP project and resource IAM policies only; does not prove absence of organization- or folder-level inherited IAM bindings, which must be audited separately where applicable.';

function looksLikeGoogleManagedAgent(member: string, projectNumber: string): boolean {
  if (!member.startsWith('serviceAccount:')) {
    return false;
  }
  const email = member.slice('serviceAccount:'.length);
  return (
    email.startsWith(`service-${projectNumber}@`) ||
    email === `${projectNumber}@cloudservices.gserviceaccount.com`
  );
}

function getExpectedProjectManagedBindings(projectNumber: string): readonly ExpectedManagedBinding[] {
  // Exact mapping for APIs enabled by infra/gcp/provision-staging.sh:
  // - run.googleapis.com -> serverless-robot-prod / roles/run.serviceAgent
  // - artifactregistry.googleapis.com -> gcp-sa-artifactregistry / roles/artifactregistry.serviceAgent
  // - secretmanager.googleapis.com -> gcp-sa-secretmanager / roles/secretmanager.serviceAgent
  // - Google APIs service agent -> @cloudservices.gserviceaccount.com / roles/editor
  return [
    {
      role: 'roles/run.serviceAgent',
      member: `serviceAccount:service-${projectNumber}@serverless-robot-prod.iam.gserviceaccount.com`,
      expectedConditionExpression: null,
    },
    {
      role: 'roles/artifactregistry.serviceAgent',
      member: `serviceAccount:service-${projectNumber}@gcp-sa-artifactregistry.iam.gserviceaccount.com`,
      expectedConditionExpression: null,
    },
    {
      role: 'roles/secretmanager.serviceAgent',
      member: `serviceAccount:service-${projectNumber}@gcp-sa-secretmanager.iam.gserviceaccount.com`,
      expectedConditionExpression: null,
    },
    {
      role: 'roles/editor',
      member: `serviceAccount:${projectNumber}@cloudservices.gserviceaccount.com`,
      expectedConditionExpression: null,
    },
  ];
}

function evaluateManagedBindingMatch(
  allowedBindings: readonly ExpectedManagedBinding[],
  role: string,
  member: string,
  condition: GcpIamCondition | null | undefined
): 'allowed' | 'condition_mismatch' | 'not_allowed' {
  const match = allowedBindings.find((entry) => entry.role === role && entry.member === member);
  if (!match) {
    return 'not_allowed';
  }
  if (match.expectedConditionExpression === null) {
    return condition ? 'condition_mismatch' : 'allowed';
  }
  const actualExpr = condition?.expression?.trim() ?? null;
  return actualExpr === match.expectedConditionExpression ? 'allowed' : 'condition_mismatch';
}


interface ExpectedRoleAllowlist {
  readonly [role: string]: ReadonlySet<string>;
}

function auditResourcePolicy(
  resourceLabel: string,
  policy: GcpIamPolicy | null | undefined,
  allowlist: ExpectedRoleAllowlist,
  mode: 'preMutation' | 'postProvision',
  findings: GcpIamAuditFinding[],
  options: { readonly allowedManagedBindings?: readonly ExpectedManagedBinding[] } = {}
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
    const conditionTitle =
      binding.condition?.title ?? (binding.condition ? '<conditional>' : undefined);
    const hasCondition = Boolean(binding.condition);
    const allowedMembers = allowlist[role];

    for (const member of binding.members ?? []) {
      if (options.allowedManagedBindings) {
        const managedEval = evaluateManagedBindingMatch(
          options.allowedManagedBindings,
          role,
          member,
          binding.condition
        );
        if (managedEval === 'allowed') {
          continue;
        }
        if (managedEval === 'condition_mismatch') {
          findings.push({
            resource: resourceLabel,
            role,
            member,
            ...(conditionTitle ? { conditionTitle } : {}),
            reason: `Unexpected or mismatched conditional IAM binding on Google-managed agent '${member}' for '${role}' on ${resourceLabel}.`,
          });
          continue;
        }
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
  const expectedProjectManaged = getExpectedProjectManagedBindings(projectNumber);

  const approvedAdminSet = new Set<string>();
  for (const rawAdmin of input.approvedProjectAdmins ?? []) {
    const adminMember = String(rawAdmin || '').trim();
    if (!/^(user|group):[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(adminMember)) {
      findings.push({
        resource: `project:${projectId}`,
        role: 'roles/owner',
        member: adminMember || '<empty>',
        reason: `Invalid approvedProjectAdmins entry '${adminMember}': only explicit user: or group: principals are permitted.`,
      });
      continue;
    }
    approvedAdminSet.add(adminMember);
  }

  // 1. Direct Project-Level IAM Audit (always fail-closed on unexpected/excess/conditional grants)
  for (const binding of input.projectPolicy.bindings ?? []) {
    const role = String(binding.role || '');
    const conditionTitle =
      binding.condition?.title ?? (binding.condition ? '<conditional>' : undefined);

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

      const managedEval = evaluateManagedBindingMatch(
        expectedProjectManaged,
        role,
        member,
        binding.condition
      );
      if (managedEval === 'allowed') {
        continue;
      }
      if (managedEval === 'condition_mismatch') {
        findings.push({
          resource: `project:${projectId}`,
          role,
          member,
          ...(conditionTitle ? { conditionTitle } : {}),
          reason: `Unexpected or mismatched conditional binding on Google-managed agent '${member}' for '${role}'.`,
        });
        continue;
      }
      if (looksLikeGoogleManagedAgent(member, projectNumber)) {
        findings.push({
          resource: `project:${projectId}`,
          role,
          member,
          ...(conditionTitle ? { conditionTitle } : {}),
          reason: `Unexpected role '${role}' on Google-managed service agent '${member}'.`,
        });
        continue;
      }

      if (role === 'roles/owner') {
        if (!approvedAdminSet.has(member)) {
          findings.push({
            resource: `project:${projectId}`,
            role,
            member,
            ...(conditionTitle ? { conditionTitle } : {}),
            reason: `Unapproved project owner '${member}'. Only explicitly allowlisted human/group administrators may hold roles/owner.`,
          });
          continue;
        }
        if (binding.condition) {
          findings.push({
            resource: `project:${projectId}`,
            role,
            member,
            ...(conditionTitle ? { conditionTitle } : {}),
            reason: `Unexpected conditional project owner binding for '${member}'.`,
          });
        }
        continue;
      }

      // Deny-by-default: reject every direct project-level role/member/condition not explicitly allowlisted above
      findings.push({
        resource: `project:${projectId}`,
        role,
        member,
        ...(conditionTitle ? { conditionTitle } : {}),
        reason: binding.condition
          ? `Disallowed conditional project-level role '${role}' for '${member}'.`
          : `Disallowed unexpected project-level role '${role}' for '${member}'.`,
      });
    }
  }

  // 2. Artifact Registry Repository
  auditResourcePolicy(
    `artifactRegistry:projects/${projectId}/locations/${region}/repositories/${artifactRepo}`,
    input.artifactRepoPolicy,
    {
      'roles/artifactregistry.writer': new Set([deployerMember]),
    },
    options.mode,
    findings,
    {
      allowedManagedBindings: [
        {
          role: 'roles/artifactregistry.serviceAgent',
          member: `serviceAccount:service-${projectNumber}@gcp-sa-artifactregistry.iam.gserviceaccount.com`,
          expectedConditionExpression: null,
        },
      ],
    }
  );

  // 3. Service Accounts (deployer WIF, web-rt impersonation, worker-rt impersonation)
  auditResourcePolicy(
    deployerMember,
    input.serviceAccountPolicies?.deployer,
    {
      'roles/iam.workloadIdentityUser': new Set([expectedWifPrincipal]),
    },
    options.mode,
    findings
  );

  auditResourcePolicy(
    webRtMember,
    input.serviceAccountPolicies?.webRuntime,
    {
      'roles/iam.serviceAccountUser': new Set([deployerMember]),
    },
    options.mode,
    findings
  );

  auditResourcePolicy(
    workerRtMember,
    input.serviceAccountPolicies?.workerRuntime,
    {
      'roles/iam.serviceAccountUser': new Set([deployerMember]),
    },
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
      options.mode,
      findings,
      {
        allowedManagedBindings: [
          {
            role: 'roles/secretmanager.serviceAgent',
            member: `serviceAccount:service-${projectNumber}@gcp-sa-secretmanager.iam.gserviceaccount.com`,
            expectedConditionExpression: null,
          },
        ],
      }
    );
  }

  // 5. Cloud Run Services (service-level developer + explicit public/private invoker isolation)
  const runAgentManaged: readonly ExpectedManagedBinding[] = [
    {
      role: 'roles/run.serviceAgent',
      member: `serviceAccount:service-${projectNumber}@serverless-robot-prod.iam.gserviceaccount.com`,
      expectedConditionExpression: null,
    },
  ];

  auditResourcePolicy(
    `cloudRun:exam-portal-web-staging`,
    input.cloudRunPolicies?.web,
    {
      'roles/run.invoker': new Set(['allUsers']),
      'roles/run.developer': new Set([deployerMember]),
    },
    options.mode,
    findings,
    { allowedManagedBindings: runAgentManaged }
  );

  auditResourcePolicy(
    `cloudRun:exam-portal-ingestion-staging`,
    input.cloudRunPolicies?.worker,
    {
      'roles/run.invoker': new Set([deployerMember]),
      'roles/run.developer': new Set([deployerMember]),
    },
    options.mode,
    findings,
    { allowedManagedBindings: runAgentManaged }
  );

  const ancestorEntries = input.ancestorPolicies ?? [];
  let ancestorAuditStatus: AncestorAuditStatus = 'UNVERIFIED_LIMITATION';
  let ancestorFailed = false;
  let allAncestorsInspectable = ancestorEntries.length > 0;

  if (ancestorEntries.length > 0) {
    for (const anc of ancestorEntries) {
      if (!anc.inspectable || !anc.policy) {
        allAncestorsInspectable = false;
        continue;
      }
      for (const binding of anc.policy.bindings ?? []) {
        const role = String(binding.role || '');
        const conditionTitle =
          binding.condition?.title ?? (binding.condition ? '<conditional>' : undefined);
        const disallowedInheritedRole =
          role === 'roles/owner' ||
          role === 'roles/editor' ||
          /^roles\/resourcemanager\./i.test(role) ||
          /^roles\/secretmanager\./i.test(role) ||
          /^roles\/run\./i.test(role) ||
          /^roles\/artifactregistry\./i.test(role) ||
          /^roles\/iam\./i.test(role);

        for (const member of binding.members ?? []) {
          if (
            PUBLIC_MEMBERS.has(member) ||
            member.startsWith('principalSet://') ||
            stagingManagedPrincipals.has(member) ||
            disallowedInheritedRole
          ) {
            ancestorFailed = true;
            findings.push({
              resource: anc.resource,
              role,
              member,
              ...(conditionTitle ? { conditionTitle } : {}),
              reason: `Inherited ancestor IAM binding '${member}' for '${role}' on ${anc.resource} violates least-privilege staging isolation.`,
            });
          }
        }
      }
    }
    if (ancestorFailed) {
      ancestorAuditStatus = 'INSPECTED_FAIL';
    } else if (allAncestorsInspectable) {
      ancestorAuditStatus = 'INSPECTED_PASS';
    }
  }

  return {
    passed: findings.length === 0,
    mode: options.mode,
    findings,
    temporaryExceptions: [
      'staging-supabase-service-role-key shared between exam-portal-staging-web-rt and exam-portal-staging-worker-rt pending PrivateSupabaseStorageClient scoped Storage credentials follow-up.',
    ],
    scopeBoundary: AUDIT_SCOPE_BOUNDARY,
    ancestorAuditStatus,
  };
}
