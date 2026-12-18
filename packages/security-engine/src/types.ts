export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFORMATIONAL';
export type Source = 'SDK_POSTURE' | 'TELEMETRY' | 'OPENAPI_SPEC' | 'SAFE_HTTP_CHECK';
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface Finding {
  ruleId: string;
  title: string;
  severity: Severity;
  source: Source;
  description: string;
  impact: string;
  remediation: string;
  endpoint?: { method: string; route: string };
  affectedConfig?: string;
  /** What was observed, exactly. Shown to the user and never written by AI. */
  evidence: Record<string, JsonValue>;
  /** Identifies "the same problem" across scans, together with the rule ID. */
  key: string;
}

export type RuleOutcome =
  | { ruleId: string; status: 'ran'; findings: Finding[] }
  | { ruleId: string; status: 'skipped'; reason: string };
