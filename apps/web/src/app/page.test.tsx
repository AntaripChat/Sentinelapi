import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { THEME_SCRIPT } from '@/components/theme';
import LandingPage from './page';

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});
afterEach(cleanup);

describe('landing page', () => {
  it('says clearly what does not work yet', () => {
    render(<LandingPage />);
    expect(screen.getByRole('note').textContent).toMatch(/in development/i);
  });

  it('has no accessibility violations that can be detected automatically', async () => {
    const { container } = render(<LandingPage />);
    // jsdom has no layout, so colour contrast is checked in the browser instead.
    const { violations } = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(violations).toEqual([]);
  });
});

describe('theme', () => {
  const runThemeScript = (prefersDark: boolean) => {
    vi.stubGlobal('matchMedia', () => ({ matches: prefersDark }));
    window.eval(THEME_SCRIPT);
    return document.documentElement.dataset.theme;
  };

  it('follows the system until the user chooses, then remembers the choice', () => {
    expect(runThemeScript(true)).toBe('dark');
    render(<LandingPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch theme' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(runThemeScript(true)).toBe('light');
  });
});
