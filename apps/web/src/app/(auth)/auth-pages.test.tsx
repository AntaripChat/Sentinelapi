import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import axe from 'axe-core';
import type { ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/providers';
import ForgotPasswordPage from './forgot-password/page';
import InvitePage from './invite/page';
import LoginPage from './login/page';
import RegisterPage from './register/page';
import ResetPasswordPage from './reset-password/page';
import VerifyEmailPage from './verify-email/page';

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));

const fetchMock = vi.fn<(path: string, init: RequestInit) => Promise<Response>>();
const answer = (status: number, body: unknown) =>
  fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status }));
const problem = (status: number, code: string, title: string, errors?: object[]) =>
  answer(status, { type: 't', title, status, code, requestId: 'req_1', errors });

const show = (Page: ComponentType) =>
  render(
    <Providers>
      <Page />
    </Providers>,
  );
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  const locks = { request: (_name: string, work: () => Promise<void>) => work() };
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
  window.location.hash = '#token=abcdefghijklmnopqrstuvwxyz';
});
afterEach(cleanup);

describe('login', () => {
  it('checks the form before sending, and ties each message to its field', async () => {
    show(LoginPage);
    press('Sign in');
    const password = screen.getByLabelText('Password');
    await waitFor(() => expect(password.getAttribute('aria-invalid')).toBe('true'));
    const describedBy = password.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy)?.textContent).toBe('Enter your password');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('announces a refused login', async () => {
    problem(401, 'UNAUTHENTICATED', 'Wrong email or password');
    show(LoginPage);
    type('Email', 'a@example.com');
    type('Password', 'whatever');
    press('Sign in');
    expect((await screen.findByRole('alert')).textContent).toBe('Wrong email or password');
    expect(replace).not.toHaveBeenCalled();
  });

  it('offers a new link when the address is not confirmed', async () => {
    problem(403, 'EMAIL_NOT_VERIFIED', 'Confirm your email address first');
    show(LoginPage);
    type('Email', 'a@example.com');
    type('Password', 'whatever');
    press('Sign in');
    await screen.findByRole('button', { name: 'Send a new link' });
  });
});

describe('register', () => {
  it('shows a server message on the field it belongs to', async () => {
    problem(400, 'VALIDATION_FAILED', 'Request validation failed', [
      { path: 'email', message: 'Not accepted' },
    ]);
    show(RegisterPage);
    type('Name', 'Ada');
    type('Email', 'ada@example.com');
    type('Password', 'violet-otter-canyon');
    press('Create account');
    await screen.findByText('Not accepted');
    expect(screen.getByLabelText('Email').getAttribute('aria-invalid')).toBe('true');
  });
});

describe('every page', () => {
  it.each([
    ['login', LoginPage],
    ['register', RegisterPage],
    ['forgot password', ForgotPasswordPage],
    ['reset password', ResetPasswordPage],
    ['verify email', VerifyEmailPage],
    ['invite', InvitePage],
  ])('%s has no detectable accessibility violations', async (_name, Page) => {
    problem(401, 'UNAUTHENTICATED', 'Sign in to continue');
    const { container } = show(Page);
    const { violations } = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(violations).toEqual([]);
  });
});
