import type {
  UnifiedActivityHistoryItemDto,
  UnifiedStudentAnalyticsResponseDto,
} from '@/src/application/dto/unifiedStudentAnalytics';

export function beginUnifiedFilterTransition(
  currentAnalytics: UnifiedStudentAnalyticsResponseDto | null
): UnifiedStudentAnalyticsResponseDto | null {
  if (!currentAnalytics) return null;
  if (!currentAnalytics.history.hasMore && currentAnalytics.history.nextCursor === null) {
    return currentAnalytics;
  }
  return {
    ...currentAnalytics,
    history: {
      ...currentAnalytics.history,
      nextCursor: null,
      hasMore: false,
    },
  };
}

export function canStartUnifiedPagination(params: {
  readonly nextCursor: string | null | undefined;
  readonly isLoading: boolean;
  readonly isLoadingMore: boolean;
  readonly hasActiveInFlightRequest: boolean;
}): boolean {
  return (
    Boolean(params.nextCursor) &&
    !params.isLoading &&
    !params.isLoadingMore &&
    !params.hasActiveInFlightRequest
  );
}

export function resolveUnifiedSuccessTransition(params: {
  readonly currentAnalytics: UnifiedStudentAnalyticsResponseDto | null;
  readonly incomingPayload: UnifiedStudentAnalyticsResponseDto;
  readonly isPagination: boolean;
  readonly requestSeq: number;
  readonly latestSeq: number;
}): {
  readonly applied: boolean;
  readonly analytics: UnifiedStudentAnalyticsResponseDto | null;
} {
  if (params.requestSeq !== params.latestSeq) {
    return { applied: false, analytics: params.currentAnalytics };
  }

  if (!params.isPagination || !params.currentAnalytics) {
    return { applied: true, analytics: params.incomingPayload };
  }

  const seen = new Set(
    params.currentAnalytics.history.items.map((row) => `${row.activityKind}:${row.id}`)
  );
  const appended: UnifiedActivityHistoryItemDto[] = [
    ...params.currentAnalytics.history.items,
  ];
  for (const row of params.incomingPayload.history.items) {
    const key = `${row.activityKind}:${row.id}`;
    if (!seen.has(key)) {
      seen.add(key);
      appended.push(row);
    }
  }

  return {
    applied: true,
    analytics: {
      ...params.currentAnalytics,
      serverTime: params.incomingPayload.serverTime,
      history: {
        items: appended,
        nextCursor: params.incomingPayload.history.nextCursor,
        hasMore: params.incomingPayload.history.hasMore,
      },
    },
  };
}

export function resolveUnifiedFailureTransition(params: {
  readonly currentAnalytics: UnifiedStudentAnalyticsResponseDto | null;
  readonly isPagination: boolean;
  readonly requestSeq: number;
  readonly latestSeq: number;
}): {
  readonly applied: boolean;
  readonly analytics: UnifiedStudentAnalyticsResponseDto | null;
} {
  if (params.requestSeq !== params.latestSeq) {
    return { applied: false, analytics: params.currentAnalytics };
  }

  // Clear stale analytics on filter/refresh failure so old figures cannot be
  // displayed beneath newly selected filter controls; keep valid current-page
  // data when only loading an older history page failed.
  return {
    applied: true,
    analytics: params.isPagination ? params.currentAnalytics : null,
  };
}
