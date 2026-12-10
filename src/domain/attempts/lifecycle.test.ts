import { describe, expect, it } from 'vitest';
import {
  AttemptExpiredError,
  AttemptLifecycleError,
  AttemptOwnershipError,
  InvalidAttemptInputError,
  InvalidAttemptTransitionError,
  SessionConflictError,
} from './errors';
import {
  createAttempt,
  isAttemptExpired,
  markAttemptEvaluated,
  startAttempt,
  submitAttemptManually,
  submitAttemptOnExpiry,
  validateAttemptSession,
} from './lifecycle';
import type { AttemptState, TimestampInput } from './types';

function makeCreatedAttempt(): AttemptState {
  return createAttempt({
    attemptId: 'attempt-1',
    userId: 'user-1',
    paperVersionId: 'paper-v1',
    durationMinutes: 25,
    createdAt: '2026-12-10T10:00:00.000Z',
  });
}

function makeInProgressAttempt(): AttemptState {
  return startAttempt({
    attempt: makeCreatedAttempt(),
    actorUserId: 'user-1',
    activeSessionToken: 'sess-token-1',
    startedAt: '2026-12-10T10:01:00.000Z',
  }).attempt;
}

function makeSubmittedAttempt(reason: 'USER_SUBMITTED' | 'TIME_EXPIRED' = 'USER_SUBMITTED'): AttemptState {
  const inProgress = makeInProgressAttempt();
  if (reason === 'USER_SUBMITTED') {
    return submitAttemptManually({
      attempt: inProgress,
      actorUserId: 'user-1',
      sessionToken: 'sess-token-1',
      submittedAt: '2026-12-10T10:15:00.000Z',
    }).attempt;
  }
  return submitAttemptOnExpiry({
    attempt: inProgress,
    now: '2026-12-10T10:26:00.000Z',
  }).attempt;
}

function makeEvaluatedAttempt(): AttemptState {
  return markAttemptEvaluated({
    attempt: makeSubmittedAttempt(),
    actorUserId: 'user-1',
    evaluatedAt: '2026-12-10T10:15:01.000Z',
  }).attempt;
}

