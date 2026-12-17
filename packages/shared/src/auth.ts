import { z } from 'zod';
import { emailSchema, idSchema, timestampSchema } from './common.js';

/** For choosing a password. Length matters most, so there are no symbol rules. */
export const newPasswordSchema = z
  .string()
  .min(12, 'Use at least 12 characters')
  .max(128, 'Use at most 128 characters');

/** For entering an existing one. */
const passwordSchema = z.string().min(1, 'Enter your password').max(128);
const tokenSchema = z.string().min(20).max(200);
const personNameSchema = z.string().trim().min(1, 'Enter your name').max(120);

export const registerSchema = z.strictObject({
  name: personNameSchema,
  email: emailSchema,
  password: newPasswordSchema,
});
export const loginSchema = z.strictObject({ email: emailSchema, password: passwordSchema });
export const emailOnlySchema = z.strictObject({ email: emailSchema });
/** The password proves that the person who opened the mailbox also created the account. */
export const verifyEmailSchema = z.strictObject({ token: tokenSchema, password: passwordSchema });
export const resetPasswordSchema = z.strictObject({
  token: tokenSchema,
  password: newPasswordSchema,
});
export const changePasswordSchema = z.strictObject({
  currentPassword: passwordSchema,
  newPassword: newPasswordSchema,
});
export const confirmPasswordSchema = z.strictObject({ password: passwordSchema });
export const updateProfileSchema = z.strictObject({ name: personNameSchema });

export const messageSchema = z.object({ message: z.string() });

export const userSchema = z.object({
  id: idSchema,
  email: z.string(),
  name: z.string(),
  createdAt: timestampSchema,
});
export type User = z.infer<typeof userSchema>;

export const accessTokenSchema = z.object({ accessToken: z.string(), expiresIn: z.int() });
export const loginResponseSchema = accessTokenSchema.extend({ user: userSchema });

export const sessionSchema = z.object({
  id: idSchema,
  current: z.boolean(),
  userAgent: z.string().nullable(),
  ipMasked: z.string().nullable(),
  createdAt: timestampSchema,
  lastUsedAt: timestampSchema,
});
export type Session = z.infer<typeof sessionSchema>;
export const sessionListSchema = z.object({ data: z.array(sessionSchema) });
