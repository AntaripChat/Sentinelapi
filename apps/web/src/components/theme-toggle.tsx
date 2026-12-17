'use client';

import { toggleTheme } from './theme';

export function ThemeToggle() {
  return (
    <button
      type="button"
      onClick={toggleTheme}
      className="rounded-md border border-line px-3 py-1.5 text-sm hover:bg-surface"
    >
      Switch theme
    </button>
  );
}
