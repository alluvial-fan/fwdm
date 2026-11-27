// The light or dark chrome, remembered in this browser.
const THEME_KEY = 'fwdm-theme';

// The theme this browser last chose; light unless it said dark.
function storedTheme() {
  try {
    return self.localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light';
  } catch (error) {
    return 'light';
  }
}

// Put a theme on the page, and tell the phone's address bar about it.
function paintTheme(theme) {
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.style.colorScheme = theme;
  const meta = document.querySelector("meta[name='theme-color']");
  if (meta) {
    meta.setAttribute('content', theme === 'dark' ? '#171B19' : '#BFC2B4');
  }
}

// Apply the stored theme before the stylesheet is parsed.
function applyStoredTheme() {
  paintTheme(storedTheme());
}

// Wire the button in the bar.
function addTheme() {
  const button = document.getElementById('theme-toggle');
  if (!button) { return; }
  const root = document.documentElement;

  function current() {
    return root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  function label() {
    const dark = current() === 'dark';
    button.setAttribute('aria-label', 'Dark mode');
    button.setAttribute('aria-pressed', dark ? 'true' : 'false');
    button.title = dark ? 'Switch to light theme' : 'Switch to dark theme';
  }

  button.addEventListener('click', function () {
    const next = current() === 'dark' ? 'light' : 'dark';
    paintTheme(next);
    label();
    try { self.localStorage.setItem(THEME_KEY, next); }
    catch (error) { console.warn('The theme could not be remembered.', error); }
  });

  label();
}

if (typeof document !== 'undefined') {
  applyStoredTheme();
}
