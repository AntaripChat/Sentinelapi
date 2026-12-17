import { z } from 'zod';

/** Every error code the API can return. See docs/api/10-api-specification.md, section 10.1. */
export const ERROR_CODES = [
  'VALIDATION_FAILED',
  'INVALID_CURSOR',
  'UNAUTHENTICATED',
  'TOKEN_EXPIRED',
  'INVALID_API_KEY',
  'FORBIDDEN',
  'EMAIL_NOT_VERIFIED',
  'AI_DISABLED',
  'NOT_FOUND',
  'CONFLICT',
  'ENVIRONMENT_MISMATCH',
  'TARGET_NOT_VERIFIED',
  'PAYLOAD_TOO_LARGE',
  'BAD_REQUEST',
  'RATE_LIMITED',
  'QUOTA_EXCEEDED',
  'INTERNAL_ERROR',
  'OVERLOADED',
] as const;

export const errorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

/** Error body for every failed request (RFC 9457 Problem Details). */
export const problemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.int(),
  code: errorCodeSchema,
  requestId: z.string(),
  errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});

export type Problem = z.infer<typeof problemSchema>;
