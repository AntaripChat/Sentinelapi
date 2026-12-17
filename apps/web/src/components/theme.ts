export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'theme';

/** Runs before the first paint, so the page never flashes in the wrong theme. */
export const THEME_SCRIPT = `(() => {
  let theme;
  try { theme = localStorage.getItem('${STORAGE_KEY}'); } catch {}
  if (theme !== 'light' && theme !== 'dark') {
    theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.dataset.theme = theme;
})();`;

export function toggleTheme(): void {
  const root = document.documentElement;
  const next: Theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  root.dataset.theme = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Storage can be blocked. The theme still changes for this visit.
  }
}
