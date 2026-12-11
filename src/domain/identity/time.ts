import { InvalidIdentityInputError } from './errors';
import type { TimestampInput } from './types';

const ISO_WITH_TZ_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;

const MS_PER_MINUTE = 60_000;

export interface ParsedTimestamp {
  readonly epochMs: number;
  readonly iso: string;
}

export function assertNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidIdentityInputError(`${fieldName} must be a non-empty string.`);
  }
  return value.trim();
}

export function parseTimestamp(value: TimestampInput, fieldName: string): ParsedTimestamp {
  if (value instanceof Date) {
    const epochMs = value.getTime();
    if (!Number.isFinite(epochMs)) {
      throw new InvalidIdentityInputError(`${fieldName} must be a valid Date.`);
    }
    return { epochMs, iso: new Date(epochMs).toISOString() };
  }

  if (typeof value !== 'string') {
    throw new InvalidIdentityInputError(
      `${fieldName} must be an ISO-8601 timestamp string with timezone or a valid Date.`
    );
  }

  const trimmed = value.trim();
  const match = ISO_WITH_TZ_REGEX.exec(trimmed);
  if (!match) {
    throw new InvalidIdentityInputError(
      `${fieldName} must be a valid ISO-8601 timestamp including UTC 'Z' or offset.`
    );
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fraction = match[7] ?? '';
  const tzToken = match[8];
  const tzSign = match[9];
  const tzHour = match[10] ? Number(match[10]) : 0;
  const tzMinute = match[11] ? Number(match[11]) : 0;

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    tzHour > 23 ||
    tzMinute > 59
  ) {
    throw new InvalidIdentityInputError(`${fieldName} contains out-of-range date/time components.`);
  }

  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    throw new InvalidIdentityInputError(`${fieldName} represents a non-existent calendar date.`);
  }

  const millis = Number((fraction + '000').slice(0, 3));
  const wallUtcMs = Date.UTC(year, month - 1, day, hour, minute, second, millis);
  const offsetMs =
    tzToken === 'Z' ? 0 : (tzSign === '+' ? 1 : -1) * (tzHour * 60 + tzMinute) * MS_PER_MINUTE;
  const epochMs = wallUtcMs - offsetMs;

  return {
    epochMs,
    iso: new Date(epochMs).toISOString(),
  };
}

export function addMinutes(epochMs: number, minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) {
    throw new InvalidIdentityInputError('minutes must be a positive finite number.');
  }
  return new Date(epochMs + minutes * MS_PER_MINUTE).toISOString();
}
