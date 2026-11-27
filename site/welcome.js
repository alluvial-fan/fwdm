
// The first-open welcome, and the button that brings it back.
function addWelcome() {
  const KEY = 'fwdm-welcome:1';
  const box = document.getElementById('welcome');
  const opener = document.getElementById('welcome-open');
  if (!box || !opener) { return; }

  // Whether this browser has already seen the welcome.
  function seen() {
    try {
      return self.localStorage.getItem(KEY) === 'seen';
    } catch (error) {
      return true;                       // no storage: do not ask on every visit
    }
  }

  // Remember that the welcome has been shown.
  function remember() {
    try { self.localStorage.setItem(KEY, 'seen'); }
    catch (error) { console.warn('The welcome could not be remembered.', error); }
  }

  // Open the dialog, with a plain fallback for browsers without showModal.
  function open() {
    if (box.open) { return; }
    if (typeof box.showModal === 'function') { box.showModal(); }
    else { box.setAttribute('open', ''); }
  }

  // Close it, and remember that it has been seen.
  function close() {
    if (typeof box.close === 'function' && box.open) { box.close(); }
    else { box.removeAttribute('open'); }
    remember();
  }

  opener.addEventListener('click', open);
  box.addEventListener('close', remember);
  const start = document.getElementById('welcome-start');
  if (start) { start.addEventListener('click', close); }

  if (!seen()) { open(); }
}