describe('Attempt lifecycle domain', () => {
  describe('valid state transitions (CREATED -> IN_PROGRESS -> SUBMITTED -> EVALUATED)', () => {
    it('creates an attempt in CREATED status with server-supplied timestamp', () => {
      const attempt = createAttempt({
        attemptId: 'attempt-100',
        userId: 'student-1',
        paperVersionId: 'paper-v2',
        durationMinutes: 150,
        createdAt: '2026-12-10T09:00:00.000Z',
      });

      expect(attempt).toEqual({
        id: 'attempt-100',
        userId: 'student-1',
        paperVersionId: 'paper-v2',
        status: 'CREATED',
        durationMinutes: 150,
        createdAt: '2026-12-10T09:00:00.000Z',
        startedAt: null,
        expiresAt: null,
        submittedAt: null,
        evaluatedAt: null,
        submissionReason: null,
        activeSessionToken: null,
      });
    });

    it('transitions CREATED -> IN_PROGRESS and computes authoritative UTC expiresAt', () => {
      const created = makeCreatedAttempt();
      const transition = startAttempt({
        attempt: created,
        actorUserId: 'user-1',
        activeSessionToken: 'tab-token-abc',
        startedAt: '2026-12-10T10:01:00.000Z',
      });

      expect(transition.previousStatus).toBe('CREATED');
      expect(transition.currentStatus).toBe('IN_PROGRESS');
      expect(transition.occurredAt).toBe('2026-12-10T10:01:00.000Z');
      expect(transition.attempt).toEqual({
        ...created,
        status: 'IN_PROGRESS',
        startedAt: '2026-12-10T10:01:00.000Z',
        expiresAt: '2026-12-10T10:26:00.000Z',
        activeSessionToken: 'tab-token-abc',
      });
    });

    it('caps expiresAt at maxWindowEndsAt when availability window ends earlier than full duration', () => {
      const created = makeCreatedAttempt(); // 25 min duration
      const transition = startAttempt({
        attempt: created,
        actorUserId: 'user-1',
        activeSessionToken: 'tab-token-abc',
        startedAt: '2026-12-10T10:01:00.000Z',
        maxWindowEndsAt: '2026-12-10T10:11:00.000Z',
      });

      expect(transition.attempt.expiresAt).toBe('2026-12-10T10:11:00.000Z');
    });

    it('uses full duration when maxWindowEndsAt is later than startedAt + durationMinutes', () => {
      const created = makeCreatedAttempt();
      const transition = startAttempt({
        attempt: created,
        actorUserId: 'user-1',
        activeSessionToken: 'tab-token-abc',
        startedAt: '2026-12-10T10:01:00.000Z',
        maxWindowEndsAt: '2026-12-10T12:00:00.000Z',
      });

      expect(transition.attempt.expiresAt).toBe('2026-12-10T10:26:00.000Z');
    });

    it('transitions IN_PROGRESS -> SUBMITTED with USER_SUBMITTED on manual submit before expiry', () => {
      const inProgress = makeInProgressAttempt();
      const transition = submitAttemptManually({
        attempt: inProgress,
        actorUserId: 'user-1',
        sessionToken: 'sess-token-1',
        submittedAt: '2026-12-10T10:25:59.999Z',
      });

      expect(transition.previousStatus).toBe('IN_PROGRESS');
      expect(transition.currentStatus).toBe('SUBMITTED');
      expect(transition.occurredAt).toBe('2026-12-10T10:25:59.999Z');
      expect(transition.attempt.submittedAt).toBe('2026-12-10T10:25:59.999Z');
      expect(transition.attempt.submissionReason).toBe('USER_SUBMITTED');
    });

    it('transitions IN_PROGRESS -> SUBMITTED with TIME_EXPIRED on automatic expiry at/after deadline', () => {
      const inProgress = makeInProgressAttempt();
      const transition = submitAttemptOnExpiry({
        attempt: inProgress,
        now: '2026-12-10T10:26:00.000Z',
      });

      expect(transition.previousStatus).toBe('IN_PROGRESS');
      expect(transition.currentStatus).toBe('SUBMITTED');
      expect(transition.occurredAt).toBe('2026-12-10T10:26:00.000Z');
      expect(transition.attempt.submittedAt).toBe('2026-12-10T10:26:00.000Z');
      expect(transition.attempt.submissionReason).toBe('TIME_EXPIRED');
    });

    it('transitions SUBMITTED -> EVALUATED cleanly for both USER_SUBMITTED and TIME_EXPIRED attempts', () => {
      const userSubmitted = makeSubmittedAttempt('USER_SUBMITTED');
      const timeExpired = makeSubmittedAttempt('TIME_EXPIRED');

      const eval1 = markAttemptEvaluated({
        attempt: userSubmitted,
        actorUserId: 'user-1',
        evaluatedAt: '2026-12-10T10:15:02.000Z',
      });
      const eval2 = markAttemptEvaluated({
        attempt: timeExpired,
        evaluatedAt: '2026-12-10T10:26:02.000Z',
      });

      expect(eval1.previousStatus).toBe('SUBMITTED');
      expect(eval1.currentStatus).toBe('EVALUATED');
      expect(eval1.attempt.evaluatedAt).toBe('2026-12-10T10:15:02.000Z');
      expect(eval1.attempt.submissionReason).toBe('USER_SUBMITTED');

      expect(eval2.currentStatus).toBe('EVALUATED');
      expect(eval2.attempt.submissionReason).toBe('TIME_EXPIRED');
    });
  });

  describe('server-authoritative expiry boundary (now >= expiresAt, zero grace period)', () => {
    it.each([
      {
        name: '1ms before deadline (now < expiresAt)',
        now: '2026-12-10T10:25:59.999Z',
        expectedExpired: false,
      },
      {
        name: 'exact deadline boundary (now === expiresAt)',
        now: '2026-12-10T10:26:00.000Z',
        expectedExpired: true,
      },
      {
        name: '1ms after deadline (now > expiresAt)',
        now: '2026-12-10T10:26:00.001Z',
        expectedExpired: true,
      },
      {
        name: 'equivalent timezone offset timestamp at exact deadline',
        now: '2026-12-10T15:56:00.000+05:30',
        expectedExpired: true,
      },
    ])('evaluates isAttemptExpired cleanly: $name', ({ now, expectedExpired }) => {
      const inProgress = makeInProgressAttempt(); // expiresAt: 2026-12-10T10:26:00.000Z
      expect(isAttemptExpired(inProgress, now)).toBe(expectedExpired);
    });

    it('rejects manual submission at exact deadline boundary (zero grace period)', () => {
      const inProgress = makeInProgressAttempt();

      expect(() =>
        submitAttemptManually({
          attempt: inProgress,
          actorUserId: 'user-1',
          sessionToken: 'sess-token-1',
          submittedAt: '2026-12-10T10:26:00.000Z',
        })
      ).toThrow(AttemptExpiredError);
    });

    it('rejects manual submission after deadline so expired attempts cannot be recorded as USER_SUBMITTED', () => {
      const inProgress = makeInProgressAttempt();

      expect(() =>
        submitAttemptManually({
          attempt: inProgress,
          actorUserId: 'user-1',
          sessionToken: 'sess-token-1',
          submittedAt: '2026-12-10T10:26:05.000Z',
        })
      ).toThrow(AttemptExpiredError);
    });

    it('rejects session validation at or after deadline', () => {
      const inProgress = makeInProgressAttempt();

      expect(() =>
        validateAttemptSession({
          attempt: inProgress,
          actorUserId: 'user-1',
          sessionToken: 'sess-token-1',
          now: '2026-12-10T10:25:59.999Z',
        })
      ).not.toThrow();

      expect(() =>
        validateAttemptSession({
          attempt: inProgress,
          actorUserId: 'user-1',
          sessionToken: 'sess-token-1',
          now: '2026-12-10T10:26:00.000Z',
        })
      ).toThrow(AttemptExpiredError);
    });

    it('rejects starting an attempt when exam availability window has already ended', () => {
      const created = makeCreatedAttempt();

      expect(() =>
        startAttempt({
          attempt: created,
          actorUserId: 'user-1',
          activeSessionToken: 'sess-1',
          startedAt: '2026-12-10T10:05:00.000Z',
          maxWindowEndsAt: '2026-12-10T10:05:00.000Z',
        })
      ).toThrow(AttemptExpiredError);
    });

    it('rejects automatic expiry submission before expiresAt is reached', () => {
      const inProgress = makeInProgressAttempt();

      expect(() =>
        submitAttemptOnExpiry({
          attempt: inProgress,
          now: '2026-12-10T10:25:59.999Z',
        })
      ).toThrow(InvalidAttemptTransitionError);
    });
  });

  describe('invalid state transitions, repeated submissions, and reopen prevention', () => {
    it.each([
      {
        name: 'CREATED -> manual submit',
        run: () =>
          submitAttemptManually({
            attempt: makeCreatedAttempt(),
            actorUserId: 'user-1',
            sessionToken: 'sess-token-1',
            submittedAt: '2026-12-10T10:05:00.000Z',
          }),
      },
      {
        name: 'CREATED -> expiry submit',
        run: () =>
          submitAttemptOnExpiry({
            attempt: makeCreatedAttempt(),
            now: '2026-12-10T10:30:00.000Z',
          }),
      },
      {
        name: 'CREATED -> evaluate',
        run: () =>
          markAttemptEvaluated({
            attempt: makeCreatedAttempt(),
            evaluatedAt: '2026-12-10T10:05:00.000Z',
          }),
      },
      {
        name: 'CREATED -> validateAttemptSession',
        run: () =>
          validateAttemptSession({
            attempt: makeCreatedAttempt(),
            actorUserId: 'user-1',
            sessionToken: 'sess-token-1',
            now: '2026-12-10T10:05:00.000Z',
          }),
      },
      {
        name: 'IN_PROGRESS -> start (re-starting active attempt)',
        run: () =>
          startAttempt({
            attempt: makeInProgressAttempt(),
            actorUserId: 'user-1',
            activeSessionToken: 'sess-token-2',
            startedAt: '2026-12-10T10:02:00.000Z',
          }),
      },
      {
        name: 'IN_PROGRESS -> evaluate (skipping SUBMITTED)',
        run: () =>
          markAttemptEvaluated({
            attempt: makeInProgressAttempt(),
            evaluatedAt: '2026-12-10T10:05:00.000Z',
          }),
      },
      {
        name: 'SUBMITTED -> start (cannot reopen submitted attempt)',
        run: () =>
          startAttempt({
            attempt: makeSubmittedAttempt(),
            actorUserId: 'user-1',
            activeSessionToken: 'sess-token-2',
            startedAt: '2026-12-10T10:20:00.000Z',
          }),
      },
      {
        name: 'SUBMITTED -> manual submit (repeated manual submission)',
        run: () =>
          submitAttemptManually({
            attempt: makeSubmittedAttempt(),
            actorUserId: 'user-1',
            sessionToken: 'sess-token-1',
            submittedAt: '2026-12-10T10:16:00.000Z',
          }),
      },
      {
        name: 'SUBMITTED -> expiry submit (repeated expiry after submission)',
        run: () =>
          submitAttemptOnExpiry({
            attempt: makeSubmittedAttempt(),
            now: '2026-12-10T10:30:00.000Z',
          }),
      },
      {
        name: 'SUBMITTED -> validateAttemptSession',
        run: () =>
          validateAttemptSession({
            attempt: makeSubmittedAttempt(),
            actorUserId: 'user-1',
            sessionToken: 'sess-token-1',
            now: '2026-12-10T10:16:00.000Z',
          }),
      },
      {
        name: 'EVALUATED -> start (cannot reopen evaluated attempt)',
        run: () =>
          startAttempt({
            attempt: makeEvaluatedAttempt(),
            actorUserId: 'user-1',
            activeSessionToken: 'sess-token-2',
            startedAt: '2026-12-10T10:20:00.000Z',
          }),
      },
      {
        name: 'EVALUATED -> manual submit (repeated submission after evaluation)',
        run: () =>
          submitAttemptManually({
            attempt: makeEvaluatedAttempt(),
            actorUserId: 'user-1',
            sessionToken: 'sess-token-1',
            submittedAt: '2026-12-10T10:20:00.000Z',
          }),
      },
      {
        name: 'EVALUATED -> expiry submit (cannot re-submit evaluated attempt)',
        run: () =>
          submitAttemptOnExpiry({
            attempt: makeEvaluatedAttempt(),
            now: '2026-12-10T10:30:00.000Z',
          }),
      },
      {
        name: 'EVALUATED -> evaluate (duplicate evaluation transition)',
        run: () =>
          markAttemptEvaluated({
            attempt: makeEvaluatedAttempt(),
            evaluatedAt: '2026-12-10T10:21:00.000Z',
          }),
      },
    ])('throws InvalidAttemptTransitionError for $name', ({ run }) => {
      expect(run).toThrow(InvalidAttemptTransitionError);
    });
  });

  describe('ownership and session conflict validation', () => {
    it('rejects operations by a different user with AttemptOwnershipError', () => {
      const created = makeCreatedAttempt();
      const inProgress = makeInProgressAttempt();
      const submitted = makeSubmittedAttempt();

      expect(() =>
        startAttempt({
          attempt: created,
          actorUserId: 'attacker-user',
          activeSessionToken: 'sess-1',
          startedAt: '2026-12-10T10:01:00.000Z',
        })
      ).toThrow(AttemptOwnershipError);

      expect(() =>
        validateAttemptSession({
          attempt: inProgress,
          actorUserId: 'attacker-user',
          sessionToken: 'sess-token-1',
          now: '2026-12-10T10:10:00.000Z',
        })
      ).toThrow(AttemptOwnershipError);

      expect(() =>
        submitAttemptManually({
          attempt: inProgress,
          actorUserId: 'attacker-user',
          sessionToken: 'sess-token-1',
          submittedAt: '2026-12-10T10:10:00.000Z',
        })
      ).toThrow(AttemptOwnershipError);

      expect(() =>
        submitAttemptOnExpiry({
          attempt: inProgress,
          actorUserId: 'attacker-user',
          now: '2026-12-10T10:26:00.000Z',
        })
      ).toThrow(AttemptOwnershipError);

      expect(() =>
        markAttemptEvaluated({
          attempt: submitted,
          actorUserId: 'attacker-user',
          evaluatedAt: '2026-12-10T10:20:00.000Z',
        })
      ).toThrow(AttemptOwnershipError);
    });

    it('rejects stale or mismatched session tokens with SessionConflictError', () => {
      const inProgress = makeInProgressAttempt();

      expect(() =>
        validateAttemptSession({
          attempt: inProgress,
          actorUserId: 'user-1',
          sessionToken: 'stale-tab-token',
          now: '2026-12-10T10:10:00.000Z',
        })
      ).toThrow(SessionConflictError);

      expect(() =>
        submitAttemptManually({
          attempt: inProgress,
          actorUserId: 'user-1',
          sessionToken: 'stale-tab-token',
          submittedAt: '2026-12-10T10:10:00.000Z',
        })
      ).toThrow(SessionConflictError);

      expect(() =>
        submitAttemptManually({
          attempt: inProgress,
          actorUserId: 'user-1',
          sessionToken: '   ',
          submittedAt: '2026-12-10T10:10:00.000Z',
        })
      ).toThrow(SessionConflictError);

      expect(() =>
        submitAttemptOnExpiry({
          attempt: inProgress,
          sessionToken: 'stale-tab-token',
          now: '2026-12-10T10:26:00.000Z',
        })
      ).toThrow(SessionConflictError);
    });
  });

  describe('input, duration, and timestamp validation', () => {
    it.each([0, -10, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
      'rejects invalid durationMinutes (%s)',
      (durationMinutes) => {
        expect(() =>
          createAttempt({
            attemptId: 'attempt-1',
            userId: 'user-1',
            paperVersionId: 'paper-v1',
            durationMinutes,
            createdAt: '2026-12-10T10:00:00.000Z',
          })
        ).toThrow(InvalidAttemptInputError);
      }
    );

    it.each<TimestampInput | unknown>([
      '',
      '   ',
      'not-a-timestamp',
      '2026-12-10T10:00:00', // missing timezone offset
      '2026-02-30T10:00:00Z', // invalid calendar date
      new Date('invalid'),
      null,
      undefined,
      1765360800000,
    ])('rejects missing or malformed timestamp (%p)', (badTimestamp) => {
      expect(() =>
        createAttempt({
          attemptId: 'attempt-1',
          userId: 'user-1',
          paperVersionId: 'paper-v1',
          durationMinutes: 25,
          createdAt: badTimestamp as TimestampInput,
        })
      ).toThrow(InvalidAttemptInputError);
    });

    it('accepts valid Date objects and normalizes to UTC ISO strings', () => {
      const attempt = createAttempt({
        attemptId: 'attempt-date',
        userId: 'user-1',
        paperVersionId: 'paper-v1',
        durationMinutes: 10,
        createdAt: new Date('2026-12-10T10:00:00.000Z'),
      });

      expect(attempt.createdAt).toBe('2026-12-10T10:00:00.000Z');
    });

    it('rejects chronological inversions and missing/blank identifiers', () => {
      const created = makeCreatedAttempt();
      const inProgress = makeInProgressAttempt();
      const submitted = makeSubmittedAttempt();

      expect(() =>
        createAttempt({
          attemptId: '   ',
          userId: 'user-1',
          paperVersionId: 'paper-v1',
          durationMinutes: 25,
          createdAt: '2026-12-10T10:00:00.000Z',
        })
      ).toThrow(InvalidAttemptInputError);

      expect(() =>
        startAttempt({
          attempt: created,
          actorUserId: 'user-1',
          activeSessionToken: '   ',
          startedAt: '2026-12-10T10:01:00.000Z',
        })
      ).toThrow(InvalidAttemptInputError);

      // startedAt before createdAt
      expect(() =>
        startAttempt({
          attempt: created,
          actorUserId: 'user-1',
          activeSessionToken: 'sess-1',
          startedAt: '2026-12-10T09:59:59.000Z',
        })
      ).toThrow(InvalidAttemptInputError);

      // submittedAt before startedAt
      expect(() =>
        submitAttemptManually({
          attempt: inProgress,
          actorUserId: 'user-1',
          sessionToken: 'sess-token-1',
          submittedAt: '2026-12-10T10:00:59.000Z',
        })
      ).toThrow(InvalidAttemptInputError);

      // evaluatedAt before submittedAt
      expect(() =>
        markAttemptEvaluated({
          attempt: submitted,
          evaluatedAt: '2026-12-10T10:14:59.000Z',
        })
      ).toThrow(InvalidAttemptInputError);

      // Missing expiresAt on corrupted attempt
      expect(() =>
        isAttemptExpired({ expiresAt: null }, '2026-12-10T10:26:00.000Z')
      ).toThrow(InvalidAttemptInputError);
    });
  });

  describe('immutability and determinism guarantees', () => {
    it('returns new frozen attempt objects without mutating inputs', () => {
      const created = makeCreatedAttempt();
      const startResult = startAttempt({
        attempt: created,
        actorUserId: 'user-1',
        activeSessionToken: 'sess-token-1',
        startedAt: '2026-12-10T10:01:00.000Z',
      });

      expect(Object.isFrozen(created)).toBe(true);
      expect(Object.isFrozen(startResult)).toBe(true);
      expect(Object.isFrozen(startResult.attempt)).toBe(true);
      expect(startResult.attempt).not.toBe(created);
      expect(created.status).toBe('CREATED');
      expect(created.startedAt).toBeNull();

      const submitResult = submitAttemptManually({
        attempt: startResult.attempt,
        actorUserId: 'user-1',
        sessionToken: 'sess-token-1',
        submittedAt: '2026-12-10T10:10:00.000Z',
      });

      expect(submitResult.attempt).not.toBe(startResult.attempt);
      expect(startResult.attempt.status).toBe('IN_PROGRESS');
      expect(startResult.attempt.submittedAt).toBeNull();
      expect(submitResult).toBeInstanceOf(Object);
    });

    it('exposes typed base AttemptLifecycleError class for domain errors', () => {
      try {
        submitAttemptManually({
          attempt: makeInProgressAttempt(),
          actorUserId: 'user-1',
          sessionToken: 'wrong',
          submittedAt: '2026-12-10T10:10:00.000Z',
        });
        expect.fail('Expected SessionConflictError');
      } catch (err) {
        expect(err).toBeInstanceOf(AttemptLifecycleError);
        expect((err as AttemptLifecycleError).code).toBe('SESSION_CONFLICT');
      }
    });
  });
});
