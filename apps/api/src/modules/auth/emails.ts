import type { EmailMessage } from '../email/index.js';

/**
 * Links carry the token after "#". Browsers never send that part to a server, so it does not
 * end up in access logs or the Referer header.
 */
const link = (appUrl: string, path: string, token: string) =>
  new URL(`${path}#token=${token}`, appUrl).href;

export const verificationEmail = (appUrl: string, to: string, token: string): EmailMessage => ({
  to,
  subject: 'Confirm your email address',
  text: `Open this link and enter your password to finish creating your SentinelAPI account:

${link(appUrl, '/verify-email', token)}

The link works once, for 24 hours. If you did not sign up, ignore this email.`,
});

export const accountExistsEmail = (appUrl: string, to: string): EmailMessage => ({
  to,
  subject: 'You already have an account',
  text: `Someone tried to create a SentinelAPI account with this address, but you already have one.

Sign in: ${new URL('/login', appUrl).href}
Forgot your password? ${new URL('/forgot-password', appUrl).href}

If this was not you, there is nothing to do.`,
});

export const passwordResetEmail = (appUrl: string, to: string, token: string): EmailMessage => ({
  to,
  subject: 'Reset your password',
  text: `Open this link to choose a new SentinelAPI password:

${link(appUrl, '/reset-password', token)}

The link works once, for 1 hour. If you did not ask for this, ignore this email.`,
});

export const passwordChangedEmail = (appUrl: string, to: string): EmailMessage => ({
  to,
  subject: 'Your password was changed',
  text: `The password of your SentinelAPI account was just changed, and other devices were signed out.

If this was not you, reset your password now: ${new URL('/forgot-password', appUrl).href}`,
});
