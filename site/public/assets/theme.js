// Light or dark. The page follows the system setting until someone chooses, then remembers the choice.
// A line in each page's <head> sets the starting theme before anything draws; this keeps it up to date.
const root = document.documentElement;
const button = document.getElementById('theme');
const system = matchMedia('(prefers-color-scheme: light)');
const chosen = () => { try { return localStorage.getItem('webgraphs-theme'); } catch { return null; } };

function apply(theme) {
  root.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#ffffff' : '#02031a');
  if (button) {
    const other = theme === 'light' ? 'dark' : 'light';
    button.textContent = other;
    button.setAttribute('aria-label', `Switch to ${other} mode`);
  }
  window.dispatchEvent(new Event('themechange'));
}

apply(chosen() || root.dataset.theme || (system.matches ? 'light' : 'dark'));
system.addEventListener('change', e => { if (!chosen()) apply(e.matches ? 'light' : 'dark'); });
button?.addEventListener('click', () => {
  const next = root.dataset.theme === 'light' ? 'dark' : 'light';
  try { localStorage.setItem('webgraphs-theme', next); } catch {}
  apply(next);
});
