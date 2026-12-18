export type * from './evidence.js';
export { RULES, runRules } from './rules.js';
export { SCORE_VERSION, securityScore, type Deduction, type ScoredFinding } from './score.js';
export type * from './types.js';

/** Saved with every scan, so a result can be traced to the rules that made it. */
export const ENGINE_VERSION = '1.0.0';
