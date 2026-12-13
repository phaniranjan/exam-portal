const DEFAULT_OPTION_KEYS = ['A', 'B', 'C', 'D'] as const;

export function getDisplayOptionOrder(
  optionOrder?: readonly string[] | null
): readonly string[] {
  if (!optionOrder || optionOrder.length === 0) {
    return DEFAULT_OPTION_KEYS;
  }
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const key of optionOrder) {
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(key);
    }
  }
  for (const fallbackKey of DEFAULT_OPTION_KEYS) {
    if (!seen.has(fallbackKey)) {
      seen.add(fallbackKey);
      normalized.push(fallbackKey);
    }
  }
  return normalized;
}

export function resolveDisplayedOptionLabel(
  canonicalOptionId: string | null | undefined,
  displayedOptionOrder: readonly string[] | null | undefined
): string | null {
  if (!canonicalOptionId) return null;
  if (!displayedOptionOrder || displayedOptionOrder.length === 0) {
    return canonicalOptionId;
  }
  const idx = displayedOptionOrder.indexOf(canonicalOptionId);
  if (idx < 0 || idx >= DEFAULT_OPTION_KEYS.length) {
    return canonicalOptionId;
  }
  return DEFAULT_OPTION_KEYS[idx]!;
}
