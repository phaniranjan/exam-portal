#!/usr/bin/env bash
set -euo pipefail

# Resolves the authoritative deployed commit SHA from the checked-out Git HEAD
# rather than workflow-trigger GITHUB_SHA (critical when workflow_dispatch uses inputs.git_ref).

OUTPUT_FILE="${1:-${GITHUB_OUTPUT:-}}"

RESOLVED_SHA="$(git rev-parse HEAD | tr -d '[:space:]')"
if [[ ! "$RESOLVED_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Failed to resolve valid 40-char checked-out commit SHA (got '${RESOLVED_SHA}')." >&2
  exit 1
fi

SHORT_SHA="${RESOLVED_SHA:0:7}"

if [ -n "$OUTPUT_FILE" ]; then
  {
    printf 'commit_sha=%s\n' "$RESOLVED_SHA"
    printf 'short_sha=%s\n' "$SHORT_SHA"
  } >> "$OUTPUT_FILE"
else
  printf 'commit_sha=%s\nshort_sha=%s\n' "$RESOLVED_SHA" "$SHORT_SHA"
fi
