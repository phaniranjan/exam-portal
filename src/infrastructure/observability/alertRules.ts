export type AlertSeverity = 'warning' | 'critical';

export interface AlertRuleDefinition {
  readonly id: string;
  readonly metric:
    | 'readyOk'
    | 'serverErrorCount'
    | 'authFailureCount'
    | 'rateLimitHitCount'
    | 'syncConflictOrExpiryCount'
    | 'workerConsecutiveFailures';
  readonly operator: 'eq_false' | 'gte';
  readonly threshold?: number;
  readonly severity: AlertSeverity;
  readonly summary: string;
  readonly runbookRef: string;
}

export interface AlertRulesConfig {
  readonly rules: readonly AlertRuleDefinition[];
}

export interface OperationalMetricsSample {
  readonly readyOk: boolean;
  readonly serverErrorCount: number;
  readonly authFailureCount: number;
  readonly rateLimitHitCount: number;
  readonly syncConflictOrExpiryCount: number;
  readonly workerConsecutiveFailures: number;
}

export interface AlertEvaluationResult {
  readonly triggeredAlerts: readonly AlertRuleDefinition[];
  readonly hasCritical: boolean;
}

export function parseAlertRulesConfig(raw: unknown): AlertRulesConfig {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as AlertRulesConfig).rules)) {
    throw new Error('Alert rules JSON must contain a rules array.');
  }
  const rules = (raw as AlertRulesConfig).rules.map((r) => {
    if (!r.id || !r.metric || !r.operator || !r.severity || !r.summary || !r.runbookRef) {
      throw new Error(`Invalid alert rule definition: ${JSON.stringify(r)}`);
    }
    return r;
  });
  return { rules };
}

export function evaluateOperationalAlerts(
  config: AlertRulesConfig,
  sample: OperationalMetricsSample
): AlertEvaluationResult {
  const triggeredAlerts = config.rules.filter((rule) => {
    if (rule.metric === 'readyOk') {
      return rule.operator === 'eq_false' && sample.readyOk === false;
    }
    const val = sample[rule.metric];
    return rule.operator === 'gte' && typeof rule.threshold === 'number' && val >= rule.threshold;
  });

  return {
    triggeredAlerts,
    hasCritical: triggeredAlerts.some((a) => a.severity === 'critical'),
  };
}
