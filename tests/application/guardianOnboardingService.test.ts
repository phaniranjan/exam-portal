import { describe, expect, it } from 'vitest';
import {
  GuardianForbiddenError,
  GuardianOnboardingService,
  InvalidGuardianInputError,
  OnboardingDisabledError,
  type GuardianAccountRecord,
  type GuardianOnboardingRepository,
  type GuardianProvisionedStudentRecord,
} from '@/src/application/services/guardianOnboardingService';
import type {
  ConsentRecord,
  GuardianStudentLink,
  UserRoleType,
} from '@/src/domain/identity';

function createInMemoryGuardianRepo(): {
  repo: GuardianOnboardingRepository;
  profiles: Map<string, GuardianAccountRecord>;
  roles: Map<string, Set<UserRoleType>>;
  links: GuardianStudentLink[];
  consents: ConsentRecord[];
  activeStudentSessions: Map<string, number>;
  auditEvents: Array<{ targetUserId: string; actorUserId: string; eventType: string }>;
} {
  const profiles = new Map<string, GuardianAccountRecord>();
  const roles = new Map<string, Set<UserRoleType>>();
  const links: GuardianStudentLink[] = [];
  const consents: ConsentRecord[] = [];
  const activeStudentSessions = new Map<string, number>();
  const auditEvents: Array<{ targetUserId: string; actorUserId: string; eventType: string }> = [];
  let seq = 1;

  const repo: GuardianOnboardingRepository = {
    async ensureGuardianProfileTx(input) {
      const existingBySubject = Array.from(profiles.values()).find(
        (p) => p.authProvider === 'supabase_auth' && p.externalSubjectId === input.externalSubjectId
      );
      const existing = existingBySubject ?? profiles.get(input.preferredProfileId);
      if (existing) {
        if (existing.accountType !== 'guardian') {
          throw new GuardianForbiddenError('Existing non-guardian profile cannot onboard as guardian.');
        }
        if (existing.accountStatus === 'deactivated' || existing.accountStatus === 'erased') {
          throw new GuardianForbiddenError('Deactivated or erased guardian account cannot be used.');
        }
        const roleSet = roles.get(existing.id) ?? new Set<UserRoleType>();
        roleSet.add('guardian');
        roles.set(existing.id, roleSet);
        const updated: GuardianAccountRecord = {
          ...existing,
          displayName: input.updateDisplayName ? input.displayName : existing.displayName,
          updatedAt: '2026-12-11T15:00:00.000Z',
        };
        profiles.set(updated.id, updated);
        return {
          profile: updated,
          roles: Array.from(roleSet),
          created: false,
        };
      }

      const id = input.preferredProfileId;
      const now = '2026-12-11T15:00:00.000Z';
      const createdProfile: GuardianAccountRecord = {
        id,
        accountType: 'guardian',
        authProvider: 'supabase_auth',
        externalSubjectId: input.externalSubjectId,
        displayName: input.displayName,
        accountStatus: 'active',
        createdAt: now,
        updatedAt: now,
      };
      profiles.set(id, createdProfile);
      const roleSet = new Set<UserRoleType>(['guardian']);
      roles.set(id, roleSet);
      return {
        profile: createdProfile,
        roles: ['guardian'],
        created: true,
      };
    },

    async getGuardianProfile(guardianUserId) {
      const profile = profiles.get(guardianUserId) ?? null;
      if (!profile) return null;
      return {
        profile,
        roles: Array.from(roles.get(guardianUserId) ?? []),
      };
    },

    async listLinkedStudents(guardianUserId) {
      const activeLinks = links.filter(
        (l) => l.guardianUserId === guardianUserId && l.status === 'active'
      );
      return activeLinks.map((link): GuardianProvisionedStudentRecord => {
        const student = profiles.get(link.studentUserId)!;
        const latestConsent = [...consents]
          .filter((c) => c.studentUserId === link.studentUserId && c.guardianUserId === guardianUserId)
          .sort((a, b) => b.grantedAt.localeCompare(a.grantedAt))[0]!;

        return {
          studentId: student.id,
          displayName: student.displayName,
          targetClass: student.targetClass ?? null,
          birthYear: student.birthYear ?? null,
          accountStatus: student.accountStatus,
          relationshipLabel: link.relationshipLabel,
          linkStatus: link.status,
          consent: latestConsent,
        };
      });
    },

    async provisionStudentTx(input) {
      const guard = profiles.get(input.guardianUserId);
      const guardRoles = roles.get(input.guardianUserId);
      if (!guard || guard.accountType !== 'guardian' || !guardRoles?.has('guardian')) {
        throw new GuardianForbiddenError('Active guardian role required.');
      }

      const now = `2026-12-11T15:0${seq}:00.000Z`;
      const studentId = `stu-${seq}`;
      const linkId = `link-${seq}`;
      const consentId = `cons-${seq}`;
      seq += 1;

      const studentProfile: GuardianAccountRecord = {
        id: studentId,
        accountType: 'student',
        authProvider: 'local_pin',
        externalSubjectId: null,
        displayName: input.displayName,
        targetClass: input.targetClass,
        birthYear: input.birthYear,
        accountStatus: 'pending_consent',
        createdAt: now,
        updatedAt: now,
      };
      profiles.set(studentId, studentProfile);
      roles.set(studentId, new Set<UserRoleType>(['student']));

      const link: GuardianStudentLink = {
        id: linkId,
        guardianUserId: input.guardianUserId,
        studentUserId: studentId,
        relationshipLabel: input.relationshipLabel,
        status: 'active',
        linkedAt: now,
        revokedAt: null,
      };
      links.push(link);

      const consent: ConsentRecord = {
        id: consentId,
        studentUserId: studentId,
        guardianUserId: input.guardianUserId,
        consentVersion: input.consentVersion,
        verificationMethod: input.verificationMethod,
        legalAssuranceLevel: 'provisional_non_statutory',
        consentStatus: 'granted',
        grantedAt: now,
        withdrawnAt: null,
        withdrawalReason: null,
        evidenceMetadata: input.evidenceMetadata,
      };
      consents.push(consent);

      auditEvents.push({
        targetUserId: studentId,
        actorUserId: input.guardianUserId,
        eventType: 'CONSENT_GRANTED',
      });

      return {
        studentId,
        displayName: studentProfile.displayName,
        targetClass: studentProfile.targetClass ?? null,
        birthYear: studentProfile.birthYear ?? null,
        accountStatus: studentProfile.accountStatus,
        relationshipLabel: link.relationshipLabel,
        linkStatus: link.status,
        consent,
      };
    },

    async captureProvisionalConsentTx(input) {
      const link = links.find(
        (l) =>
          l.guardianUserId === input.guardianUserId &&
          l.studentUserId === input.studentUserId &&
          l.status === 'active'
      );
      if (!link) {
        throw new GuardianForbiddenError('Guardian is not actively linked to this student account.');
      }

      const now = `2026-12-11T15:1${seq}:00.000Z`;
      const consent: ConsentRecord = {
        id: `cons-${seq}`,
        studentUserId: input.studentUserId,
        guardianUserId: input.guardianUserId,
        consentVersion: input.consentVersion,
        verificationMethod: input.verificationMethod,
        legalAssuranceLevel: 'provisional_non_statutory',
        consentStatus: 'granted',
        grantedAt: now,
        withdrawnAt: null,
        withdrawalReason: null,
        evidenceMetadata: input.evidenceMetadata,
      };
      seq += 1;
      consents.push(consent);
      auditEvents.push({
        targetUserId: input.studentUserId,
        actorUserId: input.guardianUserId,
        eventType: 'CONSENT_GRANTED',
      });
      return consent;
    },

    async withdrawChildConsentTx(input) {
      const link = links.find(
        (l) =>
          l.guardianUserId === input.guardianUserId &&
          l.studentUserId === input.studentUserId &&
          l.status === 'active'
      );
      if (!link) {
        throw new GuardianForbiddenError('Guardian is not actively linked to this student account.');
      }

      const targetIdx = consents.findLastIndex(
        (c) =>
          c.guardianUserId === input.guardianUserId &&
          c.studentUserId === input.studentUserId &&
          c.consentStatus === 'granted'
      );
      if (targetIdx < 0) {
        throw new InvalidGuardianInputError('No active granted consent record exists to withdraw.');
      }

      const existing = consents[targetIdx]!;
      const updated: ConsentRecord = {
        ...existing,
        consentStatus: 'withdrawn',
        withdrawnAt: '2026-12-11T15:30:00.000Z',
        withdrawalReason: input.reason ?? null,
      };
      consents[targetIdx] = updated;
      activeStudentSessions.set(input.studentUserId, 0);
      auditEvents.push({
        targetUserId: input.studentUserId,
        actorUserId: input.guardianUserId,
        eventType: 'CONSENT_WITHDRAWN',
      });
      return updated;
    },
  };

  return { repo, profiles, roles, links, consents, activeStudentSessions, auditEvents };
}

