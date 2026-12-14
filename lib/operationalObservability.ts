import 'server-only';
import { redactSensitiveLogText } from '@/lib/safeLogging';

export type OperationalEventCategory =
  | 'auth_failure'
  | 'rate_limited'
  | 'lockout'
  | 'session_revoked_or_invalid'
  | 'csrf_blocked'
  | 'payload_too_large'
  | 'sync_failure'
  | 'submit_failure'
  | 'unexpected_server_error';

export interface RecordedOperationalEvent {
  readonly timestamp: string;
  readonly category: OperationalEventCategory;
  readonly route?: string;
  readonly detail: string;
}

const MAX_RECENT_EVENTS = 100;

const counters: Record<OperationalEventCategory, number> = {
  auth_failure: 0,
  rate_limited: 0,
  lockout: 0,
  session_revoked_or_invalid: 0,
  csrf_blocked: 0,
  payload_too_large: 0,
  sync_failure: 0,
  submit_failure: 0,
  unexpected_server_error: 0,
};

const recentEvents: RecordedOperationalEvent[] = [];

export function recordOperationalEvent(input: {
  readonly category: OperationalEventCategory;
  readonly route?: string;
  readonly detail: string;
}): void {
  counters[input.category] += 1;
  recentEvents.push({
    timestamp: new Date().toISOString(),
    category: input.category,
    ...(input.route ? { route: input.route } : {}),
    detail: redactSensitiveLogText(input.detail).slice(0, 240),
  });
  if (recentEvents.length > MAX_RECENT_EVENTS) {
    recentEvents.shift();
  }
}

export function getObservabilitySnapshot(): {
  readonly counters: Readonly<Record<OperationalEventCategory, number>>;
  readonly recentEvents: readonly RecordedOperationalEvent[];
} {
  return {
    counters: { ...counters },
    recentEvents: [...recentEvents],
  };
}

export function resetObservabilityCountersForTests(): void {
  for (const key of Object.keys(counters) as OperationalEventCategory[]) {
    counters[key] = 0;
  }
  recentEvents.length = 0;
}
