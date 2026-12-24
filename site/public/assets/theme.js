// Light or dark. The page follows the system setting until someone chooses, then remembers the choice.
// A line in each page's <head> sets the starting theme before anything draws; this keeps it up to date.
const root = document.documentElement;
const buttons = document.querySelectorAll('[data-theme-toggle]');
const system = matchMedia('(prefers-color-scheme: light)');
const chosen = () => { try { return localStorage.getItem('webgraphs-theme'); } catch { return null; } };

function apply(theme) {
  root.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#ffffff' : '#02031a');
  const other = theme === 'light' ? 'dark' : 'light';
  for (const button of buttons) {
    button.textContent = other;
    button.setAttribute('aria-label', `Switch to ${other} mode`);
  }
  window.dispatchEvent(new Event('themechange'));
}

apply(chosen() || root.dataset.theme || (system.matches ? 'light' : 'dark'));
system.addEventListener('change', e => { if (!chosen()) apply(e.matches ? 'light' : 'dark'); });
for (const button of buttons) button.addEventListener('click', () => {
  const next = root.dataset.theme === 'light' ? 'dark' : 'light';
  try { localStorage.setItem('webgraphs-theme', next); } catch {}
  apply(next);
});