describe('Phase 2.2 GuardianOnboardingService (TDD)', () => {
  it('blocks student provisioning and consent capture by default until OD-PRD-01 / provisional gate is explicitly enabled', async () => {
    const { repo } = createInMemoryGuardianRepo();
    const gatedOffService = new GuardianOnboardingService(repo, {
      provisionalOnboardingEnabled: false,
    });

    const guardian = await gatedOffService.ensureVerifiedGuardianProfile({
      authUserId: 'guard-1',
      emailVerified: true,
      displayName: 'Parent One',
    });
    expect(guardian.roles).toEqual(['guardian']);

    await expect(
      gatedOffService.provisionStudent({
        guardianUserId: 'guard-1',
        emailVerified: true,
        displayName: 'Aarav',
        targetClass: 6,
        birthYear: 2015,
        relationshipLabel: 'parent',
        consentVersion: 'v1.0',
        verificationMethod: 'email_possession_attestation',
      })
    ).rejects.toThrow(OnboardingDisabledError);
  });

  it('rejects unverified guardian emails and non-guardian existing profiles', async () => {
    const { repo, profiles } = createInMemoryGuardianRepo();
    const service = new GuardianOnboardingService(repo, {
      provisionalOnboardingEnabled: true,
    });

    await expect(
      service.ensureVerifiedGuardianProfile({
        authUserId: 'guard-unverified',
        emailVerified: false,
        displayName: 'Unverified Parent',
      })
    ).rejects.toThrow(GuardianForbiddenError);

    profiles.set('stu-existing', {
      id: 'stu-existing',
      accountType: 'student',
      authProvider: 'local_pin',
      externalSubjectId: null,
      displayName: 'Student Only',
      targetClass: 6,
      birthYear: 2015,
      accountStatus: 'active',
      createdAt: '2026-12-11T14:00:00.000Z',
      updatedAt: '2026-12-11T14:00:00.000Z',
    });

    await expect(
      service.ensureVerifiedGuardianProfile({
        authUserId: 'stu-existing',
        emailVerified: true,
        displayName: 'Trying Escalation',
      })
    ).rejects.toThrow(GuardianForbiddenError);
  });

  it('provisions multiple children under one guardian with provisional consent only and rejects statutory_dpdp_verified or secret PII', async () => {
    const { repo, auditEvents } = createInMemoryGuardianRepo();
    const service = new GuardianOnboardingService(repo, {
      provisionalOnboardingEnabled: true,
    });

    await service.ensureVerifiedGuardianProfile({
      authUserId: 'guard-1',
      emailVerified: true,
      displayName: 'Parent One',
    });

    const child1 = await service.provisionStudent({
      guardianUserId: 'guard-1',
      emailVerified: true,
      displayName: 'Child One',
      targetClass: 6,
      birthYear: 2015,
      relationshipLabel: 'parent',
      consentVersion: 'v1.0',
      verificationMethod: 'email_possession_attestation',
      evidenceMetadata: { channel: 'guardian_portal' },
    });

    const child2 = await service.provisionStudent({
      guardianUserId: 'guard-1',
      emailVerified: true,
      displayName: 'Child Two',
      targetClass: 9,
      birthYear: 2012,
      relationshipLabel: 'legal_guardian',
      consentVersion: 'v1.0',
      verificationMethod: 'statutory_dpdp_pending',
    });

    expect(child1.accountStatus).toBe('pending_consent');
    expect(child1.consent.legalAssuranceLevel).toBe('provisional_non_statutory');
    expect(child2.consent.legalAssuranceLevel).toBe('provisional_non_statutory');
    expect(auditEvents).toHaveLength(2);

    const children = await service.listStudents('guard-1', true);
    expect(children.map((c) => c.displayName)).toEqual(['Child One', 'Child Two']);

    // Reject claiming statutory verification in Phase 2.2
    await expect(
      service.provisionStudent({
        guardianUserId: 'guard-1',
        emailVerified: true,
        displayName: 'Child Three',
        targetClass: 6,
        relationshipLabel: 'parent',
        consentVersion: 'v1.0',
        verificationMethod: 'statutory_dpdp_verified' as unknown as 'email_possession_attestation',
      })
    ).rejects.toThrow(GuardianForbiddenError);

    // Reject secret keys in evidenceMetadata
    await expect(
      service.provisionStudent({
        guardianUserId: 'guard-1',
        emailVerified: true,
        displayName: 'Child Four',
        targetClass: 6,
        relationshipLabel: 'parent',
        consentVersion: 'v1.0',
        verificationMethod: 'email_possession_attestation',
        evidenceMetadata: { rawPin: '482915' },
      })
    ).rejects.toThrow(InvalidGuardianInputError);
  });

  it('enforces strict cross-guardian isolation on listing, consent capture, and withdrawal', async () => {
    const { repo, activeStudentSessions } = createInMemoryGuardianRepo();
    const service = new GuardianOnboardingService(repo, {
      provisionalOnboardingEnabled: true,
    });

    await service.ensureVerifiedGuardianProfile({
      authUserId: 'guard-A',
      emailVerified: true,
      displayName: 'Guardian A',
    });
    await service.ensureVerifiedGuardianProfile({
      authUserId: 'guard-B',
      emailVerified: true,
      displayName: 'Guardian B',
    });

    const childA = await service.provisionStudent({
      guardianUserId: 'guard-A',
      emailVerified: true,
      displayName: 'Child A',
      targetClass: 6,
      relationshipLabel: 'parent',
      consentVersion: 'v1.0',
      verificationMethod: 'email_possession_attestation',
    });
    activeStudentSessions.set(childA.id, 2);

    // Guardian B sees 0 children
    expect(await service.listStudents('guard-B', true)).toEqual([]);

    // Guardian B cannot capture consent or withdraw consent for Guardian A's child
    await expect(
      service.captureProvisionalConsent({
        guardianUserId: 'guard-B',
        emailVerified: true,
        studentUserId: childA.id,
        consentVersion: 'v1.1',
        verificationMethod: 'email_possession_attestation',
      })
    ).rejects.toThrow(GuardianForbiddenError);

    await expect(
      service.withdrawChildConsent({
        guardianUserId: 'guard-B',
        emailVerified: true,
        studentUserId: childA.id,
        reason: 'Cross-tenant attempt',
      })
    ).rejects.toThrow(GuardianForbiddenError);

    // Owning Guardian A withdraws consent cleanly and sessions are revoked
    const withdrawn = await service.withdrawChildConsent({
      guardianUserId: 'guard-A',
      emailVerified: true,
      studentUserId: childA.id,
      reason: 'Parent pause',
    });
    expect(withdrawn.consentStatus).toBe('withdrawn');
    expect(activeStudentSessions.get(childA.id)).toBe(0);
  });
});
