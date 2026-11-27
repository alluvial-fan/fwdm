
function addViews(parts) {
  const KEEP = 20;
  const KEY = 'fwdm-views:' + String(self.location.pathname || '/');

  const list = document.getElementById('saved-list');
  const save = document.getElementById('saved-save');
  const prev = document.getElementById('saved-prev');
  const next = document.getElementById('saved-next');
  const here = document.getElementById('saved-here');
  const state = document.getElementById('saved-state');
  const says = document.getElementById('saved-say');
  const shelf = document.getElementById('saved');
  if (!list || !save || !prev || !next || !here || !state || !says) { return; }

  let views = readStore();
  let showing = -1;

  // --- The store -----------------------------------------------------------
  // Read the saved views from this browser.
  function readStore() {
    try {
      const raw = self.localStorage.getItem(KEY);
      if (!raw) { return []; }
      const held = JSON.parse(raw);
      const stored = held && Array.isArray(held.views) ? held.views : [];
      return stored.filter(kept).slice(0, KEEP);
    } catch (error) {
      console.warn('Saved views could not be read.', error);
      return [];
    }
  }

  // Whether a view is one this page wrote.
  function kept(view) {
    return !!view && typeof view === 'object' &&
      (view.scope === 'here' || view.scope === 'city');
  }

  // Write the shelf back; true when it landed.
  function writeStore(kept) {
    try {
      self.localStorage.setItem(KEY, JSON.stringify({ version: 1, views: kept }));
      return true;
    } catch (error) {
      console.warn('Saved views could not be written.', error);
      return false;
    }
  }

  // --- The panel -----------------------------------------------------------
  // Draw the list, the count and the step row.
  function render() {
    list.textContent = '';
    views.forEach(function (view, at) { list.appendChild(row(view, at)); });
    if (shelf && shelf.classList) {
      shelf.classList.toggle('empty', views.length === 0);
    }
    state.textContent = views.length ? views.length + ' saved' : 'none saved';
    state.title = views.length
      ? 'Kept in this browser, on this page\u2019s own shelf'
      : 'A saved view is kept in this browser';
    here.textContent = showing >= 0 && views[showing]
      ? (showing + 1) + ' of ' + views.length + ' \u00b7 ' + nameOf(views[showing])
      : 'nothing shown';
    prev.disabled = views.length < 2;
    next.disabled = views.length < 2;
  }

  // One row: a name to show, a cross to forget.
  function row(view, at) {
    const item = document.createElement('li');
    item.className = 'saved-row' + (at === showing ? ' current' : '');
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'saved-go';
    go.textContent = nameOf(view);
    go.title = nameOf(view);
    if (at === showing) { go.setAttribute('aria-current', 'true'); }
    go.addEventListener('click', function () { show(at); });
    const drop = document.createElement('button');
    drop.type = 'button';
    drop.className = 'saved-drop';
    drop.textContent = '\u00d7';
    drop.title = 'Forget this view';
    drop.setAttribute('aria-label', 'Forget ' + nameOf(view));
    drop.addEventListener('click', function () { forget(at); });
    item.appendChild(go);
    item.appendChild(drop);
    return item;
  }

  // A view's name, as stored or as named.
  function nameOf(view) {
    return view && view.name ? view.name : parts.name(view);
  }

// --- Showing a view -----------------------------------------------------
  // Put a view back and say what happened.
  function show(at, quiet) {
    const view = views[at];
    if (!view) { return; }
    const name = nameOf(view);
    showing = at;
    render();
    let done;
    try {
      done = parts.apply(view);
    } catch (error) {
      console.error(error);
      speak('"' + name + '" could not be put back.');
      return;
    }
    Promise.resolve(done).then(function (said) {
      if (!quiet) { speak(word(name, said)); }
    }).catch(function (error) {
      console.error(error);
      speak('"' + name + '" could not be put back.');
    });
  }

  // What showing a view should say.
  function word(name, said) {
    if (said === 'answered' || said === 'filtered' || said === 'empty') {
      return 'Showing ' + name + '.';
    }
    if (said === 'no-street') {
      return '"' + name + '" is a point no street in the file comes near any more.';
    }
    if (said === 'loading') {
      return 'Loading the street file to show ' + name + '.';
    }
    if (said === 'superseded') {
      return 'The page moved on before "' + name + '" could be put back.';
    }
    return '"' + name + '" could not be put back.';
  }

  // Step to the previous or next view, wrapping.
  function step(by) {
    if (!views.length) { return; }
    const to = showing < 0
      ? (by > 0 ? 0 : views.length - 1)
      : (showing + by + views.length) % views.length;
    show(to);
  }

// --- Keeping one --------------------------------------------------------
  // Save the question on the page.
  function saveCurrent() {
    let view;
    try {
      view = parts.capture();
    } catch (error) {
      console.error(error);
      return;
    }
    if (!view || typeof view !== 'object') {
      speak('There is nothing on the page to save yet.');
      return;
    }
    const twin = views.findIndex(function (held) { return sameQuestion(held, view); });
    if (twin >= 0) {
      if (twin !== showing) { show(twin, true); }
      speak('That view is already saved.');
      return;
    }
    if (views.length >= KEEP) {
      speak(KEEP + ' views is as many as this page keeps: forget one first.');
      return;
    }
    const held = Object.assign({}, view, { name: unique(parts.name(view)) });
    const wanted = views.concat([held]);
    if (!writeStore(wanted)) {
      speak('This browser would not keep that view: private mode, or no room ' +
        'left. Nothing was saved.');
      return;
    }
    views = wanted;
    showing = views.length - 1;
    render();
    speak('Saved "' + held.name + '": ' + views.length + ' of ' + KEEP + ' kept.');
  }

  // Two views are one when they ask the same thing.
  function sameQuestion(one, other) {
    return asked(one) === asked(other);
  }

  // The question part of a view, for comparing.
  function asked(view) {
    return JSON.stringify({ scope: view.scope, counts: view.counts || null,
                            filters: view.filters || null, at: view.at || null });
  }

  // A name no other view has.
  function unique(wanted) {
    const name = String(wanted || 'A view');
    if (!taken(name)) { return name; }
    let count = 2;
    while (taken(name + ' ' + count)) { count += 1; }
    return name + ' ' + count;
  }

  // Whether a name is on the shelf.
  function taken(name) {
    return views.some(function (view) { return nameOf(view) === name; });
  }

// --- Forgetting one -----------------------------------------------------
  // Forget one view, and say so.
  function forget(at) {
    const held = views[at];
    if (!held) { return; }
    const name = nameOf(held);
    const wanted = views.filter(function (view, index) { return index !== at; });
    if (!writeStore(wanted)) {
      speak('This browser would not forget it, so nothing was changed.');
      return;
    }
    const wasShown = showing === at;
    views = wanted;
    if (wasShown) { showing = views.length ? Math.min(at, views.length - 1) : -1; }
    else if (showing > at) { showing -= 1; }
    render();
    speak('Forgot "' + name + '".' + (wasShown ? ' The map still shows it.' : ''));
  }

  // Write the line under the shelf.
  function speak(message) { says.textContent = message; }

// --- The page's own controls --------------------------------------------
  const panel = document.getElementById('panel');
  if (panel) {
    panel.addEventListener('change', function () { left(); });
    panel.addEventListener('submit', function () { left(); });
  }

  // The page moved on from a saved view.
  function left() {
    if (showing < 0) { return; }
    showing = -1;
    render();
    if (says.textContent.indexOf('Showing ') === 0) { speak(''); }
  }

  save.addEventListener('click', saveCurrent);
  prev.addEventListener('click', function () { step(-1); });
  next.addEventListener('click', function () { step(1); });

  render();
}


