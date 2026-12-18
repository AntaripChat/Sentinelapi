import type { Severity } from './types.js';

export const SCORE_VERSION = 1;
const BASE: Record<Severity, number> = {
  CRITICAL: 40,
  HIGH: 20,
  MEDIUM: 8,
  LOW: 2,
  INFORMATIONAL: 0,
};

export interface ScoredFinding {
  ruleId: string;
  severity: Severity;
  status: 'OPEN' | 'ACKNOWLEDGED' | 'FIXED' | 'ACCEPTED_RISK' | 'FALSE_POSITIVE';
}

export interface Deduction {
  ruleId: string;
  severity: Severity;
  findings: number;
  points: number;
}

/**
 * Version 1, as in docs/architecture/08-backend-modules.md section 8.9: each rule deducts once
 * for its worst finding, a little more when it affects several places, and a live critical
 * finding caps the score at 49. Accepted risks and false positives deduct nothing.
 */
export function securityScore(findings: ScoredFinding[]): {
  score: number;
  deductions: Deduction[];
} {
  const live = findings.filter((f) => f.status === 'OPEN' || f.status === 'ACKNOWLEDGED');
  const byRule = Map.groupBy(live, (finding) => finding.ruleId);
  const deductions: Deduction[] = [];
  for (const [ruleId, group] of byRule) {
    const worst = group.reduce((max, f) => (BASE[f.severity] > BASE[max.severity] ? f : max));
    const multiplier = Math.min(1.5, 1 + 0.1 * (group.length - 1));
    const points = Math.round(BASE[worst.severity] * multiplier * 10) / 10;
    if (points > 0)
      deductions.push({ ruleId, severity: worst.severity, findings: group.length, points });
  }
  deductions.sort((a, b) => b.points - a.points);
  let score = Math.max(0, 100 - deductions.reduce((sum, d) => sum + d.points, 0));
  if (live.some((finding) => finding.severity === 'CRITICAL')) score = Math.min(score, 49);
  return { score: Math.round(score), deductions };
}
