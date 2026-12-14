import 'server-only';
import { redactSensitiveLogText } from '@/lib/safeLogging';
import { buildTelemetryHeaders } from '@/src/infrastructure/config/runtimeConfig';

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
const TELEMETRY_TIMEOUT_MS = 1000;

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

export async function exportOperationalEventIfConfigured(
  event: RecordedOperationalEvent
): Promise<boolean> {
  const webhookUrl = process.env.OBSERVABILITY_WEBHOOK_URL?.trim();
  if (!webhookUrl) {
    return false;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(webhookUrl);
  } catch {
    return false;
  }
  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    return false;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TELEMETRY_TIMEOUT_MS);

  try {
    const res = await fetch(parsedUrl.toString(), {
      method: 'POST',
      headers: buildTelemetryHeaders(process.env.OBSERVABILITY_BEARER_TOKEN),
      body: JSON.stringify({
        service: 'exam-portal',
        environment: process.env.APP_ENV?.trim() || process.env.NODE_ENV || 'development',
        commitSha:
          process.env.GIT_COMMIT_SHA?.trim() ||
          process.env.NEXT_PUBLIC_APP_COMMIT_SHA?.trim() ||
          null,
        event: {
          timestamp: event.timestamp,
          category: event.category,
          ...(event.route ? { route: redactSensitiveLogText(event.route).slice(0, 120) } : {}),
          detail: redactSensitiveLogText(event.detail).slice(0, 240),
        },
      }),
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

export function recordOperationalEvent(input: {
  readonly category: OperationalEventCategory;
  readonly route?: string;
  readonly detail: string;
}): RecordedOperationalEvent {
  counters[input.category] += 1;
  const recorded: RecordedOperationalEvent = {
    timestamp: new Date().toISOString(),
    category: input.category,
    ...(input.route ? { route: input.route } : {}),
    detail: redactSensitiveLogText(input.detail).slice(0, 240),
  };
  recentEvents.push(recorded);
  if (recentEvents.length > MAX_RECENT_EVENTS) {
    recentEvents.shift();
  }
  if (process.env.OBSERVABILITY_WEBHOOK_URL?.trim()) {
    void exportOperationalEventIfConfigured(recorded).catch(() => {});
  }
  return recorded;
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
