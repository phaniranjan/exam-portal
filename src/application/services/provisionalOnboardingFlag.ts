/**
 * Canonical OD-PRD-01 provisional onboarding gate shared by guardian and student auth.
 * Remains disabled unless EXAM_PORTAL_ALLOW_PROVISIONAL_ONBOARDING is explicitly set to 'true'.
 */
export function isProvisionalOnboardingEnabled(): boolean {
  return process.env.EXAM_PORTAL_ALLOW_PROVISIONAL_ONBOARDING === 'true';
}
