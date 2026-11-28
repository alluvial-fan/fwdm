
let map = null;
let readyResolve = null;

// Tell anyone waiting that the page has finished opening.
function markReady() {
  page.opened = true;
  if (readyResolve) { readyResolve(); readyResolve = null; }
}

// The controls that mean nothing until the data has landed.
const NEEDS_DATA = ['scope-here', 'scope-city', 'park-count', 'metro-count',
  'lookup-text', 'lookup-go', 'lookup-arm', 'walk-reset', 'park-minutes',
  'park-kind', 'park-band', 'metro-minutes', 'metro-kind', 'saved-save',
  'saved-share'];

// Mark the column busy, and take the data-less controls out of reach.
function lockControls() {
  if (typeof document === 'undefined') { return; }
  NEEDS_DATA.forEach(function (id) {
    const control = document.getElementById(id);
    if (control) { control.disabled = true; }
  });
  setBusy(true);
}

// Let the reader use the controls, once the data is in.
function enableControls() {
  if (typeof document === 'undefined') { return; }
  NEEDS_DATA.forEach(function (id) {
    const control = document.getElementById(id);
    if (control) { control.disabled = false; }
  });
  setBusy(false);
}

// Say on the column whether it is still opening.
function setBusy(busy) {
  if (typeof document === 'undefined') { return; }
  const panel = document.getElementById('panel');
  if (!panel) { return; }
  if (busy) { panel.setAttribute('aria-busy', 'true'); }
  else { panel.removeAttribute('aria-busy'); }
}

// Make the map and put the OpenStreetMap tiles on it.
function buildMap() {
  map = L.map('map', {
    preferCanvas: true,
    zoomAnimation: false,
    maxBoundsViscosity: 1
  }).setView([45.5216, -73.6222], 12);

  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);
}

// The phone's fold button, and telling the map its box changed.
function wirePanelToggle() {
  const button = document.getElementById('panel-toggle');
  if (!button) { return; }

  function measure() { if (map) { map.invalidateSize(); } }

  function fold(want) {
    document.body.classList.toggle('folded', want);
    button.setAttribute('aria-expanded', want ? 'false' : 'true');
    button.textContent = want ? 'Show panel' : 'Hide panel';
    measure();
  }

  button.addEventListener('click', function () {
    fold(!document.body.classList.contains('folded'));
  });

  let waiting = null;
  window.addEventListener('resize', function () {
    clearTimeout(waiting);
    waiting = setTimeout(function () {
      if (window.innerWidth > 760) {
        fold(false);
      } else {
        measure();
      }
    }, 150);
  });
}

// Open the column if it was folded away.
function showPanel() {
  if (typeof document === 'undefined' || !document.body ||
      !document.body.classList ||
      !document.body.classList.contains('folded')) {
    return;
  }
  document.body.classList.remove('folded');
  const button = document.getElementById('panel-toggle');
  if (button) {
    button.setAttribute('aria-expanded', 'true');
    button.textContent = 'Hide panel';
  }
  if (map) { map.invalidateSize(); }
}

// Put the column in one of its two scopes: a point, or the whole city.
function setScope(scope) {
  page.scope = scope === 'city' ? 'city' : 'here';
  if (typeof document === 'undefined' || !document.body) { return; }
  if (document.body.classList) {
    document.body.classList.toggle('scope-here', page.scope === 'here');
    document.body.classList.toggle('scope-city', page.scope === 'city');
  }
  const here = document.getElementById('scope-here');
  const city = document.getElementById('scope-city');
  if (here && 'checked' in here) { here.checked = page.scope === 'here'; }
  if (city && 'checked' in city) { city.checked = page.scope === 'city'; }
  clearPending();
  setError('');
  refreshHint();
}

// Wire the two scope radios.
function wireScope() {
  [['scope-here', 'here'], ['scope-city', 'city']].forEach(function (way) {
    const radio = document.getElementById(way[0]);
    if (!radio) { return; }
    radio.addEventListener('change', function () {
      if (!radio.checked) { return; }
      page.viewToken += 1;
      armOff();
      setScope(way[1]);
      if (way[1] === 'here') {
        clearCityDraw();
        clearPointAnswer();
      } else if (map && page.lookupGroup) {
        clearPointAnswer('Nothing is shown: set a filter or ask about an address.');
        afterChange();
      }
      syncUrl();
    });
  });
  setScope(page.scope);
}

// Fetch a data file and read it as JSON.
function loadGeojson(url, options) {
  const name = url.replace(/^data\//, '');
  return fetch(url, options)
    .then(function (response) {
      if (!response.ok) { throw new Error(name + ' (HTTP ' + response.status + ')'); }
      return response.json();
    })
    .catch(function (error) {
      if (error.message.indexOf(name) === 0) { throw error; }
      throw new Error(name + ' (' + error.message + ')');
    });
}

// The popup for a park: name, type, size.
function parkPopup(properties) {
  const title = escapeHtml(properties.popup_title);
  const shown = properties.popup_title_source === 'city' ? '<em>' + title + '</em>' : title;
  const kind = properties.popup_kind ? escapeHtml(properties.popup_kind) : '&mdash;';
  return '<strong>' + shown + '</strong><br>' +
    'Type: ' + kind + '<br>' +
    'Size: ' + escapeHtml(properties.popup_size);
}

// Make a value safe to put inside a popup.
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const PARK_CASING = { color: '#FFFFFF', weight: 3, opacity: 0.9, fill: false,
                      interactive: false };

const PARK_STYLE = {
  'grand_parc': { color: '#0B3D0F', weight: 1, fillColor: '#1B5E20', fillOpacity: 0.4 },
  'arrondissement': { color: '#1B5E20', weight: 1, fillColor: '#2E7D32', fillOpacity: 0.4 },
  'autre': { color: '#2E7D32', weight: 1, fillColor: '#66BB6A', fillOpacity: 0.4 },
  'jardin': { color: '#558B2F', weight: 1, fillColor: '#8BC34A', fillOpacity: 0.4 },
  'pending': { color: '#4CAF50', weight: 1, dashArray: '4 3', fillColor: '#A5D6A7', fillOpacity: 0.4 },
  'unknown': { color: '#81C784', weight: 1, fillColor: '#C8E6C9', fillOpacity: 0.4 }
};

const PARK_SMOOTHING = 2;

const METRO_STYLE = {
  '1': { radius: 9, color: '#ffffff', weight: 2, fillColor: '#1F2D5A', fillOpacity: 1 },      // Station
  '2': { radius: 4.5, color: '#4A4A4A', weight: 1.5, fillColor: '#ffffff', fillOpacity: 0.9 }  // Entrance
};

function metroPopup(properties) {
  const lines = ['<strong>' + escapeHtml(properties.popup_name) +
    ' (' + escapeHtml(properties.popup_type) + ')</strong>'];

  if (properties.popup_accessible) {
    lines.push('&#9855; ' + escapeHtml(properties.popup_accessible));
  }
  if (properties.popup_url && properties.popup_url.indexOf('http') === 0) {
    lines.push('<a href="' + escapeHtml(properties.popup_url) +
      '" target="_blank" rel="noopener">STM station page &#8599;</a>');
  }
  return lines.join('<br>');
}

const MASK_STYLE = { stroke: false, fillColor: '#E5E7EB', fillOpacity: 0.78 };

// The 19 outlines the page draws.
function drawnOutlines(outlines) {
  return outlines.features.filter(function (feature) {
    return feature.properties.drawn === true;
  });
}

// A list of outlines, as prose names them.
function namesOf(features) {
  return features.map(function (feature) { return feature.properties.name; })
    .join(', ').replace(/, ([^,]*)$/, ' and $1');
}

const WORLD_RING = [[85, -180], [85, 180], [-85, 180], [-85, -180]];

// A shape's rings, the way Leaflet wants them.
function ringsOf(geometry) {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates]
    : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
  return polygons.flat().map(function (ring) {
    return ring.map(function (point) { return [point[1], point[0]]; });
  });
}

// The grey mask with the 19 boroughs cut out.
function maskOf(windows) {
  if (!windows.length) {
    say('The outline file does not say which of its shapes this page draws, so ' +
      'nothing outside them is covered.');
    return null;
  }
  const holes = windows.map(function (feature) {
    return ringsOf(feature.geometry);
  }).flat();
  return L.polygon([WORLD_RING].concat(holes), MASK_STYLE);
}

// The box round the 19 drawn boroughs.
function focusBounds(windows) {
  const box = L.latLngBounds(windows.map(function (feature) {
    return ringsOf(feature.geometry);
  }).flat(2));
  return box.isValid() ? box : null;
}

// Build the page: the map, the files, the layers, the controls.
function start() {
  lockControls();
  buildMap();
  page.opened = false;
  page.ready = new Promise(function (resolve) { readyResolve = resolve; });
  wirePanelToggle();
  wireScope();
  wireCounts();
  loadGeojson('data/boroughs.geojson')
    .then(function (outlines) {
      drawBoroughs(outlines);
      say('Loading the parks and metro points...');
      return Promise.all([
        loadGeojson('data/city_parks.geojson'),
        loadGeojson('data/intersections.geojson', { priority: 'low' }),
        loadGeojson('data/metro_stops.geojson')
      ]);
    })
    .then(function ([parksData, intersectionsData, metroData]) {
      L.geoJSON(parksData, {
        smoothFactor: PARK_SMOOTHING,
        style: function () { return PARK_CASING; }
      }).addTo(map);
      const parks = L.geoJSON(parksData, {
        smoothFactor: PARK_SMOOTHING,
        style: function (feature) {
          return PARK_STYLE[feature.properties.popup_kind_key] || PARK_STYLE['unknown'];
        },
        onEachFeature: function (feature, layer) {
          layer.bindPopup(function () { return parkPopup(feature.properties); });
        }
      }).addTo(map);

      const metros = L.geoJSON(metroData, {
        pointToLayer: function (feature, latlng) {
          const style = METRO_STYLE[feature.properties.location_type] || METRO_STYLE['2'];
          return L.circleMarker(latlng, style);
        },
        onEachFeature: function (feature, layer) {
          layer.bindPopup(function () { return metroPopup(feature.properties); });
        }
      }).addTo(map);

      if (page.mask) {
        page.mask.remove();
        page.mask.addTo(map);
      }

      if (!page.frame) {
        fitToFrame(parks.getBounds().extend(metros.getBounds()));
      }

      const counts = { '1': 0, '2': 0 };
      metroData.features.forEach(function (feature) {
        const kind = feature.properties.location_type;
        counts[kind] = (counts[kind] || 0) + 1;
      });
      const degrees = {};
      intersectionsData.features.forEach(function (feature) {
        const degree = feature.properties.degree;
        degrees[degree] = (degrees[degree] || 0) + 1;
      });
      const byDegree = Object.keys(degrees)
        .sort(function (a, b) { return a - b; })
        .map(function (degree) { return degrees[degree] + ' of ' + degree; })
        .join(', ');

      const status = document.getElementById('status');
      status.textContent = 'All data loaded.';
      status.title =
        intersectionsData.features.length + ' street intersections (' + byDegree +
        ' street ends), ' + metroData.features.length + ' metro points (' +
        counts['1'] + ' stations and ' + counts['2'] +
        ' entrances) and ' + parksData.features.length + ' green spaces loaded';

      readWalkData(intersectionsData);
      page.metro = metroData;
      page.parks = parksData;
      page.metros = metros;
      describeWalk();
      page.walkGroup = L.layerGroup().addTo(map);
      page.lookupGroup = L.layerGroup().addTo(map);
      page.pickGroup = L.layerGroup().addTo(map);
      wireFilters();
      wireLookup();
      wireShare();
      const opening = viewFromUrl();
      if (opening) {
        Promise.resolve().then(function () { return applyView(opening); })
          .then(function (said) {
            page.urlLive = true;
            if (said === 'answered' || said === 'filtered' || said === 'empty' ||
                said === 'superseded') {
              syncUrl();
            }
          })
          .catch(function (error) {
            page.urlLive = true;
            console.error(error);
          });
      } else {
        page.urlLive = true;
      }
      enableControls();
      markReady();
    })
    .catch(function (err) {
      const status = document.getElementById('status');
      status.textContent = 'Could not load ' + err.message;
      status.title = err.message;
      status.classList.add('failed');
      console.error(err);
      setBusy(false);
      markReady();
    });
}

// Draw the outlines, the mask, and the opening view.
function drawBoroughs(outlines) {
  walk.outlines = outlines;
  const windows = drawnOutlines(walk.outlines);

  page.rings = windows.map(function (feature) {
    return ringsOf(feature.geometry);
  }).flat();

  page.mask = maskOf(windows);
  if (page.mask) { page.mask.addTo(map); }

  drawBoroughEdges(windows);
  page.frame = focusBounds(windows);
  if (page.frame) { fitToFrame(page.frame); }
}

// Fit the map to a frame and hold it there.
function fitToFrame(frame) {
  map.fitBounds(frame);
  map.setMaxBounds(frame.pad(0.05));
  map.setMinZoom(map.getZoom());
}

// --- The walk times: the two filters, and the corners they colour ----------
const WALK_RAMPS = {
  metro: ['#08324F', '#0E5B85', '#2188BC', '#6FB6DD', '#BFE1F2'],
  park: ['#6B3300', '#94500B', '#BE7420', '#DFA254', '#F4D2A0']
};
const WALK_SHADES = 5;
const WALK_RING = '#141414';           // the dark edge every coloured dot wears
const WALK_RADII = { 3: 3.5, 4: 4.5, 5: 5.5, 6: 6.5, 7: 8.5, 'other': 5 };
const EDGE_STYLE = { color: '#334155', weight: 1, opacity: 0.55,
                     dashArray: '5 4', fill: false };

const page = { dots: null, metro: null, parks: null,
               metros: null, walkGroup: null, mask: null, graph: null,
               lookupGroup: null, pickGroup: null, pending: null,
               rings: null, frame: null, answered: false,
               cleared: false, arming: false, wired: false, drawToken: 0,
               scope: 'here', counts: null, last: null, ready: null,
               opened: false, urlLive: false, viewToken: 0,
               names: null, index: null, fuse: null, offers: null,
               picks: [], at: -1, typing: null, offerToken: 0 };

const walk = {
  outlines: null, layers: null, places: null, byChoice: null, board: null,
  corners: null, edges: null, asked: {}
};

// The value of a menu.
function valueOf(id) { return document.getElementById(id).value; }

// A time menu's value, or nothing.
function minutesOf(id) {
  const value = valueOf(id);
  return value === 'none' ? null : Number(value);
}

// The questions the menus hold.
function askFilters() {
  const asked = {};
  const park = minutesOf('park-minutes');
  if (park !== null) {
    asked.park = { family: 'park', minutes: park,
      layer: layerFor('park', valueOf('park-kind'), valueOf('park-band')) };
  }
  const metro = minutesOf('metro-minutes');
  if (metro !== null) {
    asked.metro = { family: 'metro', minutes: metro,
      layer: layerFor('metro', valueOf('metro-kind'), 'metro') };
  }
  return asked;
}

// Which of the five shades a walk falls in.
function shadeOf(seconds, minutes) {
  const band = minutes * 60 / WALK_SHADES;
  return Math.min(WALK_SHADES - 1, Math.floor(seconds / band));
}

// The colour of one shade of one ramp.
function shadeColour(family, shade) { return WALK_RAMPS[family][shade]; }

// The five bands' names for a time.
function shadeLabels(minutes) {
  const band = minutes / WALK_SHADES;
  const labels = [];
  for (let at = 0; at < WALK_SHADES; at += 1) {
    labels.push(at === 0
      ? 'under ' + whole(band) + ' min'
      : whole(at * band) + ' to ' + whole((at + 1) * band) + ' min');
  }
  return labels;
}

// A number, whole when it is one.
function whole(number) {
  return Number.isInteger(number) ? String(number) : number.toFixed(1);
}

// Two shades mixed, channel by channel.
function mixColour(one, other) {
  const channels = [1, 3, 5].map(function (at) {
    const first = parseInt(one.substr(at, 2), 16);
    const second = parseInt(other.substr(at, 2), 16);
    return ('0' + Math.round((first + second) / 2).toString(16)).slice(-2);
  });
  return '#' + channels.join('');
}

// A value for a key cell, or an ellipsis.
function count(value) {
  return value === null || value === undefined ? '&hellip;' : String(value);
}

// White or ink, whichever a shade can carry.
function inkOn(colour) {
  const value = parseInt(colour.slice(1), 16);
  const channels = [16, 8, 0].map(function (shift) {
    const channel = ((value >> shift) & 255) / 255;
    return channel <= 0.03928 ? channel / 12.92
                              : Math.pow((channel + 0.055) / 1.055, 2.4);
  });
  const luminance = 0.2126 * channels[0] + 0.7152 * channels[1] +
    0.0722 * channels[2];
  return luminance > 0.198 ? '#14181D' : '#FFFFFF';
}

// --- Reading the walk times off the map's own file ---------------------
// Read the walk times off the intersections file.
function readWalkData(dots) {
  page.dots = dots;
  walk.layers = dots.walk_layers || [];
  walk.places = {};
  walk.byChoice = {};
  walk.layers.forEach(function (layer, at) {
    walk.places[layer.id] = at;
    walk.byChoice[[layer.family, layer.kind, layer.band].join(' ')] = layer;
  });
  walk.board = { outside: dots.statements.outside,
                 noStreet: dots.statements.no_street,
                 unreachable: dots.statements.unreachable };
  walk.corners = dots.features.filter(function (feature) {
    return feature.properties.drawn === true;
  }).map(function (feature) { return feature.properties.id; });
  if (!walk.layers.length) {
    say('The intersections file carries no walk times, so no question about a ' +
      'walk can be answered.');
  }
}

// One corner's walk to one question, in seconds.
function walkedOf(number, family) {
  const pair = page.dots.features[number]
    .properties.walk[walk.places[walk.asked[family].layer.id]];
  return { seconds: pair[0], destination: pair[1] };
}

// The layer a set of filter choices is.
function layerFor(family, kind, band) {
  const layer = walk.byChoice[[family, kind, band].join(' ')];
  if (!layer) {
    throw new Error('the build has 0 layers for ' + family + ' ' + kind + ' ' + band);
  }
  return layer;
}

// Fill the filter menus from the file's own wording.
function describeWalk() {
  const data = page.dots;
  const missing = [];
  const measured = data.coverage.boroughs.map(function (entry) {
    return entry.name;
  });
  const flagged = drawnOutlines(walk.outlines);
  if (flagged.map(function (feature) { return feature.properties.name; })
      .join() !== measured.join()) {
    say('The build measured the corners of ' + measured.join(', ') +
      ' and this page draws ' + namesOf(flagged) + ': one of the two is wrong.');
  }
  fillMenu('park-kind', data.kinds, missing);
  fillMenu('park-band', data.bands, missing);
  fillMenu('metro-kind', data.metro_kinds, missing);
  const minutes = minuteChoices(data);
  fillMenu('park-minutes', minutes, missing);
  fillMenu('metro-minutes', minutes, missing);
  if (missing.length) {
    say('The page offers a choice the build does not have: ' +
      missing.join(', '));
  }
}

// The time menu's choices.
function minuteChoices(data) {
  return [{ key: 'none', label: 'n/a' }].concat(data.tick_minutes.map(
    function (minute) {
      return { key: String(minute), label: 'Within ' + minute + ' min' };
    }));
}

// Write one menu's options from the file's labels.
function fillMenu(id, entries, missing) {
  const select = document.getElementById(id);
  const words = {};
  entries.forEach(function (entry) { words[entry.key] = entry.label; });
  Array.prototype.forEach.call(select.options, function (option) {
    if (words[option.value] === undefined) {
      missing.push(id + ' "' + option.value + '"');
    } else {
      option.textContent = words[option.value];
    }
  });
  if (select.options.length !== entries.length) {
    missing.push(id + ' offers ' + select.options.length + ' choices');
  }
}

// The dashed edges round the 19 boroughs.
function drawBoroughEdges(windows) {
  if (!walk.outlines) {
    say('The borough outlines did not come with the base map, so the boroughs ' +
      'the page draws are not drawn round.');
    return;
  }
  if (!windows.length) {
    say('The outline file does not say which of its shapes this page draws, so ' +
      'none of them is drawn round.');
    return;
  }
  walk.edges = L.geoJSON({ type: 'FeatureCollection', features: windows }, {
    style: EDGE_STYLE,
    onEachFeature: function (feature, layer) {
      layer.bindTooltip(feature.properties.name);
    }
  }).addTo(map);
}

// Write a line in the status bar.
function say(message) {
  document.getElementById('status').textContent = message;
}

// Seconds, the way a reader would say them.
function formatWalk(seconds) {
  if (seconds < 60) { return '< 1 min'; }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) { return minutes + ' min'; }
  const hours = Math.floor(minutes / 60);
  const rest = minutes - hours * 60;
  return hours + ' h ' + (rest < 10 ? '0' + rest : rest) + ' min';
}

// A walk's length, the way a reader would say it.
function formatMetres(metres) {
  const stepped = Math.round(metres);
  if (stepped < 1000) { return stepped + ' m'; }
  const kilometres = stepped / 1000;
  return kilometres < 9.95 ? kilometres.toFixed(1) + ' km'
                           : String(Math.round(kilometres)) + ' km';
}

// --- The question, asked of one corner ------------------------------------
// What one corner looks like under the filters as they stand.
function lookOf(number, wanted) {
  const look = { kind: 'drawn', walks: {}, colour: null, gap: null };
  for (let at = 0; at < wanted.length; at += 1) {
    const family = wanted[at];
    const asking = walk.asked[family];
    const walked = walkedOf(number, family);
    if (walked.seconds >= walk.board.unreachable) {
      look.kind = 'nothing';
      look.gap = family;
      return look;
    }
    if (walked.seconds > asking.minutes * 60) {
      look.kind = 'beyond';
      return look;
    }
    look.walks[family] = {
      seconds: walked.seconds, shade: shadeOf(walked.seconds, asking.minutes),
      destination: walked.destination
    };
  }
  look.colour = wanted.length === 2
    ? mixColour(shadeColour('metro', look.walks.metro.shade),
                shadeColour('park', look.walks.park.shade))
    : shadeColour(wanted[0], look.walks[wanted[0]].shade);
  return look;
}

// --- Drawing the corners the filters pass ---------------------------------
// An empty tally for the legend.
function newCounts() {
  const zeros = function () { return [0, 0, 0, 0, 0]; };
  return {
    metro: zeros(), park: zeros(),
    cells: [zeros(), zeros(), zeros(), zeros(), zeros()],
    gaps: {}, drawn: 0, beyond: 0, total: walk.corners.length
  };
}

const SLICE_CORNERS = 2000;

// Run a slice on the next frame, or now under node.
function nextFrame(run) {
  if (typeof requestAnimationFrame === 'function') { requestAnimationFrame(run); }
  else { run(); }
}

// Draw the passing corners in slices, each with a popup.
function drawDots(wanted, counts, token, finished) {
  const features = page.dots.features;
  const ids = walk.corners;
  let at = 0;

  function slice() {
    if (token !== page.drawToken) { return; }
    const stop = Math.min(at + SLICE_CORNERS, ids.length);
    for (; at < stop; at += 1) {
      const number = ids[at];
      const look = lookOf(number, wanted);
      if (look.kind === 'nothing') {
        counts.gaps[look.gap] = (counts.gaps[look.gap] || 0) + 1;
        continue;
      }
      if (look.kind === 'beyond') { counts.beyond += 1; continue; }

      const feature = features[number];
      const marker = L.circleMarker(
        [feature.geometry.coordinates[1], feature.geometry.coordinates[0]], {
          radius: WALK_RADII[feature.properties.degree] || WALK_RADII.other,
          color: WALK_RING, weight: 1.4, fillColor: look.colour, fillOpacity: 0.95,
          bubblingMouseEvents: false
        });
      marker.bindPopup(function () { return cornerPopup(number, look); });
      page.walkGroup.addLayer(marker);

      counts.drawn += 1;
      if (wanted.length === 2) {
        counts.cells[look.walks.park.shade][look.walks.metro.shade] += 1;
      } else {
        counts[wanted[0]][look.walks[wanted[0]].shade] += 1;
      }
    }
    if (at < ids.length) { nextFrame(slice); } else { finished(); }
  }

  slice();
}

// Take the city's dots off the map, and stop any draw still in flight.
function clearCityDraw() {
  page.drawToken += 1;
  walk.asked = {};
  if (page.walkGroup) { page.walkGroup.clearLayers(); }
  if (map && typeof map.closePopup === 'function') { map.closePopup(); }
  if (walk.corners && typeof document !== 'undefined' &&
      document.getElementById('legend-body')) {
    drawLegend(newCounts(), []);
  }
  showMode();
}

// Take the last point answer off the map and out of the panel.
function clearPointAnswer(message) {
  clearPending();
  setError('');
  if (!page.answered && !page.last && !page.offers) { return false; }
  if (typeof document === 'undefined') {
    page.answered = false;
    page.last = null;
    page.offers = null;
    if (page.lookupGroup) { page.lookupGroup.clearLayers(); }
    return true;
  }
  if (!document.getElementById('lookup-body')) {
    page.answered = false;
    page.last = null;
    page.offers = null;
    if (page.lookupGroup) { page.lookupGroup.clearLayers(); }
    showMode();
    return true;
  }
  sayLookup(message ||
    'Nothing is shown: ask about an address or pick a spot on the map.');
  return true;
}

// --- What is always on the map --------------------------------------------
// Everything a filter changes goes through here.
function redraw() {
  const wanted = Object.keys(walk.asked);
  const counts = newCounts();
  if (page.walkGroup) { page.walkGroup.clearLayers(); }
  page.drawToken += 1;
  const token = page.drawToken;

  function settle() {
    if (token !== page.drawToken) { return; }
    if (page.metros && map.hasLayer(page.metros)) { page.metros.bringToFront(); }
    if (page.mask) { page.mask.bringToFront(); }
    if (page.lookupGroup) {
      page.lookupGroup.eachLayer(function (layer) {
        if (layer.bringToFront) { layer.bringToFront(); }
      });
    }
    if (page.pickGroup) {
      page.pickGroup.eachLayer(function (layer) {
        if (layer.bringToFront) { layer.bringToFront(); }
      });
    }
    if (walk.edges) { walk.edges.bringToBack(); }
    drawLegend(counts, wanted);
    checkAgainstBuild(counts, wanted);
    showMode();
  }

  if (wanted.length) { drawDots(wanted, counts, token, settle); }
  else { settle(); }
}

// What a click on a coloured dot says.
function cornerPopup(number, look) {
  const properties = page.dots.features[number].properties;
  const lines = ['<strong>' + escapeHtml(properties.popup_title) + '</strong>'];
  if (properties.drawn === true) {
    lines.push('<span class="dim">' + escapeHtml(properties.borough) + '</span>');
  }
  ['park', 'metro'].forEach(function (family) {
    const walked = look.walks[family];
    if (!walked) { return; }
    lines.push(escapeHtml(family === 'metro' ? 'Metro' : 'Green space') + ': <b>' +
      escapeHtml(formatWalk(walked.seconds)) + '</b> to ' +
      escapeHtml(destinationName(family, walked.destination)));
  });
  return lines.join('<br>');
}

// A destination's name, from its own file.
function destinationName(family, number) {
  const opened = (family === 'metro' ? page.metro : page.parks).features[number];
  if (!opened) { return 'a place the file no longer holds'; }
  return family === 'metro' ? opened.properties.popup_name
                            : opened.properties.popup_title;
}

// --- The legend -----------------------------------------------------------
// The four marks and the two units, before any question.
function keyLegend() {
  return '<p class="key-title">What the map draws</p>' +
    '<ul class="key" role="list">' +
      '<li><span class="swatch park" aria-hidden="true"></span>' +
        'Green space, as the city drew it</li>' +
      '<li><span class="swatch station" aria-hidden="true"></span>Metro station</li>' +
      '<li><span class="swatch entrance" aria-hidden="true"></span>Metro entrance</li>' +
      '<li><span class="swatch corner" aria-hidden="true"></span>' +
        'Street corner, coloured by its walk</li>' +
    '</ul>' +
    '<p class="key-note">Dot size: the number of streets that meet at the corner. ' +
      'Bands are walking minutes, darkest first; each cell counts the corners in it.</p>';
}

// The key, the grid, and the question the map is answering.
function drawLegend(counts, wanted) {
  document.getElementById('legend-body').innerHTML = [
    keyLegend(),
    legendTable(counts, wanted),
    '<p class="question">' + escapeHtml(questionText(wanted)) + '</p>',
    axisNote(wanted)
  ].join('');
}

// The question the map is answering, in words.
function questionText(wanted) {
  if (page.answered) {
    return 'The map is showing the walks from the point you asked about.';
  }
  if (page.scope === 'here') {
    return 'Click a spot on the map, or type an address above, to see its walks.';
  }
  if (!wanted.length) {
    return 'Set a walking time above to colour the map.';
  }
  return 'Walk time to ' + askingText(wanted[0]) + (wanted.length === 1 ? '.' :
    ' and to ' + askingText(wanted[1]) + ': a dot is drawn only where both walks ' +
    'are inside their own time.');
}

// One family's half of that question.
function askingText(family) {
  const asked = walk.asked[family];
  if (family === 'metro') {
    return labelOf('metro_kinds', asked.layer.kind).toLowerCase() +
      ' within ' + asked.minutes + ' min';
  }
  return 'a green space (' + labelOf('kinds', asked.layer.kind).toLowerCase() +
    ', ' + labelOf('bands', asked.layer.band).toLowerCase() + ') within ' +
    asked.minutes + ' min';
}

// A choice's label, from the file.
function labelOf(list, key) {
  const found = page.dots[list].filter(function (entry) {
    return entry.key === key;
  });
  return found.length ? found[0].label : key;
}

// A band name, short enough for a table header.
function shortLabel(label) {
  const shorter = label.replace(' min', '').replace('under ', '<');
  return escapeHtml(shorter).replace(' to ', '&ndash;');
}

// The key's grid, five bands by five.
function legendTable(counts, wanted) {
  const both = wanted.length === 2;
  const only = wanted.length === 1 ? wanted[0] : null;
  if (!wanted.length) { return ''; }
  const across = both ? shadeLabels(walk.asked.metro.minutes)
    : only ? shadeLabels(walk.asked[only].minutes) : null;
  const down = both ? shadeLabels(walk.asked.park.minutes) : null;
  const askedEdge = ' data-asked';

  const head = ['<tr><th></th>'];
  for (let col = 0; col < WALK_SHADES; col += 1) {
    head.push(across
      ? '<th' + (col === WALK_SHADES - 1 ? askedEdge : '') + '>' +
        shortLabel(across[col]) + '</th>'
      : '<th></th>');
  }
  head.push('</tr>');

  const rows = [];
  for (let at = 0; at < WALK_SHADES; at += 1) {
    const row = [down
      ? '<th' + (at === WALK_SHADES - 1 ? askedEdge : '') + '>' +
        shortLabel(down[at]) + '</th>'
      : '<th></th>'];
    for (let col = 0; col < WALK_SHADES; col += 1) {
      row.push(keyCell(counts, wanted, at, col));
    }
    rows.push('<tr>' + row.join('') + '</tr>');
  }
  return '<table class="blend">' + head.join('') + rows.join('') + '</table>';
}

// One cell of the grid: its shade and its count.
function keyCell(counts, wanted, at, col) {
  if (wanted.length === 2) {
    const here = counts.cells[at][col];
    if (!here) { return '<td class="cell blank">&middot;</td>'; }
    const mixed = mixColour(shadeColour('metro', col), shadeColour('park', at));
    return '<td class="cell"' + filled(mixed) + '>' + count(here) + '</td>';
  }
  if (wanted.length === 1 && at === 0) {
    const shade = shadeColour(wanted[0], col);
    return '<td class="cell"' + filled(shade) + '>' +
      count(counts[wanted[0]][col]) + '</td>';
  }
  return '<td class="cell blank"></td>';
}

// A cell's shade, and the colour of the number on it.
function filled(colour) {
  return ' style="background:' + colour + ';color:' + inkOn(colour) + '"';
}

// The line under the grid, plus the hectare note when asked.
function axisNote(wanted) {
  return '<p class="axis">' + axisText(wanted) + hectareNote() + '</p>';
}

// That line's words.
function axisText(wanted) {
  if (wanted.length === 2) {
    return 'Metro across, green spaces down, both in minutes; each cell counts ' +
      'the corners inside both.';
  }
  if (wanted.length === 1) {
    return 'Bands are walking minutes, closest first; each cell counts the ' +
      'corners inside it.';
  }
  return '';
}

// The hectare explanation, only for a size question.
function hectareNote() {
  const asked = walk.asked.park;
  if (!asked || asked.layer.band === 'any') { return ''; }
  return ' A size band is in hectares, and one hectare is 100 m by 100 m.';
}

// --- Reading the header, and answering it ---------------------------------
// Wire the filter menus and the reset button.
function wireFilters() {
  ['park-minutes', 'park-kind', 'park-band', 'metro-minutes', 'metro-kind']
    .forEach(function (id) {
      document.getElementById(id).addEventListener('change', function () {
        page.viewToken += 1;
        setScope('city');
        afterChange();
      });
    });
  const reset = document.getElementById('walk-reset');
  if (reset) {
    reset.addEventListener('click', function () {
      page.viewToken += 1;
      resetFilters();
    });
  }
  if (Object.keys(askFilters()).length) { setScope('city'); }
  if (document.readyState === 'complete') {
    afterChange(true);
  } else {
    window.addEventListener('load', function () { afterChange(true); }, { once: true });
  }
}

// A filter changed: read the menus and redraw. The first, automatic read
// leaves the address bar alone; a reader's change writes the view into it.
function afterChange(initial) {
  try {
    armOff();
    clearPending();
    setError('');
    walk.asked = askFilters();
    if (Object.keys(walk.asked).length) {
      clearAnswer();
    } else if (page.cleared) {
      page.cleared = false;
      sayLookup('Nothing is drawn: the filters are back on n/a. Set a filter, ' +
        'or ask about an address.');
    }
    redraw();
    if (!initial) { syncUrl(); }
  } catch (error) {
    walk.asked = {};
    redraw();
    say('The walk times could not be read: ' + error.message);
    console.error(error);
  }
}

// Take the address answer off the map for the filters.
function clearAnswer() {
  if (!page.answered) { return false; }
  page.cleared = true;
  sayLookup('The filters are showing instead, so the answer was taken off the ' +
    'map. Ask about that address again to bring it back.');
  return true;
}

const FILTER_NONE = { 'park-minutes': 'none', 'metro-minutes': 'none',
                      'park-kind': 'any', 'park-band': 'any', 'metro-kind': 'any' };

// Put every menu back to n/a.
function resetFilters() {
  let cleared = 0;
  Object.keys(FILTER_NONE).forEach(function (id) {
    const menu = document.getElementById(id);
    if (menu && menu.value !== FILTER_NONE[id]) {
      menu.value = FILTER_NONE[id];
      cleared += 1;
    }
  });
  if (cleared) { afterChange(); }
  return cleared;
}

// Compare a draw with the build's own count.
function checkAgainstBuild(counts, wanted) {
  if (wanted.length !== 1) { return; }
  const family = wanted[0];
  const asked = walk.asked[family];
  const within = asked.layer.within[String(asked.minutes)];
  const here = counts[family].reduce(function (sum, value) {
    return sum + value;
  }, 0);
  if (within !== undefined && within !== here) {
    say('The build counted ' + within + ' corners within ' + asked.minutes +
      ' minutes and the page drew ' + here + ': one of the two is wrong.');
  }
}

// --- The address: a graph, a street name, and a walk made here -------------
const ADDRESS_GRAPH = 'data/walk_graph.json';
const SNAP_METRES = 100;       // how far a point may be from the street it is on
const STREET_TYPO = 0.9;       // how alike two street names must be to be one name
const SUGGEST_SHOWN = 6;       // streets offered at once, under the field and in a refusal
const SUGGEST_FLOOR = 0.5;     // how unlike a typing a street may be and still be listed
const OFFER_FLOOR = 0.8;       // how alike a name must be to be offered as a correction
const NEAR_BLOCK = 100;        // how far outside a range a number may be and fit
const DESTINATION_PARKS = 3;
const DESTINATION_STATIONS = 2;
const SNAP_CELL = 200;         // metres across one square of the snapping grid

const ISLAND_LAT = 45.52;
const LON_METRES = 111320 * Math.cos(ISLAND_LAT * Math.PI / 180);
const LAT_METRES = 110540;

const STREET_TYPES = {
  boul: 'boulevard', bd: 'boulevard',
  av: 'avenue', ave: 'avenue',
  ch: 'chemin', chem: 'chemin',
  pl: 'place', plc: 'place',
  crt: 'croissant', crois: 'croissant',
  mont: 'montee', rte: 'route',
  st: 'saint', ste: 'sainte',
  cds: 'cote'
};

const TYPE_WORDS = ['rue', 'avenue', 'boulevard', 'chemin', 'place',
  'croissant', 'montee', 'route', 'cote', 'rang', 'autoroute', 'impasse',
  'allee', 'sentier', 'pont', 'voie', 'square', 'quai', 'terrasse', 'ruelle'];

const ORDINAL_SUFFIX = { e: 'e', er: 'e', ere: 'e', re: 'e',
                         eme: 'e', ieme: 'e',
                         th: 'e', st: 'e', nd: 'e', rd: 'e' };

// One word with its ordinal folded.
function ordinalWord(word) {
  const parts = word.match(/^(\d+)([a-z]+)$/);
  return parts && ORDINAL_SUFFIX[parts[2]] === 'e' ? parts[1] + 'e' : word;
}

// One spelling of a name, for comparing two names.
function tidy(text) {
  return String(text)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\u0153/g, 'oe').replace(/\u00e6/g, 'ae')
    .toLowerCase()
    .replace(/\b(\d+)\s+(?:ieme|eme|ere|er|re|th|st|nd|rd|e)(?=\s|$)/g, '$1e')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .map(function (word) {
      return ordinalWord(STREET_TYPES[word] || word);
    })
    .join(' ');
}

// The same name with its type word set aside.
function withoutType(key) {
  const words = key.split(' ');
  return words.length > 1 && TYPE_WORDS.indexOf(words[0]) >= 0
    ? words.slice(1).join(' ') : key;
}

// The same name with its ordinal set aside.
function ordinalFree(key) {
  return key.replace(/\b(\d+)e\b/g, '$1');
}

// The same name with its words sorted.
function anyOrder(key) {
  return key.split(' ').sort().join(' ');
}

// How alike two names are, from 0 to 1.
function similarity(one, other, floor) {
  if (one === other) { return 1; }
  const longest = Math.max(one.length, other.length);
  if (!longest) { return 0; }
  const reach = floor === undefined ? STREET_TYPO : floor;
  if (Math.abs(one.length - other.length) > longest * (1 - reach)) {
    return 0;
  }
  return 1 - distance(one, other) / longest;
}

// The letter-change distance between two names.
function distance(one, other) {
  let before = [];
  for (let at = 0; at <= other.length; at += 1) { before.push(at); }
  for (let down = 1; down <= one.length; down += 1) {
    const here = [down];
    for (let across = 1; across <= other.length; across += 1) {
      here.push(Math.min(
        before[across] + 1,
        here[across - 1] + 1,
        before[across - 1] +
          (one.charAt(down - 1) === other.charAt(across - 1) ? 0 : 1)));
    }
    before = here;
  }
  return before[other.length];
}

// --- Reading the graph once into the shape the lookups want ----------------
// Read the graph into the shapes the lookups want.
function prepareGraph(document) {
  const graph = document;
  graph.groups = [];                  // one per distinct street name
  graph.groupAt = {};                 // that name -> its place in the list
  graph.bareAt = {};                  // the same, with the type word taken off
  graph.ordAt = {};                   // the same, with the ordinal set aside
  graph.sortAt = {};                  // the same, with the words in any order
  document.names.forEach(function (name, index) {
    const key = tidy(name);
    if (graph.groupAt[key] === undefined) {
      graph.groupAt[key] = graph.groups.length;
      graph.groups.push({ key: key, bare: withoutType(key),
                          names: [index], rows: [] });
    } else {
      graph.groups[graph.groupAt[key]].names.push(index);
    }
  });
  graph.groups.forEach(function (group, index) {
    if (graph.bareAt[group.bare] === undefined) { graph.bareAt[group.bare] = index; }
    const ordinal = ordinalFree(group.key);
    if (graph.ordAt[ordinal] === undefined) { graph.ordAt[ordinal] = index; }
    const ordered = anyOrder(group.key);
    if (graph.sortAt[ordered] === undefined) { graph.sortAt[ordered] = index; }
  });
  const groupOfName = document.names.map(function (name) {
    return graph.groupAt[tidy(name)];
  });
  document.roads.forEach(function (row) {
    graph.groups[groupOfName[row[0]]].rows.push(row);
  });
  graph.grid = linkGrid(document);
  return graph;
}

function findStreet(graph, text) {
  const wanted = tidy(text);
  const bare = withoutType(wanted);
  const nearest = [];
  let best = null;
  graph.groups.forEach(function (group, index) {
    const score = Math.max(similarity(wanted, group.key),
                           similarity(bare, group.bare));
    if (!best || score > best.score) { best = { index: index, score: score }; }
    nearest.push({ index: index, score: score, name: graph.names[group.names[0]] });
  });
  nearest.sort(function (one, other) { return other.score - one.score; });
  const closest = nearest.slice(0, 3);

  if (graph.groupAt[wanted] !== undefined) {
    return { found: true, index: graph.groupAt[wanted], how: 'exact',
             score: 1, nearest: closest };
  }
  if (graph.bareAt[bare] !== undefined) {
    const index = graph.bareAt[bare];
    return { found: true, index: index, how: 'type-free',
             score: similarity(bare, graph.groups[index].bare),
             nearest: closest };
  }
  const flat = ordinalFree(wanted);
  const flatBare = ordinalFree(bare);
  const ordinal = graph.ordAt[flat] !== undefined ? graph.ordAt[flat]
    : graph.ordAt[flatBare];
  if (ordinal !== undefined) {
    return { found: true, index: ordinal, how: 'ordinal',
             score: similarity(wanted, graph.groups[ordinal].key),
             nearest: closest };
  }
  const ordered = graph.sortAt[anyOrder(wanted)];
  if (ordered !== undefined) {
    return { found: true, index: ordered, how: 're-ordered',
             score: similarity(wanted, graph.groups[ordered].key),
             nearest: closest };
  }
  if (best && best.score >= STREET_TYPO) {
    return { found: true, index: best.index, how: 'fuzzy',
             score: best.score, nearest: closest };
  }
  return { found: false, nearest: closest };
}

function suggestStreets(graph, text, number, count, floor) {
  const lowest = floor === undefined ? SUGGEST_FLOOR : floor;
  const wanted = tidy(text);
  const bare = withoutType(wanted);
  const flat = ordinalFree(wanted);
  const flatBare = ordinalFree(bare);
  const ordered = anyOrder(wanted);
  const found = [];
  graph.groups.forEach(function (group, index) {
    let score = Math.max(similarity(wanted, group.key, lowest),
                         similarity(bare, group.bare, lowest));
    if (group.key === wanted || group.bare === bare) {
      score = 1;
    } else if (ordinalFree(group.key) === flat
               || ordinalFree(group.bare) === flatBare) {
      score = Math.max(score, 0.97);
    } else if (anyOrder(group.key) === ordered) {
      score = Math.max(score, 0.96);
    }
    if (score < lowest) { return; }
    found.push({
      index: index, score: score, name: graph.names[group.names[0]],
      holds: number === undefined || number === null ? null
        : findNumber(group.rows, number) !== null
    });
  });
  found.sort(function (one, other) {
    if (one.holds !== other.holds) { return one.holds ? -1 : 1; }
    return other.score - one.score;
  });
  return found.slice(0, count || SUGGEST_SHOWN);
}

// The number and the street in a line of text.
function splitAddress(text) {
  const asked = String(text).trim().match(/^(\d+)\s*(.*)$/);
  if (!asked || !asked[2]) { return null; }
  return { number: Number(asked[1]), street: asked[2] };
}

// --- A number on a street, and the point it stands at ----------------------
// Where along its street a number lies.
function findNumber(rows, number) {
  let held = null;
  let near = null;
  rows.forEach(function (row) {
    [[row[3], row[4], 'left'], [row[5], row[6], 'right']]
      .forEach(function (side) {
        const deb = side[0];
        const fin = side[1];
        if (!deb || !fin || deb === fin) { return; }
        const share = (number - deb) / (fin - deb);
        if (share >= 0 && share <= 1) {
          if (!held || Math.abs(share - 0.5) < Math.abs(held.share - 0.5)) {
            held = { row: row, side: side[2], share: share, gap: 0 };
          }
          return;
        }
        const low = Math.min(deb, fin);
        const high = Math.max(deb, fin);
        const gap = number < low ? low - number : number - high;
        if (gap > 0 && gap <= NEAR_BLOCK && (!near || gap < near.gap)) {
          near = { row: row, side: side[2], gap: gap,
                   share: Math.max(0, Math.min(1, share)) };
        }
      });
  });
  return held || near;
}

// The point a number stands at.
function pointOn(graph, found) {
  const start = graph.nodes[found.row[1]];
  const end = graph.nodes[found.row[2]];
  return [start[0] + (end[0] - start[0]) * found.share,
          start[1] + (end[1] - start[1]) * found.share];
}

// What a line of text resolves to.
function addressPoint(graph, text) {
  const asked = splitAddress(text);
  if (!asked) { return { kind: 'no-number' }; }
  const street = findStreet(graph, asked.street);
  if (!street.found) {
    return { kind: 'no-street', asked: asked, nearest: street.nearest };
  }
  const group = graph.groups[street.index];
  const found = findNumber(group.rows, asked.number);
  const name = graph.names[group.names[0]];
  if (!found) {
    return { kind: 'no-block', asked: asked, how: street.how, name: name };
  }
  return { kind: 'found', asked: asked, how: street.how, name: name,
           gap: found.gap, point: pointOn(graph, found) };
}

// --- The network under a point --------------------------------------------
// The links filed by 200 m square, for snapping.
function linkGrid(graph) {
  const cells = {};
  graph.links.forEach(function (link, index) {
    const one = graph.nodes[link[0]];
    const other = graph.nodes[link[1]];
    const west = Math.floor(Math.min(one[0], other[0]) * LON_METRES / SNAP_CELL);
    const east = Math.floor(Math.max(one[0], other[0]) * LON_METRES / SNAP_CELL);
    const south = Math.floor(Math.min(one[1], other[1]) * LAT_METRES / SNAP_CELL);
    const north = Math.floor(Math.max(one[1], other[1]) * LAT_METRES / SNAP_CELL);
    for (let cx = west; cx <= east; cx += 1) {
      for (let cy = south; cy <= north; cy += 1) {
        const key = cx + ':' + cy;
        if (cells[key]) { cells[key].push(index); } else { cells[key] = [index]; }
      }
    }
  });
  return cells;
}

// How far a point is from one link, and where it lands.
function nearestOnLink(graph, index, point) {
  const link = graph.links[index];
  const start = graph.nodes[link[0]];
  const end = graph.nodes[link[1]];
  const across = (point[0] - start[0]) * LON_METRES;
  const up = (point[1] - start[1]) * LAT_METRES;
  const along = (end[0] - start[0]) * LON_METRES;
  const rise = (end[1] - start[1]) * LAT_METRES;
  const square = along * along + rise * rise;
  const share = square === 0 ? 0
    : Math.max(0, Math.min(1, (across * along + up * rise) / square));
  return { link: index, share: share, length: Math.sqrt(square),
           metres: Math.hypot(across - share * along, up - share * rise) };
}

// The nearest link to a point, within reach.
function snapToNetwork(graph, point, reach) {
  const cx = Math.floor(point[0] * LON_METRES / SNAP_CELL);
  const cy = Math.floor(point[1] * LAT_METRES / SNAP_CELL);
  let best = null;
  for (let west = -1; west <= 1; west += 1) {
    for (let south = -1; south <= 1; south += 1) {
      const listed = graph.grid[(cx + west) + ':' + (cy + south)];
      if (!listed) { continue; }
      listed.forEach(function (index) {
        const hit = nearestOnLink(graph, index, point);
        if (!best || hit.metres < best.metres) { best = hit; }
      });
    }
  }
  return best && best.metres <= reach ? best : null;
}

// --- The search ------------------------------------------------------------
const GRAPH_PARTS = 100;

// The corners' links in flat arrays, built once.
function prepareSearch(graph) {
  if (graph.start) { return graph; }
  const corners = graph.nodes.length;
  const start = new Int32Array(corners + 1);
  graph.links.forEach(function (link) {
    start[link[0] + 1] += 1;
    start[link[1] + 1] += 1;
  });
  for (let at = 0; at < corners; at += 1) { start[at + 1] += start[at]; }
  const other = new Int32Array(start[corners]);
  const length = new Int32Array(start[corners]);
  const next = start.slice(0, corners);
  graph.links.forEach(function (link) {
    other[next[link[0]]] = link[1];
    length[next[link[0]]] = link[2];
    next[link[0]] += 1;
    other[next[link[1]]] = link[0];
    length[next[link[1]]] = link[2];
    next[link[1]] += 1;
  });
  graph.start = start;
  graph.other = other;
  graph.length = length;
  return graph;
}

// Dijkstra from a point on the network.
function walkNetwork(graph, seeds) {
  prepareSearch(graph);
  const corners = graph.nodes.length;
  const metres = new Float64Array(corners);
  const came = new Int32Array(corners);
  metres.fill(Infinity);
  came.fill(-1);
  const heap = [];
  const key = [];

  function swap(one, other) {
    const corner = heap[one];
    heap[one] = heap[other];
    heap[other] = corner;
    const far = key[one];
    key[one] = key[other];
    key[other] = far;
  }

  function push(corner, distance) {
    heap.push(corner);
    key.push(distance);
    let at = heap.length - 1;
    while (at > 0) {
      const up = (at - 1) >> 1;
      if (key[up] <= key[at]) { break; }
      swap(up, at);
      at = up;
    }
  }

  function pop() {
    const corner = heap[0];
    const distance = key[0];
    const last = heap.length - 1;
    heap[0] = heap[last];
    key[0] = key[last];
    heap.pop();
    key.pop();
    let at = 0;
    for (;;) {
      const left = at * 2 + 1;
      const right = left + 1;
      let small = at;
      if (left < heap.length && key[left] < key[small]) { small = left; }
      if (right < heap.length && key[right] < key[small]) { small = right; }
      if (small === at) { break; }
      swap(at, small);
      at = small;
    }
    return { corner: corner, metres: distance };
  }

  seeds.forEach(function (seed) {
    if (seed.metres < metres[seed.corner]) {
      metres[seed.corner] = seed.metres;
      push(seed.corner, seed.metres);
    }
  });

  while (heap.length) {
    const here = pop();
    if (here.metres > metres[here.corner]) { continue; }
    const last = graph.start[here.corner + 1];
    for (let at = graph.start[here.corner]; at < last; at += 1) {
      const other = graph.other[at];
      const step = here.metres + graph.length[at] / GRAPH_PARTS;
      if (step < metres[other]) {
        metres[other] = step;
        came[other] = here.corner;
        push(other, step);
      }
    }
  }
  return { metres: metres, came: came };
}

// The nearest destinations of one family.
function nearestDestinations(graph, metres, destinations, count) {
  const found = [];
  destinations.forEach(function (destination) {
    let best = null;
    destination[1].forEach(function (gateway) {
      const away = metres[gateway[0]];
      if (!isFinite(away)) { return; }
      const total = away + gateway[1] / GRAPH_PARTS;
      if (!best || total < best.metres) {
        best = { metres: total, corner: gateway[0] };
      }
    });
    if (best) {
      best.destination = destination[0];
      found.push(best);
    }
  });
  found.sort(function (one, other) { return one.metres - other.metres; });
  return found.slice(0, count);
}

// The corners a walk went through.
function routeOf(graph, came, target) {
  const corners = [];
  let corner = target;
  while (corner !== -1 && corners.length <= graph.nodes.length) {
    corners.push(corner);
    corner = came[corner];
  }
  corners.reverse();
  return corners.map(function (index) { return graph.nodes[index]; });
}

// One lookup, from a point: the walks and their lines.
function lookupAt(graph, point, reach, counts) {
  const snap = snapToNetwork(graph, point, reach || SNAP_METRES);
  if (!snap) { return { kind: 'no-street', point: point }; }
  const link = graph.links[snap.link];
  const length = link[2] / GRAPH_PARTS;
  const seeds = [
    { corner: link[0], metres: snap.share * length },
    { corner: link[1], metres: (1 - snap.share) * length }
  ];
  const searched = walkNetwork(graph, seeds);
  const walks = [];
  const wanted = counts || countsNow();
  [['park', graph.parks, wanted.park],
   ['metro', graph.stations, wanted.metro]]
    .forEach(function (family) {
      nearestDestinations(graph, searched.metres, family[1], family[2])
        .forEach(function (found) {
          walks.push({
            family: family[0], destination: found.destination,
            metres: found.metres, corner: found.corner,
            seconds: found.metres / graph.meta.walk_speed_mps,
            line: routeOf(graph, searched.came, found.corner)
          });
        });
    });
  walks.sort(function (one, other) { return one.metres - other.metres; });
  return { kind: 'found', point: point, snap: snap, walks: walks };
}

// How many of each kind an answer holds.
function countsNow() {
  return page.counts || { park: DESTINATION_PARKS, metro: DESTINATION_STATIONS };
}

// Read the two count menus.
function readCounts() {
  const known = countsNow();
  page.counts = { park: countAsked('park-count', known.park),
                  metro: countAsked('metro-count', known.metro) };
  return page.counts;
}

// One count menu, or the fallback.
function countAsked(id, fallback) {
  if (typeof document === 'undefined') { return fallback; }
  const field = document.getElementById(id);
  const value = field ? Number(field.value) : NaN;
  return value >= 1 && value <= 5 && value % 1 === 0 ? value : fallback;
}

// --- The lookup on the page -----------------------------------------------
// Five route colours and five dash patterns: enough for the five walks an
// answer holds by default, and still distinguishable when a reader asks for
// the full five of each kind.
const LOOKUP_ROUTE_STYLES = [
  { color: '#1565C0', dashArray: '10 5' },
  { color: '#C62828', dashArray: '6 4' },
  { color: '#00838F', dashArray: '2 4' },
  { color: '#6A1B9A', dashArray: '12 5' },
  { color: '#EF6C00', dashArray: '4 6' }
];
const LOOKUP_ROUTE_WEIGHT = 4;
const LOOKUP_ROUTE_OPACITY = 0.9;

// One route's pen. Routes beyond the first five reuse the colours with a
// different dash, so no two lines are drawn the same way.
function lookupRouteStyle(index) {
  const at = Math.abs(Math.floor(index)) || 0;
  const base = LOOKUP_ROUTE_STYLES[at % LOOKUP_ROUTE_STYLES.length];
  const turn = Math.floor(at / LOOKUP_ROUTE_STYLES.length);
  return {
    color: base.color,
    weight: LOOKUP_ROUTE_WEIGHT,
    opacity: LOOKUP_ROUTE_OPACITY,
    lineCap: 'round',
    bubblingMouseEvents: false,
    dashArray: turn === 0 ? base.dashArray
      : turn % 2 ? '1 5' : '14 6'
  };
}

const LOOKUP_HALO = { radius: 17, stroke: false, fillColor: '#1F2D5A',
                      fillOpacity: 0.16, bubblingMouseEvents: false };
const LOOKUP_START = { radius: 7, color: '#ffffff', weight: 2.5,
                       fillColor: '#1F2D5A', fillOpacity: 1,
                       bubblingMouseEvents: false };
const LOOKUP_PARK_END = { radius: 5, color: '#1B5E20', weight: 2,
                          fillColor: '#66BB6A', fillOpacity: 1,
                          bubblingMouseEvents: false };
const LOOKUP_ENTRANCE = { radius: 6.5, color: '#4A4A4A', weight: 2,
                          fillColor: '#FFFFFF', fillOpacity: 1,
                          bubblingMouseEvents: false };
const LOOKUP_PENDING = { radius: 8, color: '#7C2D12', weight: 2.5,
                         fillColor: '#FB923C', fillOpacity: 0.95,
                         bubblingMouseEvents: false };
const LOOKUP_REFUSED = { radius: 8, color: '#7F1D1D', weight: 2.5,
                         fillColor: '#FCA5A5', fillOpacity: 0.95,
                         bubblingMouseEvents: false };
const LOOKUP_PARK = { color: '#0B3D0F', weight: 3, opacity: 0.95,
                      fillColor: '#A5D6A7', fillOpacity: 0.45,
                      bubblingMouseEvents: false };
const LOOKUP_PARK_HALO = { color: '#FFFFFF', weight: 8, opacity: 0.8,
                           fill: false, interactive: false,
                           bubblingMouseEvents: false };
const LOOKUP_ZOOM = 16;    // the closest the map is taken to an answer
const LOOKUP_PAD = 40;     // pixels of margin round the six points fitted
const REFUSED_OUTSIDE = 'That spot is outside the 19 boroughs this map ' +
  'measures. The grey areas are independent municipalities, so there is ' +
  'nowhere to start walking from.';
const REFUSED_STREET = 'No street within ' + SNAP_METRES + ' m of that spot, ' +
  'so there is nowhere to start walking from.';

const PHOTON_ASSIST = true;
const PHOTON_URL = 'https://photon.komoot.io/api/';
const PHOTON_LIMIT = 5;
const PHOTON_WAIT = 3000;              // milliseconds before the question is dropped
const PHOTON_AT = { lat: ISLAND_LAT, lon: -73.58 };

const photon = { spelt: {} };

// The street names in Photon's answer, Montreal only.
function namesOfPhoton(answer) {
  const features = answer && answer.features ? answer.features : [];
  const names = [];
  features.forEach(function (feature) {
    const props = feature.properties || {};
    if (!props.name || props.osm_key !== 'highway') { return; }
    if (tidy(props.city || '') !== 'montreal') { return; }
    if (names.indexOf(props.name) < 0) { names.push(props.name); }
  });
  return names;
}

// Photon, asked for the spelling of one street.
function askPhoton(text) {
  return new Promise(function (resolve) {
    let settled = false;
    const timer = setTimeout(function () { finish([]); }, PHOTON_WAIT);

    function finish(names) {
      if (settled) { return; }
      settled = true;
      clearTimeout(timer);
      resolve(names);
    }

    const url = PHOTON_URL + '?q=' + encodeURIComponent(text) +
      '&limit=' + PHOTON_LIMIT + '&lat=' + PHOTON_AT.lat +
      '&lon=' + PHOTON_AT.lon;
    fetch(url).then(function (response) {
      if (!response.ok) {
        throw new Error('HTTP ' + response.status + ' from Photon');
      }
      return response.json();
    }).then(function (answer) {
      finish(namesOfPhoton(answer));
    }).catch(function (error) {
      console.error(error);
      finish([]);
    });
  });
}

// The address asked again with each spelling Photon offers.
function reSpell(graph, split) {
  const key = tidy(split.street);
  if (!photon.spelt[key]) {
    photon.spelt[key] = askPhoton(split.street).then(function (names) {
      for (let at = 0; at < names.length; at += 1) {
        const again = addressPoint(graph, split.number + ' ' + names[at]);
        if (again.kind === 'found') {
          again.how = 're-spelt';
          return again;
        }
      }
      return null;
    });
  }
  return photon.spelt[key];
}

// The street graph, fetched once a visit.
function loadGraph() {
  if (!page.graph) {
    page.graph = loadGeojson(ADDRESS_GRAPH).then(function (document) {
      return prepareGraph(document);
    });
    page.graph.catch(function () { page.graph = null; });
  }
  return page.graph;
}

// --- Arming the map --------------------------------------------------------
// A layer that belongs to an answer, not to the base map.
function answerLayer(layer) {
  if (!layer) { return false; }
  return ['lookupGroup', 'pickGroup', 'walkGroup'].some(function (name) {
    const group = page[name];
    return !!group && typeof group.hasLayer === 'function' &&
      group.hasLayer(layer);
  });
}

// What one click on the map means.
function clickMeans(event, live) {
  if (answerLayer(event.layer)) { return 'layer'; }
  return live ? 'ask' : 'nothing';
}

// Whether a click may pick a point without pressing the button.
function liveMap(armed, scope) {
  return armed === true || scope === 'here';
}

// What to do with a click, once the layer under it is known.
function clickAction(means, answered, inside) {
  if (means === 'nothing' || means === 'layer') { return means; }
  if (!inside) { return 'refuse'; }
  return answered ? 'confirm' : 'ask';
}

const HINT_RESTING = '';
const HINT_HERE = 'Click a spot on the map, or type an address above, to see ' +
  'its walks.';
const HINT_SECOND = 'Click another spot on the map to move the answer. You ' +
  'will confirm before it changes.';
const HINT_CONFIRM = 'New spot marked. Choose Use this point to move the ' +
  'answer, or press Escape to keep this view.';
const HINT_REFUSED = 'No walk can start there. Click inside the coloured ' +
  'boroughs, or type an address.';
const HINT_ARMED = 'Map armed: click a point to ask about it. Escape, or the ' +
  'button again, puts it down.';

// The line under the field when no click is waiting to be confirmed.
function restingHint() {
  if (!page.wired || page.scope !== 'here') { return HINT_RESTING; }
  return page.answered ? HINT_SECOND : HINT_HERE;
}

function refreshHint() {
  setHint(page.arming ? HINT_ARMED : restingHint());
}

// Write the line under the field.
function setHint(text) {
  if (typeof document === 'undefined' || !document.getElementById) { return; }
  const hint = document.getElementById('lookup-hint');
  if (hint) { hint.textContent = text; }
}

// Write the failure line under the field, or hide it again.
function setError(text) {
  if (typeof document === 'undefined' || !document.getElementById) { return; }
  const box = document.getElementById('lookup-error');
  if (!box) { return; }
  if (!text) {
    box.textContent = '';
    if (typeof box.setAttribute === 'function') {
      box.setAttribute('hidden', '');
    }
    return;
  }
  if (typeof box.removeAttribute === 'function') {
    box.removeAttribute('hidden');
  }
  box.textContent = text;
}

// Write one of the two panels' state words.
function setState(id, text) {
  const said = document.getElementById(id);
  if (said) { said.textContent = text; }
}

// Which panel the map is showing, said on both.
function showMode() {
  if (typeof document === 'undefined') { return; }
  const mode = page.answered ? 'address'
    : Object.keys(walk.asked).length ? 'walks' : 'none';
  const body = document.body;
  if (body && body.classList) {
    body.classList.toggle('mode-walks', mode === 'walks');
    body.classList.toggle('mode-address', mode === 'address');
  }
  setState('walk-state', mode === 'walks' ? 'showing'
    : mode === 'address' ? 'not showing' : 'nothing asked');
  setState('address-state', mode === 'address' ? 'showing'
    : mode === 'walks' ? 'not showing' : 'no answer yet');
}

// Everything that says the map is armed.
function armMark(on) {
  if (typeof document === 'undefined') { return; }
  const button = document.getElementById('lookup-arm');
  if (button && typeof button.setAttribute === 'function') {
    button.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  const body = document.body;
  if (body && body.classList) { body.classList.toggle('arming', on); }
  setHint(on ? HINT_ARMED : restingHint());
}

// Arm the map.
function armOn() {
  clearPending();
  setError('');
  page.arming = true;
  armMark(true);
}

// Put the arm down.
function armOff() {
  if (!page.arming) { return; }
  page.arming = false;
  armMark(false);
}

// The popup a second click puts beside its mark.
function pendingPopup() {
  return '<p class="pick-q">Use this spot?</p>' +
    '<p class="pick-say">The answer will move here and the map will reframe. ' +
      'Your current view stays until you confirm.</p>' +
    '<div class="pick-actions">' +
      '<button type="button" class="pick-go">Use this point</button>' +
      '<button type="button" class="pick-keep">Keep current view</button>' +
    '</div>';
}

// Forget the mark and its popup, without touching the answer underneath.
function forgetPendingWhenClosed(marker) {
  marker.on('popupclose', function () {
    const held = page.pending;
    if (!held || held.marker !== marker) { return; }
    page.pending = null;
    if (page.pickGroup) { page.pickGroup.removeLayer(marker); }
    refreshHint();
  });
}

function clearPending() {
  const held = page.pending;
  page.pending = null;
  if (held && held.marker) {
    if (typeof held.marker.closePopup === 'function') {
      held.marker.closePopup();
    }
    if (page.pickGroup &&
        typeof page.pickGroup.removeLayer === 'function') {
      page.pickGroup.removeLayer(held.marker);
    }
  }
  refreshHint();
}

// Mark a new spot and ask before moving the answer there.
function markPending(lat, lng) {
  clearPending();
  setError('');
  if (typeof L === 'undefined' || !page.pickGroup) {
    return lookupPoint(lat, lng);
  }
  const marker = L.circleMarker([lat, lng], LOOKUP_PENDING);
  marker.bindPopup(pendingPopup(), { className: 'pick-popup', autoPan: false,
                                     minWidth: 210, maxWidth: 280 });
  marker.on('popupopen', function () {
    const popup = marker.getPopup ? marker.getPopup() : null;
    const element = popup && popup.getElement ? popup.getElement() : null;
    if (!element || !element.querySelector) { return; }
    const go = element.querySelector('.pick-go');
    const keep = element.querySelector('.pick-keep');
    function use(event) {
      if (event) { event.stopPropagation(); }
      usePending();
    }
    function stay(event) {
      if (event) { event.stopPropagation(); }
      clearPending();
      setError('');
    }
    if (go) { go.addEventListener('click', use); }
    if (keep) { keep.addEventListener('click', stay); }
    if (go && go.focus) {
      try { go.focus({ preventScroll: true }); } catch (error) { go.focus(); }
    }
  });
  forgetPendingWhenClosed(marker);
  page.pending = { marker: marker, lat: lat, lng: lng };
  page.pickGroup.addLayer(marker);
  marker.openPopup();
  setHint(HINT_CONFIRM);
}

// Move the answer to the spot the reader just confirmed.
function usePending() {
  const held = page.pending;
  if (!held) { return; }
  const lat = held.lat;
  const lng = held.lng;
  clearPending();
  setError('');
  lookupPoint(lat, lng);
}

// Say why a click cannot start a walk, and mark where it landed.
function refusePoint(lat, lng, message) {
  clearPending();
  const said = (message || REFUSED_OUTSIDE) +
    (page.answered ? ' The map still shows the last answer.' : '');
  setError(said);
  setHint(HINT_REFUSED);
  if (typeof L === 'undefined' || !page.pickGroup) { return; }
  const marker = L.circleMarker([lat, lng], LOOKUP_REFUSED);
  marker.bindPopup('<p class="pick-q pick-error-title">No walk can start here</p>' +
    '<p class="pick-say">' + escapeHtml(said) + '</p>',
    { className: 'pick-popup is-refused', autoPan: false,
      minWidth: 190, maxWidth: 270 });
  forgetPendingWhenClosed(marker);
  page.pending = { marker: marker, lat: lat, lng: lng, refused: true };
  page.pickGroup.addLayer(marker);
  marker.openPopup();
}

// Wire the box and the map's click.
function wireLookup() {
  document.getElementById('lookup-form').addEventListener('submit',
    function (event) {
      event.preventDefault();
      armOff();
      closeSuggestions();
      lookupTyped(document.getElementById('lookup-text').value);
    });
  document.getElementById('lookup-body').addEventListener('click', function (event) {
    const button = event.target.closest ? event.target.closest('.pick') : null;
    if (!button || !page.offers) { return; }
    const offer = page.offers[Number(button.getAttribute('data-at'))];
    if (!offer) { return; }
    document.getElementById('lookup-text').value = offer.text;
    armOff();
    lookupTyped(offer.text);
  });
  const button = document.getElementById('lookup-arm');
  if (button) {
    button.addEventListener('click', function () {
      if (page.arming) { armOff(); } else { armOn(); }
    });
  }
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') {
      clearPending();
      setError('');
      armOff();
    }
  });
  map.on('click', function (event) {
    const means = clickMeans(event, liveMap(page.arming, page.scope));
    const inside = inDrawn(event.latlng.lat, event.latlng.lng);
    const action = clickAction(means, page.answered, inside);
    if (action === 'nothing' || action === 'layer') { return; }
    armOff();
    if (action === 'confirm') {
      markPending(event.latlng.lat, event.latlng.lng);
    } else if (action === 'refuse') {
      refusePoint(event.latlng.lat, event.latlng.lng);
    } else {
      lookupPoint(event.latlng.lat, event.latlng.lng);
    }
  });
  page.wired = true;
  if (document.body && document.body.classList) {
    document.body.classList.add('pick-live');
  }
  refreshHint();
  wireSuggestions();
}

// Wire the two count menus.
function wireCounts() {
  ['park-count', 'metro-count'].forEach(function (id) {
    const menu = document.getElementById(id);
    if (!menu) { return; }
    menu.addEventListener('change', function () {
      page.viewToken += 1;
      readCounts();
      const last = page.last;
      if (!last || !page.graph) { syncUrl(); return; }
      const found = lookupAt(page.graph, last.point);
      if (found.kind !== 'found') { syncUrl(); return; }
      drawLookup(last.point, found, last.label, last.how);
    });
  });
}

// --- The streets the field offers while a name is typed --------------------
const STREET_NAMES = 'data/street_names.json';
const SUGGEST_AT = 2;        // characters of a name before the list may open
const SUGGEST_WAIT = 120;    // milliseconds after the last key before the list is built
const SUGGEST_RECALL = 40;   // names the search hands over before the page orders them

const FUSE_OPTIONS = { keys: ['key', 'flat'], includeScore: true, threshold: 0.5,
                       ignoreLocation: true, minMatchCharLength: 2 };

// The street names, fetched once.
function loadNames() {
  if (!page.names) {
    page.names = loadGeojson(STREET_NAMES).then(function (names) {
      page.index = namesIndex(names);
      page.fuse = typeof Fuse === 'function'
        ? new Fuse(page.index, FUSE_OPTIONS) : null;
      return names;
    }, function (error) {
      console.error(error);
      page.names = null;
      return null;
    });
  }
  return page.names;
}

// The names, in the shapes the search uses.
function namesIndex(names) {
  return names.map(function (name) {
    const key = tidy(name);
    return { name: name, key: key, flat: ordinalFree(key) };
  });
}

// How well one name answers the typing.
function suggestionScore(key, item) {
  if (item.key === key) { return 1; }
  if (item.key.indexOf(key) === 0) { return 0.96; }
  if (item.flat.indexOf(key) === 0) { return 0.94; }
  return Math.max(similarity(key, item.key, SUGGEST_FLOOR),
                  similarity(key, item.flat, SUGGEST_FLOOR));
}

// The names to offer for the typing so far.
function suggestionsFor(text, index, fuse) {
  const asked = splitAddress(text);
  const key = tidy(asked ? asked.street : text);
  if (key.replace(/ /g, '').length < SUGGEST_AT) { return []; }
  const candidates = fuse
    ? fuse.search(key, { limit: SUGGEST_RECALL }).map(function (hit) {
      return hit.item;
    })
    : index;
  const ranked = candidates.map(function (item) {
    return { name: item.name, score: suggestionScore(key, item) };
  }).filter(function (each) { return each.score >= SUGGEST_FLOOR; });
  ranked.sort(function (one, other) { return other.score - one.score; });
  return ranked.slice(0, SUGGEST_SHOWN).map(function (each) {
    const value = asked ? asked.number + ' ' + each.name : each.name;
    return { name: each.name, value: value, label: value };
  });
}

// The list for what is in the field.
function typedChoices(value) {
  return page.index ? suggestionsFor(value, page.index, page.fuse) : [];
}

// Draw the list under the field.
function showSuggestions(value) {
  if (typeof document === 'undefined') { return; }
  const box = document.getElementById('lookup-picks');
  const field = document.getElementById('lookup-text');
  if (!box || !field) { return; }
  const picks = typedChoices(value);
  page.picks = picks;
  page.at = -1;
  box.innerHTML = picks.map(function (pick, at) {
    return '<li role="option" id="pick-' + at + '" aria-selected="false" data-at="' +
      at + '">' + escapeHtml(pick.label) + '</li>';
  }).join('');
  box.hidden = picks.length === 0;
  field.setAttribute('aria-expanded', picks.length ? 'true' : 'false');
  field.removeAttribute('aria-activedescendant');
}

// Put the list away.
function closeSuggestions() {
  if (page.typing) { clearTimeout(page.typing); page.typing = null; }
  page.offerToken += 1;
  page.picks = [];
  page.at = -1;
  if (typeof document === 'undefined') { return; }
  const box = document.getElementById('lookup-picks');
  const field = document.getElementById('lookup-text');
  if (box) { box.hidden = true; box.innerHTML = ''; }
  if (field) {
    field.setAttribute('aria-expanded', 'false');
    field.removeAttribute('aria-activedescendant');
  }
}

// Which line the arrow keys are on.
function markSuggestion(at) {
  const box = document.getElementById('lookup-picks');
  const field = document.getElementById('lookup-text');
  if (!box || !field) { return; }
  page.at = at;
  for (let each = 0; each < box.children.length; each += 1) {
    box.children[each].setAttribute('aria-selected', each === at ? 'true' : 'false');
  }
  if (at < 0) {
    field.removeAttribute('aria-activedescendant');
    return;
  }
  field.setAttribute('aria-activedescendant', 'pick-' + at);
  if (box.children[at] && box.children[at].scrollIntoView) {
    box.children[at].scrollIntoView({ block: 'nearest' });
  }
}

// A name taken: fill the field and ask.
function takeSuggestion(pick) {
  document.getElementById('lookup-text').value = pick.value;
  closeSuggestions();
  armOff();
  lookupTyped(pick.value);
}

// Wire the field's list.
function wireSuggestions() {
  const field = document.getElementById('lookup-text');
  const box = document.getElementById('lookup-picks');
  if (!field || !box) { return; }

  function ask() {
    const token = page.offerToken;
    loadNames().then(function () {
      if (page.offerToken !== token) { return; }
      if (typeof document !== 'undefined' && document.activeElement === field) {
        showSuggestions(field.value);
      }
    });
  }
  field.addEventListener('focus', ask);

  field.addEventListener('input', function () {
    if (page.typing) { clearTimeout(page.typing); }
    page.typing = setTimeout(function () { page.typing = null; ask(); },
                             SUGGEST_WAIT);
  });

  field.addEventListener('keydown', function (event) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!page.picks.length) { return; }
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      markSuggestion(page.at < 0
        ? (step > 0 ? 0 : page.picks.length - 1)
        : (page.at + step + page.picks.length) % page.picks.length);
      return;
    }
    if (event.key === 'Enter') {
      if (page.at >= 0 && page.picks[page.at]) {
        event.preventDefault();
        takeSuggestion(page.picks[page.at]);
      }
      return;
    }
    if (event.key === 'Escape' || event.key === 'Tab') { closeSuggestions(); }
  });

  box.addEventListener('mousedown', function (event) {
    event.preventDefault();
    const line = event.target.closest ? event.target.closest('li') : null;
    if (!line) { return; }
    const pick = page.picks[Number(line.getAttribute('data-at'))];
    if (pick) { takeSuggestion(pick); }
  });

  field.addEventListener('blur', closeSuggestions);
}

// Whether a point is inside one of the 19 boroughs.
function inDrawn(lat, lng) {
  const rings = page.rings || [];
  if (!rings.length) { return true; }
  for (let at = 0; at < rings.length; at += 1) {
    if (inRing(lat, lng, rings[at])) { return true; }
  }
  return false;
}

// The crossing-count test for one ring.
function inRing(lat, lng, ring) {
  let inside = false;
  for (let at = 0, before = ring.length - 1; at < ring.length;
       before = at, at += 1) {
    const one = ring[at];
    const other = ring[before];
    if ((one[0] > lat) !== (other[0] > lat)) {
      const crossing = other[1] +
        (lat - other[0]) * (one[1] - other[1]) / (one[0] - other[0]);
      if (lng < crossing) { inside = !inside; }
    }
  }
  return inside;
}

const LOOKUP_NOTE = {
  'ordinal': 'the ordinal was read as the city writes it',
  're-ordered': 'the words were taken in another order to find this street',
  'type-free': 'the type word was set aside to find this street',
  'fuzzy': 'the name was corrected to the city spelling',
  're-spelt': 'the name was re-spelt by Photon'
};

// Answer a line of text from the box.
function lookupTyped(text) {
  const token = page.viewToken += 1;
  const typed = String(text === undefined || text === null ? '' : text).trim();
  if (!typed) {
    return sayLookup('Type a street number and a street, as in 4250 Rue ' +
      'Sherbrooke Est, or click a spot on the map.');
  }
  waitForGraph();
  loadGraph().then(function (graph) {
    if (token !== page.viewToken) { return; }
    const placed = addressPoint(graph, typed);
    if (placed.kind !== 'no-street' || !PHOTON_ASSIST) {
      return showPlaced(graph, placed, typed, false);
    }
    const split = splitAddress(typed);
    if (!split) { return showPlaced(graph, placed, typed, false); }
    sayLookup('No street by that name in the file: checking Photon for the ' +
      'Montreal spelling.');
    return reSpell(graph, split).then(function (again) {
      if (token !== page.viewToken) { return; }
      showPlaced(graph, again || placed, typed, true);
    });
  }).catch(function (error) {
    if (token === page.viewToken) { reportFailure(error); }
  });
}

// What one placed address means for the page.
function showPlaced(graph, placed, typed, asked) {
  if (placed.kind === 'no-number') {
    return sayLookup(/^\s*\d/.test(typed)
      ? 'That is a number on no street. Add the street after it, as in ' +
        '4250 Rue Sherbrooke Est.'
      : 'Type the street number first, then the street, as in 4250 Rue ' +
        'Sherbrooke Est.');
  }
  if (placed.kind === 'no-street') {
    const offers = suggestStreets(graph, placed.asked ? placed.asked.street : typed,
      placed.asked ? placed.asked.number : null, 3, OFFER_FLOOR).map(function (each) {
      return {
        text: (placed.asked ? placed.asked.number + ' ' : '') + each.name,
        label: each.name,
        note: placed.asked && each.holds === false ? 'no ' + placed.asked.number : ''
      };
    });
    const near = (placed.nearest || []).map(function (each) {
      return each.name;
    });
    return sayLookup('No street by that name in the file' +
      (asked ? ', and Photon found no Montreal spelling for it' : '') + '.' +
      (offers.length ? ' Did you mean one of these?'
        : near.length ? ' The nearest names are ' + listOf(near) + '.' : ''),
      offers);
  }
  if (placed.kind === 'no-block') {
    return sayLookup(placed.name + ' has no number ' + placed.asked.number +
      ' in the street file, so there is nothing to stand on.');
  }
  readCounts();
  drawLookup(placed.point, lookupAt(graph, placed.point),
             placed.asked.number + ' ' + placed.name, placed.how);
}

// Answer a click on the map.
function lookupPoint(lat, lng) {
  clearPending();
  setError('');
  const token = page.viewToken += 1;
  if (!inDrawn(lat, lng)) {
    return refusePoint(lat, lng, REFUSED_OUTSIDE);
  }
  waitForGraph();
  loadGraph().then(function (graph) {
    if (token !== page.viewToken) { return; }
    readCounts();
    const found = lookupAt(graph, [lng, lat]);
    if (found.kind === 'no-street') {
      return refusePoint(lat, lng, REFUSED_STREET);
    }
    drawLookup([lng, lat], found, 'The point you picked', null);
  }).catch(function (error) {
    if (token === page.viewToken) { reportFailure(error); }
  });
}

// Say the street map is on its way.
function waitForGraph() {
  if (!page.graph) {
    sayLookup('Loading the street map, about 13 MB. The next search reuses it.');
  }
}

// Write the line under the field, clearing the last answer.
function sayLookup(message, offers) {
  clearPending();
  setError('');
  if (page.lookupGroup) { page.lookupGroup.clearLayers(); }
  if (map && typeof map.closePopup === 'function') { map.closePopup(); }
  page.answered = false;
  page.last = null;
  page.offers = offers && offers.length ? offers : null;
  document.getElementById('lookup-body').innerHTML =
    '<p class="said">' + escapeHtml(message) + '</p>' + offerList(offers);
  showMode();
  refreshHint();
  if (walk.corners && document.getElementById('legend-body')) {
    drawLegend(newCounts(), Object.keys(walk.asked));
  }
  syncUrl();
}

// The buttons a refusal offers.
function offerList(offers) {
  if (!offers || !offers.length) { return ''; }
  return '<ul class="picks">' + offers.map(function (offer, at) {
    return '<li><button type="button" class="pick" data-at="' + at + '">' +
      escapeHtml(offer.label) +
      (offer.note ? '<span class="note"> ' + escapeHtml(offer.note) + '</span>' : '') +
      '</button></li>';
  }).join('') + '</ul>';
}

// The street map could not load.
function reportFailure(error) {
  sayLookup('The street network could not be loaded, so no address can be ' +
    'walked from. Open the console (F12) for details.');
  console.error(error);
}

// A list as prose: a, b and c.
function listOf(words) {
  return words.join(', ').replace(/, ([^,]*)$/, ' and $1');
}

// Draw and list the answer: the point, the lines, the walks.
function drawLookup(point, found, label, how) {
  showPanel();
  setScope('here');
  clearPending();
  setError('');
  const cleared = resetFilters();
  clearCityDraw();
  page.lookupGroup.clearLayers();
  const at = [point[1], point[0]];

  page.lookupGroup.addLayer(L.circleMarker(at, LOOKUP_HALO));

  const walks = found.walks.slice().sort(function (one, other) {
    return one.seconds - other.seconds;
  });
  const ends = [at];

  walks.forEach(function (walk, index) {
    const line = [at].concat(walk.line.map(function (corner) {
      return [corner[1], corner[0]];
    }));
    const end = destinationPoint(walk);
    if (end) {
      line.push(end);
      ends.push(end);
    }

    if (walk.family === 'park') {
      addParkOutline(walk.destination);
    }

    const name = destinationName(walk.family, walk.destination);
    const route = L.polyline(line, lookupRouteStyle(index));
    route.bindPopup('<strong>' + escapeHtml(name) + '</strong><br>' +
      escapeHtml(formatWalk(walk.seconds)) + ' on foot, ' + formatMetres(walk.metres) +
      '<br><span class="dim">' +
      (walk.family === 'metro' ? 'Metro entrance' : 'Green space') + '</span>');
    page.lookupGroup.addLayer(route);

    if (end) {
      const mark = L.circleMarker(end, walk.family === 'metro' ? LOOKUP_ENTRANCE
        : LOOKUP_PARK_END);
      mark.bindPopup('<strong>' + escapeHtml(name) + '</strong><br>' +
        escapeHtml(formatWalk(walk.seconds)) + ' on foot, ' +
        formatMetres(walk.metres) + '<br><span class="dim">' +
        (walk.family === 'metro' ? 'Metro entrance' : 'Green space') + '</span>');
      mark.bindTooltip(name, { permanent: true, direction: 'right',
                               className: 'walk-tag' });
      page.lookupGroup.addLayer(mark);
    }
  });

  const here = L.circleMarker(at, LOOKUP_START);
  const note = typeof how === 'string' &&
    Object.prototype.hasOwnProperty.call(LOOKUP_NOTE, how) ? LOOKUP_NOTE[how] : null;
  if (how) {
    here.bindPopup('<strong>' + escapeHtml(label) + '</strong>' +
      (note ? '<br><span class="dim">' + escapeHtml(note) + '</span>' : ''));
  }
  here.bindTooltip('You are here', { permanent: true, direction: 'top',
                                     className: 'here-tag' });
  page.lookupGroup.addLayer(here);

  const box = L.latLngBounds(ends);
  if (box.isValid()) {
    map.fitBounds(box, { padding: [LOOKUP_PAD, LOOKUP_PAD],
                         maxZoom: LOOKUP_ZOOM });
  }

  page.answered = true;
  page.cleared = false;
  page.last = { point: point, label: label, how: how };
  document.getElementById('lookup-body').innerHTML = [
    '<p class="asked">' + escapeHtml(label) + '</p>',
    walkList(walks),
    shortNote(walks),
    cleared ? '<p class="short">The filters were set back to n/a, so they ' +
      'would not be shown with the answer.</p>' : ''
  ].join('');
  showMode();
  refreshHint();
  if (walk.corners) { drawLegend(newCounts(), []); }
  syncUrl();
}

// Draw the park a walk ends in.
function addParkOutline(number) {
  const feature = page.parks && page.parks.features[number];
  if (!feature) { return; }
  page.lookupGroup.addLayer(L.geoJSON(feature, { style: LOOKUP_PARK_HALO,
                                                 interactive: false }));
  const outline = L.geoJSON(feature, { style: LOOKUP_PARK });
  outline.eachLayer(function (piece) {
    if (piece.options) { piece.options.bubblingMouseEvents = false; }
    piece.bindPopup(function () { return parkPopup(feature.properties); });
  });
  page.lookupGroup.addLayer(outline);
}

// Where a walk ends on the map.
function destinationPoint(walk) {
  const last = walk.line[walk.line.length - 1];
  if (!last) { return null; }
  const family = walk.family === 'metro' ? page.metro : page.parks;
  const feature = family && family.features[walk.destination];
  if (!feature) { return null; }
  if (walk.family === 'metro') {
    return metroEntrance(feature, last) ||
      [feature.geometry.coordinates[1], feature.geometry.coordinates[0]];
  }
  return nearestOnOutline(feature.geometry, last);
}

// The entrance of a station nearest the corner a walk reaches.
function metroEntrance(station, corner) {
  const parent = station.properties && station.properties.stop_id;
  const features = page.metro && page.metro.features;
  if (!parent || !features) { return null; }
  let best = null;
  features.forEach(function (feature) {
    const props = feature.properties || {};
    const point = feature.geometry && feature.geometry.coordinates;
    if (props.location_type !== '2' || props.parent_station !== parent ||
        !point) { return; }
    const gap = Math.hypot((point[0] - corner[0]) * LON_METRES,
                           (point[1] - corner[1]) * LAT_METRES);
    if (!best || gap < best.gap) {
      best = { gap: gap, point: [point[1], point[0]] };
    }
  });
  return best ? best.point : null;
}

// The nearest point of a park's outline.
function nearestOnOutline(geometry, corner) {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates]
    : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
  let best = null;
  polygons.forEach(function (rings) {
    rings.forEach(function (ring) {
      ring.forEach(function (point) {
        const gap = Math.hypot((point[0] - corner[0]) * LON_METRES,
                               (point[1] - corner[1]) * LAT_METRES);
        if (!best || gap < best.gap) {
          best = { gap: gap, point: [point[1], point[0]] };
        }
      });
    });
  });
  return best ? best.point : [corner[1], corner[0]];
}

// The walks, as two named lists.
function walkList(walks) {
  const groups = [['park', 'park', 'parks'], ['metro', 'metro', 'metros']];
  return groups.map(function (group) {
    const held = walks.filter(function (walk) {
      return walk.family === group[0];
    }).sort(function (one, other) {
      return one.seconds - other.seconds;
    });
    if (!held.length) { return ''; }
    const items = held.map(function (walk) {
      const size = walk.family === 'park' ? parkSize(walk.destination) : '';
      return '<li><b>' + escapeHtml(formatWalk(walk.seconds)) + '</b> &ndash; ' +
        escapeHtml(destinationName(walk.family, walk.destination)) +
        ' <span class="far">' + escapeHtml(formatMetres(walk.metres)) +
        '</span>' + (size ? ' <span class="size">' + escapeHtml(size) + '</span>' : '') +
        '</li>';
    });
    return '<p class="group">Closest ' + held.length + ' ' +
      (held.length === 1 ? group[1] : group[2]) + ':</p>' +
      '<ul role="list">' + items.join('') + '</ul>';
  }).join('');
}

// A park's published size.
function parkSize(number) {
  const feature = page.parks && page.parks.features[number];
  return feature && feature.properties.popup_size
    ? feature.properties.popup_size : '';
}

// Say when a list came up short.
function shortNote(walks) {
  const held = { park: 0, metro: 0 };
  walks.forEach(function (walk) { held[walk.family] += 1; });
  const asked = countsNow();
  const missing = [];
  if (held.park < asked.park) {
    missing.push(missingWord(asked.park - held.park, 'green space'));
  }
  if (held.metro < asked.metro) {
    missing.push(missingWord(asked.metro - held.metro, 'station'));
  }
  return missing.length
    ? '<p class="short">No walk could reach ' + escapeHtml(listOf(missing)) +
      '.</p>' : '';
}

function missingWord(count, thing) {
  return count + ' more ' + thing + (count === 1 ? '' : 's');
}

// --- Saved views ----------------------------------------------------------
const VIEW_FILTERS = Object.keys(FILTER_NONE);
const VIEW_PARAM = 'view';
const VIEW_LIMIT = 4000;        // a view longer than this is not one this page wrote
const VIEW_VERSION = 2;
const VIEW_AT_LABEL = 240;      // an address longer than this is not one this page wrote
const VIEW_FILTER_TEXT = 32;
const VIEW_HOW_TEXT = 24;
const VIEW_B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const VIEW_B64_REV = {};
for (let b64At = 0; b64At < VIEW_B64.length; b64At += 1) {
  VIEW_B64_REV[VIEW_B64.charAt(b64At)] = b64At;
}

// UTF-8 bytes, and back, with a fallback for a browser without TextEncoder.
function utf8Bytes(text) {
  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(text);
  }
  const escaped = unescape(encodeURIComponent(text));
  const bytes = new Uint8Array(escaped.length);
  for (let at = 0; at < escaped.length; at += 1) {
    bytes[at] = escaped.charCodeAt(at);
  }
  return bytes;
}

function utf8String(bytes) {
  if (typeof TextDecoder === 'function') {
    return new TextDecoder().decode(bytes);
  }
  let escaped = '';
  for (let at = 0; at < bytes.length; at += 1) {
    escaped += '%' + ('0' + bytes[at].toString(16)).slice(-2);
  }
  try {
    return decodeURIComponent(escaped);
  } catch (error) {
    return null;
  }
}

// A view as unpadded base64url, so it can sit in a query string without escapes.
function encodeBase64Url(text) {
  const bytes = utf8Bytes(text);
  let out = '';
  for (let at = 0; at < bytes.length; at += 3) {
    const first = bytes[at];
    const second = at + 1 < bytes.length ? bytes[at + 1] : 0;
    const third = at + 2 < bytes.length ? bytes[at + 2] : 0;
    out += VIEW_B64.charAt(first >> 2);
    out += VIEW_B64.charAt(((first & 3) << 4) | (second >> 4));
    if (at + 1 < bytes.length) {
      out += VIEW_B64.charAt(((second & 15) << 2) | (third >> 6));
    }
    if (at + 2 < bytes.length) {
      out += VIEW_B64.charAt(third & 63);
    }
  }
  return out;
}

function decodeBase64Url(text) {
  if (typeof text !== 'string' || !text || text.length % 4 === 1 ||
      /[^A-Za-z0-9_-]/.test(text)) {
    return null;
  }
  const bytes = [];
  let buffer = 0;
  let bits = 0;
  for (let at = 0; at < text.length; at += 1) {
    const value = VIEW_B64_REV[text.charAt(at)];
    if (value === undefined) { return null; }
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
      buffer &= (1 << bits) - 1;
    }
  }
  return utf8String(new Uint8Array(bytes));
}

// A count between one and five, or the default.
function packedCount(value, fallback) {
  const number = Number(value);
  return number >= 1 && number <= 5 && number % 1 === 0 ? number : fallback;
}

// A coordinate or a zoom, rounded to the precision the page can use.
function packedNumber(value, scale) {
  const step = scale || 1000000;
  return Math.round(Number(value) * step) / step;
}

// The short wire form: [version, scope, counts, filters, point, camera].
function packView(view) {
  const counts = view && view.counts ? view.counts : {};
  const filters = view && view.filters ? view.filters : {};
  const at = view && view.at;
  const camera = view && view.camera;
  return [
    VIEW_VERSION,
    view && view.scope === 'city' ? 'city' : 'here',
    [packedCount(counts.park, DESTINATION_PARKS),
     packedCount(counts.metro, DESTINATION_STATIONS)],
    VIEW_FILTERS.map(function (id) {
      const value = filters[id];
      return typeof value === 'string' && value
        ? value.slice(0, VIEW_FILTER_TEXT) : FILTER_NONE[id];
    }),
    at && typeof at.lng === 'number' && typeof at.lat === 'number' &&
      isFinite(at.lng) && isFinite(at.lat)
      ? [packedNumber(at.lng), packedNumber(at.lat),
         typeof at.label === 'string' ? at.label.slice(0, VIEW_AT_LABEL) : '',
         typeof at.how === 'string' ? at.how.slice(0, VIEW_HOW_TEXT) : null]
      : null,
    camera && typeof camera.lat === 'number' && typeof camera.lng === 'number' &&
      isFinite(camera.lat) && isFinite(camera.lng)
      ? [packedNumber(camera.lat), packedNumber(camera.lng),
         typeof camera.zoom === 'number' && isFinite(camera.zoom)
           ? packedNumber(camera.zoom, 100) : null]
      : null
  ];
}

function unpackView(wire) {
  if (!Array.isArray(wire) || wire[0] !== VIEW_VERSION || wire.length < 6) {
    return null;
  }
  const scope = wire[1];
  if (scope !== 'here' && scope !== 'city') { return null; }
  const counts = Array.isArray(wire[2]) ? wire[2] : [];
  const values = Array.isArray(wire[3]) ? wire[3] : [];
  const filters = {};
  VIEW_FILTERS.forEach(function (id, at) {
    const value = values[at];
    filters[id] = typeof value === 'string' && value
      ? value.slice(0, VIEW_FILTER_TEXT) : FILTER_NONE[id];
  });
  return {
    scope: scope,
    counts: { park: packedCount(counts[0], DESTINATION_PARKS),
              metro: packedCount(counts[1], DESTINATION_STATIONS) },
    filters: filters,
    at: unpackAt(wire[4]),
    camera: unpackCamera(wire[5])
  };
}

function unpackAt(wire) {
  if (!Array.isArray(wire) || wire.length < 2) { return null; }
  const lng = wire[0];
  const lat = wire[1];
  if (typeof lng !== 'number' || typeof lat !== 'number' ||
      !isFinite(lng) || !isFinite(lat)) {
    return null;
  }
  return {
    lng: lng,
    lat: lat,
    label: typeof wire[2] === 'string'
      ? wire[2].slice(0, VIEW_AT_LABEL) : '',
    how: typeof wire[3] === 'string'
      ? wire[3].slice(0, VIEW_HOW_TEXT) : null
  };
}

function unpackCamera(wire) {
  if (!Array.isArray(wire) || wire.length < 2) { return null; }
  const lat = wire[0];
  const lng = wire[1];
  if (typeof lat !== 'number' || typeof lng !== 'number' ||
      !isFinite(lat) || !isFinite(lng)) {
    return null;
  }
  return { lat: lat, lng: lng,
           zoom: typeof wire[2] === 'number' && isFinite(wire[2])
             ? wire[2] : null };
}

function viewFromLegacy(text) {
  const view = JSON.parse(text);
  if (!view || typeof view !== 'object' || Array.isArray(view)) { return null; }
  return view;
}

function viewFromToken(text) {
  const json = decodeBase64Url(text);
  return json ? unpackView(JSON.parse(json)) : null;
}

// What the page is showing, as a view.
function captureView() {
  const at = page.last ? { lng: page.last.point[0], lat: page.last.point[1],
                           label: page.last.label, how: page.last.how } : null;
  const filters = {};
  VIEW_FILTERS.forEach(function (id) {
    filters[id] = page.scope === 'city' || at
      ? menuValue(id, FILTER_NONE[id]) : FILTER_NONE[id];
  });
  const known = countsNow();
  return {
    scope: at ? 'here' : page.scope,
    counts: { park: countAsked('park-count', known.park),
              metro: countAsked('metro-count', known.metro) },
    filters: filters,
    at: at,
    camera: cameraNow()
  };
}

// One menu's value, or its default.
function menuValue(id, fallback) {
  if (typeof document === 'undefined') { return fallback; }
  const menu = document.getElementById(id);
  return menu && typeof menu.value === 'string' && menu.value
    ? menu.value : fallback;
}

// Where the map is looking.
function cameraNow() {
  if (!map || typeof map.getCenter !== 'function') { return null; }
  const middle = map.getCenter();
  return { lat: middle.lat, lng: middle.lng, zoom: map.getZoom() };
}

// --- A view in the address bar --------------------------------------------
// The view a page was opened with, if it holds one this page wrote. Links
// from older copies carry raw JSON; new links carry the compact wire form.
function viewFromUrl() {
  if (typeof location === 'undefined' || !location.search) { return null; }
  try {
    const text = new URLSearchParams(location.search).get(VIEW_PARAM);
    if (!text || text.length > VIEW_LIMIT) { return null; }
    const view = text.charAt(0) === '{' ? viewFromLegacy(text) : viewFromToken(text);
    if (!view || typeof view !== 'object' || Array.isArray(view)) { return null; }
    if (view.scope !== 'here' && view.scope !== 'city') { return null; }
    return view;
  } catch (error) {
    return null;
  }
}

// A link to a view, leaving any other query part alone.
function viewUrl(view) {
  if (typeof location === 'undefined') { return ''; }
  try {
    const url = new URL(location.href);
    const wire = packView(view || captureView());
    url.searchParams.set(VIEW_PARAM, encodeBase64Url(JSON.stringify(wire)));
    return url.toString();
  } catch (error) {
    return location.href || '';
  }
}

// Keep the address bar on the view the page is showing.
function syncUrl(view) {
  if (!page.urlLive || typeof history === 'undefined' ||
      typeof history.replaceState !== 'function' ||
      typeof location === 'undefined') { return false; }
  const link = viewUrl(view);
  if (!link) { return false; }
  try {
    history.replaceState(null, '', link);
    return true;
  } catch (error) {
    return false;
  }
}

// Copy text without the clipboard API, for browsers that do not offer it.
function legacyCopy(text) {
  if (typeof document === 'undefined' || !document.createElement ||
      !document.body) { return false; }
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.top = '-1000px';
  field.style.opacity = '0';
  document.body.appendChild(field);
  let copied = false;
  try {
    field.select();
    if (field.setSelectionRange) { field.setSelectionRange(0, field.value.length); }
    copied = document.execCommand('copy');
  } catch (error) {
    copied = false;
  }
  if (typeof field.remove === 'function') { field.remove(); }
  else { document.body.removeChild(field); }
  return copied;
}

// Write a line under the shelf.
function sayShare(message) {
  if (typeof document === 'undefined') { return; }
  const says = document.getElementById('saved-say');
  if (says) { says.textContent = message; }
}

// Put this view's link on the clipboard, or in the address bar.
function shareView() {
  const view = captureView();
  const link = viewUrl(view);
  syncUrl(view);

  function finish(copied) {
    if (typeof document !== 'undefined') {
      const button = document.getElementById('saved-share');
      if (button) {
        button.textContent = copied ? 'Copied' : 'Share';
        if (copied) {
          setTimeout(function () {
            if (button.textContent === 'Copied') { button.textContent = 'Share'; }
          }, 1600);
        }
      }
    }
    sayShare(copied
      ? 'Link copied. It opens this view.'
      : 'The link is in the address bar; copy it from there.');
    return copied;
  }

  if (!link) { return Promise.resolve(finish(false)); }
  if (typeof navigator !== 'undefined' && navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function') {
    return navigator.clipboard.writeText(link).then(function () {
      return finish(true);
    }, function () {
      return finish(legacyCopy(link));
    });
  }
  return Promise.resolve(finish(legacyCopy(link)));
}

// Wire the Share button beside the shelf.
function wireShare() {
  const button = document.getElementById('saved-share');
  if (!button) { return; }
  button.addEventListener('click', function () { shareView(); });
}

const VIEW_KIND = { any: 'a green space', city: 'a city park',
                    borough: 'a borough park', other: 'another green space' };
const VIEW_BAND = { any: '', '0to1': ' under 1 ha', '1to5': ' of 1 to 5 ha',
                    '5to10': ' of 5 to 10 ha', '10up': ' of 10 ha or more' };

// What to call a view.
function viewName(view) {
  if (!view || typeof view !== 'object') { return 'A view'; }
  if (view.at && view.at.label) { return String(view.at.label); }
  const filters = view.filters || {};
  const park = filters['park-minutes'];
  const metro = filters['metro-minutes'];
  const parkAsked = !!park && park !== 'none';
  const metroAsked = !!metro && metro !== 'none';
  if (parkAsked && metroAsked) {
    return park + ' min to green space, ' + metro + ' min to metro';
  }
  if (parkAsked) {
    return 'Within ' + park + ' min of ' +
      (VIEW_KIND[filters['park-kind']] || VIEW_KIND.any) +
      (VIEW_BAND[filters['park-band']] || '');
  }
  if (metroAsked) {
    return 'Within ' + metro + ' min of ' +
      (filters['metro-kind'] === 'stepfree' ? 'a step-free metro entrance'
        : 'a metro entrance');
  }
  return view.scope === 'city' ? 'The whole city, nothing asked' : 'Nothing asked';
}

// Put the page back into a view.
function applyView(view) {
  if (!view || typeof view !== 'object') { return 'nothing'; }
  const token = page.viewToken += 1;
  const at = view.at &&
    typeof view.at.lng === 'number' && typeof view.at.lat === 'number' &&
    isFinite(view.at.lng) && isFinite(view.at.lat)
    ? view.at : null;
  setScope(view.scope);
  if (typeof document === 'undefined') { return at ? 'loading' : 'empty'; }
  const filters = view.filters || {};
  VIEW_FILTERS.forEach(function (id) {
    setMenuValue(id, filters[id] === undefined ? FILTER_NONE[id] : filters[id]);
  });
  const counts = view.counts || {};
  setMenuValue('park-count', counts.park);
  setMenuValue('metro-count', counts.metro);
  readCounts();

  if (view.scope === 'here') {
    if (!at) {
      clearPointAnswer();
      clearCityDraw();
      putCamera(view.camera);
      syncUrl();
      return 'empty';
    }
    const label = typeof at.label === 'string' && at.label
      ? at.label : 'A saved point';
    setField(label);
    return whenReady(function () {
      if (token !== page.viewToken) { return 'superseded'; }
      setScope('here');
      clearCityDraw();
      showPanel();
      return askSaved({ lng: at.lng, lat: at.lat, label: label, how: at.how },
                      token).then(function (said) {
        if (said === 'answered') {
          putCamera(view.camera);
          syncUrl();
        }
        return said;
      });
    });
  }

  // A city view asked for before the data is in waits for it, then lands once.
  if (!page.opened && page.ready && map && !page.lookupGroup) {
    return page.ready.then(function () {
      if (token !== page.viewToken) { return 'superseded'; }
      return applyView(view);
    });
  }
  let asked = {};
  try { asked = askFilters(); } catch (error) { asked = {}; }
  if (!Object.keys(asked).length) {
    clearPointAnswer('Nothing is shown: set a filter or ask about an address.');
  }
  if (map && page.lookupGroup) { afterChange(); }
  else { walk.asked = asked; }
  putCamera(view.camera);
  syncUrl();
  return Object.keys(asked).length ? 'filtered' : 'empty';
}

// Run a view once the page has what it needs, or say it is still loading.
function whenReady(run) {
  if (map && page.lookupGroup) { return run(); }
  if (!page.ready) { return 'loading'; }
  return page.ready.then(function () {
    if (!map || !page.lookupGroup) { return 'loading'; }
    return run();
  });
}

// The saved point, asked again.
function askSaved(at, token) {
  const point = [at.lng, at.lat];
  waitForGraph();
  return loadGraph().then(function (graph) {
    if (token !== undefined && token !== page.viewToken) {
      return 'superseded';
    }
    const found = lookupAt(graph, point);
    if (found.kind !== 'found') {
      sayLookup('No street within ' + SNAP_METRES + ' m of that saved point any ' +
        'more, so there is nowhere to start walking from.');
      return 'no-street';
    }
    drawLookup(point, found, at.label, at.how);
    return 'answered';
  }).catch(function (error) {
    reportFailure(error);
    return 'failed';
  });
}

// One menu, to one of its own choices.
function setMenuValue(id, value) {
  if (value === undefined || value === null) { return false; }
  const menu = document.getElementById(id);
  if (!menu) { return false; }
  const wanted = String(value);
  if (menu.options) {
    const known = Array.prototype.map.call(menu.options, function (option) {
      return option.value;
    });
    if (known.indexOf(wanted) < 0) { return false; }
  }
  menu.value = wanted;
  return true;
}

// Write the address field.
function setField(text) {
  const field = document.getElementById('lookup-text');
  if (field && typeof text === 'string') { field.value = text; }
}

// The map, back to where the view was looking.
function putCamera(camera) {
  if (!camera || !map || typeof map.setView !== 'function') { return false; }
  const lat = Number(camera.lat);
  const lng = Number(camera.lng);
  if (!isFinite(lat) || !isFinite(lng)) { return false; }
  const asked = camera.zoom !== null && camera.zoom !== undefined &&
    camera.zoom !== '';
  const zoom = asked ? Number(camera.zoom) : NaN;
  map.setView([lat, lng], isFinite(zoom) ? zoom : map.getZoom());
  return true;
}

// --- Running this file without a browser ----------------------------------
// The checks run by `node site/app.js`.
async function checkWithoutBrowser() {
  const fs = require('fs');
  const path = require('path');
  let checked = 0;
  let failures = 0;
// One check, printed, and a failure counted.
  function check(what, ok, detail) {
    checked += 1;
    if (!ok) { failures += 1; }
    console.log((ok ? '  ok   ' : '  FAIL ') + what
      + (ok || !detail ? '' : '   (' + detail + ')'));
  }

  const dots = JSON.parse(fs.readFileSync(
    path.join(__dirname, 'data', 'intersections.geojson'), 'utf8'));
  readWalkData(dots);
  const layers = walk.layers;
  const features = dots.features;
  const total = features.length;
  const ids = walk.corners;

  check('every corner is numbered by its place in the file',
    features.length > 0 && features.every(function (feature, at) {
      return feature.properties.id === at;
    }), total + ' corners');
  check('every corner carries a walk for each of the build\'s own layers',
    layers.length > 0 && features.every(function (feature) {
      return feature.properties.walk.length === layers.length;
    }), total + ' corners with ' + layers.length + ' walks each');
  const named = layers.map(function (layer) { return layer.id; });
  check('the build has one layer per question, and no two share a name',
    new Set(named).size === named.length && layers.every(function (layer) {
      return (layer.family === 'park' || layer.family === 'metro')
        && typeof layer.kind === 'string' && typeof layer.band === 'string'
        && typeof layer.reached === 'number' && layer.within;
    }), named.length + ' layers, from ' + named[0] + ' to ' +
    named[named.length - 1]);
  check('the file offers the times, the kinds and the size bands the filters ask in',
    dots.tick_minutes.length > 1 && dots.kinds.length > 1
    && dots.bands.length > 1 && dots.metro_kinds.length > 1
    && Number.isInteger(dots.walk_speed_mps * 100),
    dots.tick_minutes.length + ' times, ' + dots.kinds.length + ' kinds, ' +
    dots.bands.length + ' bands, ' + dots.metro_kinds.length + ' metro kinds');

  const opened = { park: 'city_parks.geojson', metro: 'metro_stops.geojson' };
  const lengths = {};
  Object.keys(opened).forEach(function (family) {
    lengths[family] = JSON.parse(fs.readFileSync(
      path.join(__dirname, 'data', opened[family]), 'utf8')).features.length;
  });
  const bad = [];
  const stray = [];
  features.forEach(function (feature) {
    feature.properties.walk.forEach(function (pair, at) {
      const layer = layers[at];
      const whole = Array.isArray(pair) && pair.length === 2
        && pair.every(function (value) {
          return Number.isInteger(value) && value >= 0 && value <= 0xffff;
        });
      if (!whole) { bad.push(feature.properties.id + '/' + layer.id); }
      else if (pair[0] < walk.board.unreachable
          && pair[1] >= lengths[layer.family]) {
        stray.push(layer.id + ' on ' + feature.properties.id);
      }
    });
  });
  check('every walk is two whole numbers a corner could be drawn from',
    bad.length === 0, bad.length ? bad.slice(0, 3).join(', ')
      : total + ' corners of ' + layers.length + ' walks');
  check('every destination a walk reached is a feature of the file it names',
    stray.length === 0, stray.length ? stray.slice(0, 3).join(', ')
      : lengths.park + ' green spaces and ' + lengths.metro + ' metro points');

  check('the corners the page may colour are numbered in order',
    ids.length > 0 && ids.every(function (number, at) {
      return number > (at ? ids[at - 1] : -1);
    }) && ids[ids.length - 1] < total,
    ids.length + ' of the ' + total + ' corners of the map');
  const boroughs = dots.coverage.boroughs;
  const names = boroughs.map(function (entry) { return entry.name; });
  check('the flag, the number and the borough name agree, corner by corner',
    features.every(function (feature) {
      return feature.properties.drawn ===
        (names.indexOf(feature.properties.borough) >= 0);
    }) && dots.coverage.focus === ids.length
    && ids.every(function (number) {
      return features[number].properties.drawn === true;
    }),
    dots.coverage.focus + ' corners flagged, ' + ids.length + ' numbered');

  const held = {};
  ids.forEach(function (number) {
    const where = features[number].properties.borough;
    held[where] = (held[where] || 0) + 1;
  });
  check('the borough counts and the corners that name them tell the same story',
    boroughs.reduce(function (sum, entry) { return sum + entry.corners; }, 0)
      === ids.length
    && boroughs.every(function (entry) {
      return entry.corners > 0 && held[entry.name] === entry.corners;
    }),
    names.length + ' boroughs drawn, ' + Object.keys(held).length +
    ' names worn: ' + boroughs.map(function (entry) {
      return entry.name + ' ' + (held[entry.name] || 0) + '/' + entry.corners;
    }).slice(0, 3).join(', '));

  const linked = new Set(features.filter(function (feature) {
    return !feature.properties.drawn;
  }).map(function (feature) {
    return feature.properties.borough;
  }));
  check('the corners the grey covers are the ones the page does not draw',
    dots.coverage.masked > 0 && dots.coverage.masked === total - ids.length
    && dots.coverage.focus === ids.length
    && dots.coverage.in_outlines + dots.coverage.outside === total
    && Array.from(linked).every(function (name) {
      return names.indexOf(name) < 0;
    }),
    dots.coverage.masked + ' of the ' + total + ' corners are in the ' +
    linked.size + ' linked cities, ' + dots.coverage.outside +
    ' are in none of the 34 outlines');

  const sample = ids.filter(function (number, at) { return at % 97 === 0; });

  for (let at = 0; at < layers.length; at += 1) {
    const layer = layers[at];
    const ask = { family: layer.family, layer: layer,
                  minutes: dots.tick_minutes[0] };
    walk.asked = {};
    walk.asked[layer.family] = ask;
    let outside = 0;
    let noStreet = 0;
    let reached = 0;
    const within = {};
    dots.tick_minutes.forEach(function (minute) { within[minute] = 0; });
    ids.forEach(function (number) {
      const seconds = walkedOf(number, layer.family).seconds;
      if (seconds === walk.board.outside) { outside += 1; }
      else if (seconds === walk.board.noStreet) { noStreet += 1; }
      else if (seconds < walk.board.unreachable) { reached += 1; }
      dots.tick_minutes.forEach(function (minute) {
        if (seconds <= minute * 60) { within[minute] += 1; }
      });
    });
    check(layer.id + ': the corners the page draws that it reaches',
      reached === layer.reached, reached + ' instead of ' + layer.reached);
    check(layer.id + ': the corners outside the boroughs say so',
      outside === dots.coverage.outside,
      outside + ' instead of ' + dots.coverage.outside);
    check(layer.id + ': the corners with no street say so',
      noStreet === dots.coverage.no_street,
      noStreet + ' instead of ' + dots.coverage.no_street);
    dots.tick_minutes.forEach(function (minute) {
      check(layer.id + ': the corners within ' + minute + ' minutes',
        within[minute] === layer.within[String(minute)],
        within[minute] + ' instead of ' + layer.within[String(minute)]);
      ask.minutes = minute;
      const wrong = sample.filter(function (number) {
        const seconds = walkedOf(number, layer.family).seconds;
        const drawn = lookOf(number, [layer.family]).kind === 'drawn';
        const inside = seconds <= minute * 60
          && seconds < walk.board.unreachable;
        return drawn !== inside;
      });
      check(layer.id + ': the page reads it the same way at ' + minute +
        ' minutes', wrong.length === 0,
        wrong.length + ' of ' + sample.length + ' corners differ');
    });
  }

  const stepFree = walk.places.metro_stepfree;
  const anyEntrance = walk.places.metro_any;
  let disagreeing = 0;
  for (let number = 0; number < total; number += 1) {
    const pairs = features[number].properties.walk;
    if (pairs[stepFree][0] < pairs[anyEntrance][0]) { disagreeing += 1; }
  }
  check('no corner is quicker to a step-free entrance than to any entrance',
    disagreeing === 0, disagreeing + ' corners are');

  const mixes = [];
  for (let across = 0; across < WALK_SHADES; across += 1) {
    for (let down = 0; down < WALK_SHADES; down += 1) {
      mixes.push(mixColour(shadeColour('metro', across),
                           shadeColour('park', down)));
    }
  }
  const plain = WALK_RAMPS.metro.concat(WALK_RAMPS.park);
  check('the 25 mixed colours are 25 colours of their own',
    new Set(mixes).size === mixes.length,
    new Set(mixes).size + ' different colours for 25 pairs of shades');
  const used = Object.keys(PARK_STYLE).map(function (kind) {
    return PARK_STYLE[kind].fillColor;
  }).concat(Object.keys(METRO_STYLE).map(function (kind) {
    return METRO_STYLE[kind].fillColor;
  }));
  check('no walk colour is one the parks or the metro points already wear',
    plain.concat(mixes).every(function (colour) {
      return used.indexOf(colour) < 0;
    }), plain.concat(mixes).join(' ') + ' against ' + used.join(' '));

  const bands = dots.tick_minutes.map(function (minute) {
    const labels = shadeLabels(minute);
    const good = labels.length === WALK_SHADES
      && shadeOf(0, minute) === 0
      && shadeOf(minute * 60 - 1, minute) === WALK_SHADES - 1
      && shadeOf(minute * 30, minute) === 2;
    return minute + ' min ' + (good ? 'ok' : 'BAD');
  });
  check('each time asked for is five bands, and a walk inside it is in one',
    bands.join(', ').indexOf('BAD') < 0, bands.join(', ') + ': ' +
    shadeLabels(dots.tick_minutes[0]).join(', '));

// --- The address: the graph, the street names, and the walks --------------
  const graph = prepareGraph(JSON.parse(fs.readFileSync(
    path.join(__dirname, 'data', 'walk_graph.json'), 'utf8')));
  const places = {
    park: JSON.parse(fs.readFileSync(
      path.join(__dirname, 'data', 'city_parks.geojson'), 'utf8')).features,
    metro: JSON.parse(fs.readFileSync(
      path.join(__dirname, 'data', 'metro_stops.geojson'), 'utf8')).features
  };

  function nameOf(family, number) {
    const feature = places[family][number];
    if (!feature) { return 'a place the file no longer holds'; }
    return family === 'metro' ? feature.properties.popup_name
                              : feature.properties.popup_title;
  }

  check('the graph the page walks is the one the build wrote, whole',
    graph.meta.corners === graph.nodes.length
    && graph.meta.links === graph.links.length
    && graph.nodes.length > 0 && graph.links.length > 0
    && graph.links.every(function (link) {
      return link[2] > 0 && link[0] >= 0 && link[1] >= 0;
    })
    && graph.meta.walk_speed_mps === dots.walk_speed_mps,
    graph.nodes.length + ' corners, ' + graph.links.length + ' links, ' +
    graph.names.length + ' street names at ' + graph.meta.walk_speed_mps +
    ' m/s');

  const unfound = [];
  graph.groups.forEach(function (group, at) {
    if (at % 149 !== 0) { return; }
    const name = graph.names[group.names[0]];
    const street = findStreet(graph, name);
    if (!street.found || street.index !== at) { unfound.push(name); }
  });
  check('every street the file names is found again by its own name',
    unfound.length === 0, unfound.slice(0, 3).join(', '));

  const probes = [
    { text: '4250 Rue Sherbrooke Est', kind: 'found' },
    { text: '4252 Rue Sherbrooke', kind: 'found' },
    { text: '4250 rue Sherbrook est', kind: 'found' },
    { text: '1435 Rue Saint-Denis', kind: 'found' },
    { text: '1000 Rue de la Gauchetière Ouest', kind: 'found' },
    { text: '1 Place Ville-Marie', kind: 'found' },
    { text: '4400 Boulevard Pie-IX', kind: 'found' },
    { text: '200 Rue Sainte-Catherine Ouest', kind: 'found' },
    { text: '5000 Rue Sherbrooke Ouest', kind: 'found' },
    { text: '4250 Rue Sherbrooke Ouest', kind: 'found' },
    { text: '1500 Avenue du Mont-Royal Est', kind: 'found' },
    { text: '2000 Boulevard Saint-Laurent', kind: 'found' },
    { text: '900 Boulevard de Maisonneuve Est', kind: 'found' },
    { text: '3000 Rue Sherbrooke Est', kind: 'found' },
    { text: '1250 Rue Sainte-Catherine Est', kind: 'found' },
    { text: '6000 Boulevard Décarie', kind: 'found' },
    { text: '5200 Chemin de la Côte-des-Neiges', kind: 'found' },
    { text: '1000 Boulevard Curé-Labelle', kind: 'no-street' },
    { text: '845 Avenue McGill College', kind: 'no-block' },
    { text: 'Rue Sherbrooke Est', kind: 'no-number' }
  ];

  const wrongKind = [];
  const broken = [];
  probes.forEach(function (probe) {
    const placed = addressPoint(graph, probe.text);
    probe.placed = placed;
    if (placed.kind !== probe.kind) {
      wrongKind.push(probe.text + ' gave ' + placed.kind);
      return;
    }
    if (placed.kind !== 'found') { return; }
    const found = lookupAt(graph, placed.point);
    probe.found = found;
    if (found.kind !== 'found') {
      broken.push(probe.text + ' could not be walked from at all');
      return;
    }
    if (!(found.snap.metres <= 15)) {
      broken.push(probe.text + ' stands ' + found.snap.metres.toFixed(1) +
                  ' m off the street it was placed on');
    }
    const families = { park: [], metro: [] };
    found.walks.forEach(function (walk) {
      families[walk.family].push(walk.metres);
      if (!(walk.metres > 0) || !isFinite(walk.seconds)) {
        broken.push(probe.text + ' has a walk of ' + formatWalk(walk.seconds));
      }
      if (!walk.line.length) {
        broken.push(probe.text + ' has no line to ' +
                    nameOf(walk.family, walk.destination));
      }
    });
    ['park', 'metro'].forEach(function (family) {
      for (let at = 1; at < families[family].length; at += 1) {
        if (families[family][at] < families[family][at - 1]) {
          broken.push(probe.text + ' lists its ' + family + ' walks out of order');
        }
      }
    });
    if (families.park.length !== DESTINATION_PARKS
        || families.metro.length !== DESTINATION_STATIONS) {
      broken.push(probe.text + ' found ' + families.park.length +
                  ' green spaces and ' + families.metro.length + ' stations');
    }
  });

  check('every address is answered as it should be, or refused for its own reason',
    wrongKind.length === 0,
    wrongKind.length ? wrongKind.slice(0, 4).join('; ')
      : probes.length + ' addresses, ' + probes.filter(function (probe) {
        return probe.kind === 'found';
      }).length + ' of them walked from');
  check('every address that resolves walks to three green spaces and two stations',
    broken.length === 0, broken.slice(0, 3).join('; '));

  const typed = addressPoint(graph, '4250 Rue Sherbrooke Est');
  const slipped = addressPoint(graph, '4250 rue Sherbrook est');
  check('a name with a letter missing finds the street it meant, and says so',
    typed.kind === 'found' && slipped.kind === 'found'
    && slipped.name === typed.name && slipped.how === 'fuzzy',
    slipped.kind === 'found' ? slipped.name + ', by ' + slipped.how
                             : slipped.kind);

  const spellings = ['5555 5e Avenue', '5555 5 Avenue', '5555 5th Avenue',
                     '5555 5th Ave', '5555 5eme Avenue', '5555 5ième Avenue',
                     '5555 5 e avenue', '5555 5E AVENUE'];
  const written = spellings.map(function (text) {
    return { text: text, placed: addressPoint(graph, text) };
  });
  const missed = written.filter(function (each) {
    return each.placed.kind !== 'found' || each.placed.name !== '5e Avenue'
      || each.placed.asked.number !== 5555;
  });
  check('a fifth avenue is found however its ordinal is written',
    missed.length === 0,
    missed.length ? missed.map(function (each) {
      return each.text + ' gave ' + each.placed.kind +
        (each.placed.name ? ' ' + each.placed.name : '');
    }).join('; ') : spellings.length + ' spellings of 5555 5e Avenue');
  const spots = written.map(function (each) { return each.placed.point; });
  check('every spelling of the address stands at the same point',
    missed.length === 0 && spots.every(function (point) {
      return point[0] === spots[0][0] && point[1] === spots[0][1];
    }), missed.length ? 'one spelling was refused'
      : 'the first at ' + JSON.stringify(spots[0]));

  const flatTaken = {};
  const orderTaken = {};
  const clashes = [];
  graph.groups.forEach(function (group) {
    const flat = ordinalFree(group.key);
    const ordered = anyOrder(group.key);
    if (flatTaken[flat] !== undefined) { clashes.push(flat + ' is two streets'); }
    if (orderTaken[ordered] !== undefined) {
      clashes.push(ordered + ' is two streets re-ordered');
    }
    flatTaken[flat] = true;
    orderTaken[ordered] = true;
  });
  check('setting ordinals aside, and taking the words in another order, leaves every ' +
    'street a name of its own', clashes.length === 0,
    clashes.length ? clashes.slice(0, 3).join('; ')
      : graph.groups.length + ' streets, no two alike');

  const tidied = {
    fifth: tidy('5th Avenue'), first: tidy('1st Avenue'),
    accented: tidy('5ème Avenue'), split: tidy('5 e avenue'),
    saintStreet: tidy('1435 St-Denis'), saintNumber: tidy('5 St-Denis'),
    sainte: tidy('200 Ste-Catherine Ouest'), plain: tidy('1435 Rue Saint-Denis')
  };
  check('an ordinal is folded to the city\'s e, and a saint is left a saint',
    tidied.fifth === '5e avenue' && tidied.first === '1e avenue'
    && tidied.accented === '5e avenue' && tidied.split === '5e avenue'
    && tidied.saintStreet === '1435 saint denis'
    && tidied.saintNumber === '5 saint denis'
    && tidied.sainte === '200 sainte catherine ouest'
    && tidied.plain === '1435 rue saint denis',
    JSON.stringify(tidied));

  const withoutOrdinal = findStreet(graph, '5 Avenue');
  const inOrder = findStreet(graph, 'Fifth Avenue');
  const fifth = graph.groupAt['5e avenue'];
  const avenueFifth = graph.groupAt['avenue fifth'];
  check('the ordinal set aside finds the fifth, and the words in another order find ' +
    'Avenue Fifth, and neither takes the other street',
    fifth !== undefined && avenueFifth !== undefined && fifth !== avenueFifth
    && withoutOrdinal.found && withoutOrdinal.how === 'ordinal'
    && withoutOrdinal.index === fifth
    && inOrder.found && inOrder.how === 're-ordered'
    && inOrder.index === avenueFifth
    && findStreet(graph, '5e Avenue').index === fifth,
    '5 Avenue by ' + (withoutOrdinal.how || 'nothing') +
      ', Fifth Avenue by ' + (inOrder.how || 'nothing'));

  const offered = suggestStreets(graph, '5 Avenue', 5555, 3);
  const idle = suggestStreets(graph, '5 Avenue', 99999, 3);
  check('a name offered for 5 Avenue is the fifth avenue, and it says the number is on it',
    offered.length > 0 && offered[0].name === '5e Avenue' && offered[0].holds === true,
    offered.map(function (each) {
      return each.name + (each.holds ? ' holds 5555' : ' no 5555');
    }).join(', '));
  check('a street that does not hold the number is still offered, and says so',
    idle.length > 0 && idle[0].holds === false,
    idle.map(function (each) { return each.name; }).join(', '));

  const laval = addressPoint(graph, '1000 Boulevard Curé-Labelle');
  const lavalOffers = suggestStreets(graph, laval.asked.street, laval.asked.number,
                                     3, OFFER_FLOOR);
  check('a street of another city is refused, and offered no Montreal street in its place',
    laval.kind === 'no-street' && lavalOffers.length === 0,
    lavalOffers.map(function (each) { return each.name; }).join(', ') ||
      'nothing offered');

  const namesOnDisk = JSON.parse(fs.readFileSync(
    path.join(__dirname, 'data', 'street_names.json'), 'utf8'));
  check('the names the field suggests are the graph\'s names, in its order',
    Array.isArray(namesOnDisk) && namesOnDisk.length === graph.names.length
    && namesOnDisk.every(function (name, at) { return name === graph.names[at]; }),
    namesOnDisk.length + ' names against ' + graph.names.length);

  const FuseSearch = require(path.join(__dirname, 'vendor', 'fuse.min.js'));
  const nameRows = namesIndex(namesOnDisk);
  const searched = suggestionsFor('5555 5th', nameRows,
                                  new FuseSearch(nameRows, FUSE_OPTIONS));
  const scanned = suggestionsFor('5555 5th', nameRows, null);
  check('the field\'s search reaches the fifth avenue from 5th, with its search and ' +
    'without it',
    searched.length > 0 && searched[0].name === '5e Avenue'
    && scanned.length > 0 && scanned[0].name === '5e Avenue',
    searched.length ? searched[0].value + ', ' + searched.length + ' offered'
      : 'nothing offered for 5555 5th');

  const walked = probes.filter(function (probe) { return probe.found; });
  check('a point forty metres beside an address still stands on a street',
    walked.length > 0 && lookupAt(graph, [walked[0].placed.point[0] +
      40 / LON_METRES, walked[0].placed.point[1]]).kind === 'found',
    walked.length ? 'from ' + walked[0].text : 'nothing was found to stand beside');

  let west = graph.nodes[0][0];
  let south = graph.nodes[0][1];
  graph.nodes.forEach(function (point) {
    if (point[0] < west) { west = point[0]; }
    if (point[1] < south) { south = point[1]; }
  });
  const nowhere = lookupAt(graph, [west - 0.02, south - 0.02]);
  check('a point two kilometres from every street is refused, not snapped',
    nowhere.kind === 'no-street', nowhere.kind);

  function familiesOf(found) {
    return {
      park: found.walks.filter(function (walk) { return walk.family === 'park'; }),
      metro: found.walks.filter(function (walk) { return walk.family === 'metro'; })
    };
  }
  const counted = probes.filter(function (probe) { return probe.found; })[0];
  const opening = familiesOf(lookupAt(graph, counted.placed.point));
  const few = familiesOf(lookupAt(graph, counted.placed.point, undefined,
                                 { park: 1, metro: 1 }));
  const many = familiesOf(lookupAt(graph, counted.placed.point, undefined,
                                   { park: 5, metro: 1 }));
  check('an answer holds as many of each kind as the counts ask for, still nearest first',
    few.park.length === 1 && few.metro.length === 1
    && few.park[0].metres === opening.park[0].metres
    && few.metro[0].metres === opening.metro[0].metres
    && many.park.length >= opening.park.length && many.park.length <= 5
    && many.metro.length === 1
    && many.park.every(function (walk, at) {
      return at === 0 || walk.metres >= many.park[at - 1].metres;
    }),
    'one and one: ' + few.park.length + ' park and ' + few.metro.length +
      ' station; five and one: ' + many.park.length + ' parks and ' +
      many.metro.length + ' station, against an opening ' + opening.park.length +
      ' and ' + opening.metro.length);

  const wasCounts = page.counts;
  page.counts = { park: 1, metro: 1 };
  const justEnough = shortNote([{ family: 'park' }, { family: 'metro' }]);
  page.counts = { park: 4, metro: 2 };
  const cameUpShort = shortNote([{ family: 'park' }, { family: 'metro' }]);
  page.counts = wasCounts;
  check('a list shorter than the counts ask for names the kind that came up short',
    justEnough === '' && cameUpShort.indexOf('3 more green spaces') >= 0
    && cameUpShort.indexOf('1 more station') >= 0,
    justEnough ? 'a list of what was asked for still carried a note: ' + justEnough
               : cameUpShort.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());

  const said = [0, 35, 548, 999, 1000, 1369, 4200, 9950, 15500].map(function (metres) {
    return formatMetres(metres);
  });
  check('a walk under a kilometre is said in metres, and past it in kilometres',
    said.join(' / ') === '0 m / 35 m / 548 m / 999 m / 1.0 km / 1.4 km / ' +
      '4.2 km / 10 km / 16 km', said.join(' / '));

  const reSpelling = namesOfPhoton({ features: [
    { properties: { name: 'Rue Saint-Denis', osm_key: 'highway',
                    city: 'Montréal', housenumber: '1435' } },
    { properties: { name: 'Rue Saint-Denis', osm_key: 'highway',
                    city: 'Montréal' } },
    { properties: { name: 'Boulevard Curé-Labelle', osm_key: 'highway',
                    city: 'Laval' } },
    { properties: { name: 'Montréal', osm_key: 'place', city: 'Montréal' } },
    { properties: { name: 'Rue Sherbrooke', osm_key: 'highway',
                    city: 'Montréal' } }
  ] });
  check('a stranger is believed about Montreal street names, and only those',
    reSpelling.length === 2 && reSpelling[0] === 'Rue Saint-Denis'
    && reSpelling[1] === 'Rue Sherbrooke',
    reSpelling.length + ' names kept: ' + reSpelling.join(', '));

  function pad(text, width) {
    let out = String(text);
    while (out.length < width) { out += ' '; }
    return out;
  }

  function show(probe) {
    if (!probe || !probe.found) {
      console.log('  ' + (probe ? probe.text + ' -> ' + probe.placed.kind
                                : 'nothing to show'));
      return;
    }
    console.log('  ' + probe.text + '   [' + probe.placed.name + ', ' +
      probe.placed.how + ']');
    probe.found.walks.forEach(function (walk) {
      console.log('     ' + pad(walk.family === 'metro' ? 'metro' : 'park', 6) +
        pad(formatWalk(walk.seconds), 15) +
        pad(formatMetres(walk.metres), 9) +
        nameOf(walk.family, walk.destination));
    });
  }

  ['4250 Rue Sherbrooke Est', '1435 Rue Saint-Denis'].forEach(function (text) {
    show(probes.filter(function (probe) { return probe.text === text; })[0]);
  });

  const markup = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const wanted = ['lookup-form', 'lookup-text', 'lookup-body', 'lookup-arm',
                  'lookup-hint', 'lookup-head', 'address-state', 'walk-panel',
                  'walk-head', 'walk-state', 'lookup-picks'];
  const absent = wanted.filter(function (id) {
    return markup.indexOf("id='" + id + "'") < 0
      && markup.indexOf('id="' + id + '"') < 0;
  });
  check('the page holds the box the lookup is typed into, the one it writes in, the ' +
    'list it suggests from, the button that arms the map, and the two panels\' names ' +
    'and state words',
    absent.length === 0, absent.join(', '));

  const fieldTag = markup.match(/<input[^>]*id='lookup-text'[^>]*>/);
  const searchAt = markup.indexOf('vendor/fuse.min.js');
  check('the field is a combobox over the list under it, and its search is loaded ' +
    'before the file that uses it',
    !!fieldTag && /role='combobox'/.test(fieldTag[0])
    && /aria-controls='lookup-picks'/.test(fieldTag[0])
    && /aria-expanded='false'/.test(fieldTag[0])
    && searchAt >= 0 && searchAt < markup.indexOf("src='app.js'"),
    fieldTag ? fieldTag[0] : 'no field in the markup');

  const picksAt = markup.indexOf("id='lookup-picks'");
  check('the field\'s list sits under the field, before the button that arms the map',
    picksAt > markup.indexOf("id='lookup-form'")
    && picksAt < markup.indexOf("id='lookup-arm'"),
    picksAt + ' between ' + markup.indexOf("id='lookup-form'") + ' and ' +
      markup.indexOf("id='lookup-arm'"));

  const resetTag = markup.match(/<button[^>]*id='walk-reset'[^>]*>([\s\S]*?)<\/button>/);
  const resetAt = markup.indexOf("id='walk-reset'");
  check('the page holds one button that puts the filters back, in the walk-time panel',
    !!resetTag && /type='button'/.test(resetTag[0])
    && resetTag[1].replace(/\s+/g, ' ').trim() === 'Reset filters'
    && resetAt > markup.indexOf("id='walk-panel'")
    && resetAt < markup.indexOf("id='legend'"),
    resetTag ? JSON.stringify(resetTag[0]) + ' in the panel'
             : 'no button by that name');

// --- The answer as drawn --------------------------------------------------
  (function () {
    const drawn = [];
    const box = { innerHTML: '' };
    const menus = {
      'park-minutes': { value: '15' }, 'metro-minutes': { value: '5' },
      'park-kind': { value: 'city' }, 'park-band': { value: '1to5' },
      'metro-kind': { value: 'stepfree' }
    };
    const quiet = { innerHTML: '', textContent: '' };
    const realDocument = global.document;
    global.document = {
      getElementById: function (id) {
        if (id === 'lookup-body') { return box; }
        return menus[id] || quiet;
      }
    };
    global.L = {
      circleMarker: function (at, style) {
        const dot = { kind: 'dot', at: at, style: style, popup: '', tooltip: '',
                      tag: null,
                      bindPopup: function (html) { dot.popup = html; },
                      bindTooltip: function (text, options) {
                        dot.tooltip = text;
                        dot.tag = options && options.className;
                      } };
        return dot;
      },
      polyline: function (line, style) {
        const route = { kind: 'line', line: line, style: style, popup: '',
                        bindPopup: function (html) { route.popup = html; } };
        return route;
      },
      geoJSON: function (feature, options) {
        const piece = {
          kind: 'piece', popup: '',
          bindPopup: function (html) { piece.popup = html; }
        };
        return { kind: 'outline', feature: feature, style: options.style,
                 interactive: options.interactive,
                 pieces: [piece],
                 eachLayer: function (visit) { [piece].forEach(visit); } };
      },
      latLngBounds: function (points) {
        return { points: points,
                 isValid: function () { return points.length > 0; } };
      }
    };
    const realMap = map;
    const fits = [];
    map = { fitBounds: function (bounds, options) {
      fits.push({ points: bounds.points, options: options });
    }, hasLayer: function () { return false; } };
    const realMetro = page.metro;
    const realParks = page.parks;
    const realGroup = page.lookupGroup;
    page.metro = { features: places.metro };
    page.parks = { features: places.park };
    page.lookupGroup = {
      clearLayers: function () { drawn.length = 0; },
      addLayer: function (layer) { drawn.push(layer); },
      eachLayer: function (visit) { drawn.forEach(visit); }
    };

    const probe = probes.filter(function (each) {
      return each.text === '1435 Rue Saint-Denis';
    })[0];
    const origin = [probe.placed.point[1], probe.placed.point[0]];
    drawLookup(probe.placed.point, probe.found, '1435 Rue Saint-Denis', 'exact');

    const lines = drawn.filter(function (layer) { return layer.kind === 'line'; });
    const dots = drawn.filter(function (layer) { return layer.kind === 'dot'; });
    check('the answer is drawn as one line per destination, from the address',
      lines.length === DESTINATION_PARKS + DESTINATION_STATIONS,
      lines.length + ' lines');
    check('every line starts at the address it was asked about',
      lines.length > 0 && lines.every(function (layer) {
        return layer.line[0][0] === origin[0] && layer.line[0][1] === origin[1];
      }), JSON.stringify(lines.length ? lines[0].line[0] : null) + ' against ' +
      JSON.stringify(origin));
    const clickable = dots.filter(function (dot) { return dot.popup; });
    check('every line ends on a dot the reader can click',
      lines.length > 0
      && clickable.length === 1 + DESTINATION_PARKS + DESTINATION_STATIONS
      && lines.every(function (layer) {
        const end = layer.line[layer.line.length - 1];
        return clickable.some(function (dot) {
          return dot.at[0] === end[0] && dot.at[1] === end[1];
        });
      }), lines.length + ' lines, ' + clickable.length + ' clickable dots of ' +
      dots.length + ' marks');

    const metroRoutes = lines.filter(function (layer) {
      return /Metro/.test(String(layer.popup));
    });
    const entrances = places.metro.filter(function (feature) {
      return feature.properties.location_type === '2';
    });
    const stations = places.metro.filter(function (feature) {
      return feature.properties.location_type === '1';
    });
    const metroMarks = dots.filter(function (dot) {
      return dot.style === LOOKUP_ENTRANCE;
    });
    const endsAtEntrance = metroRoutes.length === DESTINATION_STATIONS
      && metroMarks.length === metroRoutes.length
      && metroRoutes.every(function (line) {
        const station = stations.filter(function (feature) {
          return String(line.popup).indexOf(
            escapeHtml(feature.properties.popup_name)) >= 0;
        })[0];
        if (!station) { return false; }
        const end = line.line[line.line.length - 1];
        return entrances.some(function (feature) {
          return feature.properties.parent_station ===
              station.properties.stop_id
            && Number(feature.geometry.coordinates[1]) === end[0]
            && Number(feature.geometry.coordinates[0]) === end[1];
        });
      });
    check('every metro walk ends at one of its station\'s entrances, with the ' +
      'smaller entrance mark',
      endsAtEntrance,
      metroRoutes.length + ' metro routes, ' + metroMarks.length + ' entrance marks');
    check('the box under the field lists the same five walks, in two named groups, ' +
      'each with its time in bold and its metres after it',
      (box.innerHTML.match(/<li>/g) || []).length ===
        DESTINATION_PARKS + DESTINATION_STATIONS
      && box.innerHTML.indexOf('Closest ' + DESTINATION_PARKS + ' parks:') >= 0
      && box.innerHTML.indexOf('Closest ' + DESTINATION_STATIONS + ' metros:') >= 0
      && box.innerHTML.indexOf('<ol>') < 0
      && (box.innerHTML.match(/<b>[^<]*<\/b> &ndash; /g) || []).length ===
        DESTINATION_PARKS + DESTINATION_STATIONS
      && (box.innerHTML.match(/<span class="far">[^<]*<\/span>(?: <span class="size">[^<]*<\/span>)?<\/li>/g) || [])
        .length === DESTINATION_PARKS + DESTINATION_STATIONS
      && box.innerHTML.indexOf('Rue Saint-Denis') >= 0,
      (box.innerHTML.match(/<li>/g) || []).length + ' walks listed, ' +
      (box.innerHTML.match(/<span class="far">/g) || []).length +
      ' with a distance');

    const sizes = box.innerHTML.match(/<span class="size">[^<]*<\/span>/g) || [];
    check('every park in the list under the field carries its size in hectares',
      sizes.length === DESTINATION_PARKS
      && sizes.every(function (span) { return /\d+(\.\d+)? ha/.test(span); }),
      sizes.length + ' sizes: ' + sizes.join(' '));

    const outlines = drawn.filter(function (layer) {
      return layer.kind === 'outline' && layer.interactive !== false;
    });
    const parkHaloes = drawn.filter(function (layer) {
      return layer.kind === 'outline' && layer.interactive === false;
    });
    check('every park the answer names is drawn as its own shape, with its card',
      outlines.length === DESTINATION_PARKS && outlines.every(function (layer) {
        return layer.feature && typeof layer.pieces[0].popup === 'function'
          && String(layer.pieces[0].popup()).indexOf('Size:') >= 0;
      }), outlines.length + ' outlines drawn, ' + drawn.length + ' layers');

    check('every park drawn for an answer is lifted off the map by a halo of its own',
      parkHaloes.length === DESTINATION_PARKS && outlines.every(function (layer, at) {
        return parkHaloes[at] && parkHaloes[at].feature === layer.feature
          && parkHaloes[at].style.weight > layer.style.weight
          && parkHaloes[at].pieces[0].popup === '';
      }), parkHaloes.length + ' haloes of ' + outlines.length + ' outlines');

    check('every walk is drawn as one dashed line, with no wide white casing ' +
      'covering the street names under it',
      lines.length > 0
      && drawn.every(function (layer) {
        return layer.kind !== 'line' || layer.style.interactive !== false;
      })
      && lines.every(function (layer) {
        return typeof layer.style.dashArray === 'string'
          && layer.style.weight <= LOOKUP_ROUTE_WEIGHT + 0.5;
      }),
      drawn.filter(function (layer) {
        return layer.kind === 'line' && layer.style.interactive === false;
      }).length + ' casings, weights ' + lines.map(function (layer) {
        return layer.style.weight;
      }).join(', '));

    check('the five walks wear five colours and five dash patterns of their own',
      new Set(lines.map(function (layer) { return layer.style.color; })).size ===
        lines.length
      && new Set(lines.map(function (layer) { return layer.style.dashArray; })).size ===
        lines.length,
      lines.map(function (layer) {
        return layer.style.color + ' ' + layer.style.dashArray;
      }).join(' / '));

    check('every route opens a card naming its destination and its walk',
      lines.length > 0 && lines.every(function (route) {
        return /strong/.test(route.popup) && / on foot, /.test(route.popup);
      }), lines.length ? String(lines[0].popup) : 'no routes');

    const tags = drawn.reduce(function (all, layer) {
      const each = layer.kind === 'outline' ? layer.pieces : [layer];
      return all.concat(each.filter(function (one) {
        return one.tooltip && one.tag === 'walk-tag';
      }).map(function (one) { return one.tooltip; }));
    }, []);
    check('the five destinations wear their names on the map, and no name twice',
      tags.length === DESTINATION_PARKS + DESTINATION_STATIONS
      && new Set(tags).size === tags.length, tags.join(' / '));

    const pointers = dots.filter(function (dot) {
      return dot.at[0] === origin[0] && dot.at[1] === origin[1];
    });
    const cores = pointers.filter(function (dot) {
      return dot.tooltip === 'You are here';
    });
    const haloes = pointers.filter(function (dot) {
      return dot.style.radius > LOOKUP_START.radius;
    });
    check('the address wears a pointer of its own, saying where the reader is',
      cores.length === 1 && haloes.length === 1
      && cores[0].style.fillColor === LOOKUP_START.fillColor
      && cores[0].tag === 'here-tag'
      && String(cores[0].popup).indexOf('1435 Rue Saint-Denis') >= 0,
      cores.length + ' cores and ' + haloes.length + ' haloes at the address, ' +
      'named ' + (cores.length ? cores[0].tooltip : 'nothing'));

    check('the map is fitted to the address and its five walks, no closer than ' +
      'LOOKUP_ZOOM',
      fits.length === 1 && fits[0].options.maxZoom === LOOKUP_ZOOM
      && fits[0].options.padding[0] === LOOKUP_PAD
      && fits[0].points.length === 1 + DESTINATION_PARKS + DESTINATION_STATIONS
      && fits[0].points.some(function (at) {
        return at[0] === origin[0] && at[1] === origin[1];
      }), JSON.stringify(fits.length ? fits[0].options : null) + ' on ' +
      (fits.length ? fits[0].points.length : 0) + ' points');

    const held = Object.keys(menus).filter(function (id) {
      return menus[id].value !== FILTER_NONE[id];
    });
    check('an answer takes the map from the filters, and puts the menus back',
      held.length === 0 && box.innerHTML.indexOf('set back to n/a') >= 0,
      held.length ? 'still held: ' + held.join(', ')
                  : 'the menus read ' + Object.keys(menus).map(function (id) {
                      return menus[id].value; }).join(', '));

    const before = drawn.length;
    sayLookup('No street by that name in the street file.');
    check('a refusal clears the last answer off the map, and says why',
      before > 0 && drawn.length === 0
      && box.innerHTML.indexOf('No street by that name') >= 0,
      before + ' layers drawn, ' + drawn.length + ' left, and the box says ' +
      (box.innerHTML.indexOf('No street by that name') >= 0 ? 'why' : 'nothing'));

    drawLookup(probe.placed.point, probe.found, '1435 Rue Saint-Denis', 'exact');
    const stood = walk.corners;
    walk.corners = [];
    menus['park-minutes'].value = '15';
    afterChange();
    check('a filter asked of the map clears the answer off it, and says why',
      drawn.length === 0 && page.answered === false
      && box.innerHTML.indexOf('filters are showing instead') >= 0,
      drawn.length + ' layers left, and the box says ' +
      (box.innerHTML.indexOf('filters are showing instead') >= 0 ? 'why'
                                                                : 'nothing'));

    menus['park-minutes'].value = 'none';
    afterChange();
    walk.corners = stood;
    check('putting the filters back to n/a says the map is empty, and it is',
      drawn.length === 0 && page.answered === false
      && box.innerHTML.indexOf('filters are back on n/a') >= 0,
      drawn.length + ' layers drawn, and the box says ' +
      (box.innerHTML.indexOf('filters are back on n/a') >= 0 ? 'so' : 'otherwise'));

    const stoodAgain = walk.corners;
    walk.corners = [];
    menus['park-minutes'].value = '15';
    menus['park-band'].value = '5to10';
    menus['metro-minutes'].value = '30';
    menus['metro-kind'].value = 'stepfree';
    afterChange();
    const askedBefore = Object.keys(walk.asked).join(', ');
    const moved = resetFilters();
    const still = Object.keys(menus).filter(function (id) {
      return menus[id].value !== FILTER_NONE[id];
    });
    check('the button under the filters puts every menu back to the default in one press',
      askedBefore === 'park, metro' && moved === 4 && still.length === 0
      && Object.keys(walk.asked).length === 0 && page.answered === false
      && drawn.length === 0,
      askedBefore + ' asked, ' + moved + ' menus moved, and ' +
        (still.length ? 'still held: ' + still.join(', ') : 'every menu on n/a'));

    const words = box.innerHTML;
    const again = resetFilters();
    check('a second press of it moves nothing, and leaves the box as it was',
      again === 0 && still.length === 0 && box.innerHTML === words,
      again + ' menus moved, and the box says ' +
        (box.innerHTML === words ? 'the same thing' : 'something new'));
    walk.corners = stoodAgain;

    const stoodCorner = walk.corners;
    walk.corners = [];
    drawLookup(probe.placed.point, probe.found, 'The point you picked', null);
    walk.corners = stoodCorner;
    const picked = drawn.filter(function (dot) {
      return dot.kind === 'dot' && dot.at[0] === origin[0] && dot.at[1] === origin[1]
        && dot.tooltip === 'You are here';
    });
    check('a picked point is named under the field and opens no card on the map',
      picked.length === 1 && picked[0].popup === ''
      && box.innerHTML.indexOf('The point you picked') >= 0,
      picked.length + ' cores, and the card on it reads "' +
        (picked.length ? picked[0].popup : '') + '"');

    global.document = realDocument;
    global.L = undefined;
    map = realMap;
    page.metro = realMetro;
    page.parks = realParks;
    page.lookupGroup = realGroup;
  })();

// --- Which of the two panels the map is showing ---------------------------
  (function () {
    const realDocument = global.document;
    const words = { 'walk-state': '', 'address-state': '' };
    const held = new Set();
    global.document = {
      body: { classList: {
        toggle: function (name, on) {
          if (on) { held.add(name); } else { held.delete(name); }
        }
      } },
      getElementById: function (id) {
        if (!Object.prototype.hasOwnProperty.call(words, id)) { return null; }
        return { set textContent(text) { words[id] = text; } };
      }
    };

    const answered = page.answered;
    const asked = walk.asked;
    function state(address, filters) {
      page.answered = address;
      walk.asked = filters;
      held.clear();
      showMode();
      return {
        walks: held.has('mode-walks'), address: held.has('mode-address'),
        walkWord: words['walk-state'], addressWord: words['address-state']
      };
    }

    const none = state(false, {});
    check('with nothing asked neither panel claims the map, and both say so',
      !none.walks && !none.address && none.walkWord === 'nothing asked'
      && none.addressWord === 'no answer yet', JSON.stringify(none));

    const dots = state(false, { park: {} });
    check('a filter puts the rail on the walk-time panel and says so',
      dots.walks && !dots.address && dots.walkWord === 'showing'
      && dots.addressWord === 'not showing', JSON.stringify(dots));

    const answer = state(true, {});
    check('an answer puts the rail on the address panel and says so',
      answer.address && !answer.walks && answer.addressWord === 'showing'
      && answer.walkWord === 'not showing', JSON.stringify(answer));

    check('the rail and the word agree in every state',
      [none, dots, answer].every(function (each) {
        return each.walks === (each.walkWord === 'showing')
          && each.address === (each.addressWord === 'showing');
      }), JSON.stringify([none, dots, answer]));

    page.answered = answered;
    walk.asked = asked;

    const threw = (function () {
      try { global.document = undefined; showMode(); return false; }
      catch (error) { return error.message; }
    })();
    global.document = realDocument;
    check('saying which panel is live needs no document, and throws nothing',
      threw === false, String(threw));
  })();

// --- Which scope the column is asking in -----------------------------------
  const scopeTag = (markup.match(/<div[^>]*id='scope'[^>]*>/) || [])[0] || '';
  const hereRadio = (markup.match(/<input[^>]*id='scope-here'[^>]*>/) || [])[0] || '';
  const cityRadio = (markup.match(/<input[^>]*id='scope-city'[^>]*>/) || [])[0] || '';
  check('the column offers its two scopes as one group of two radios, a point first',
    scopeTag !== '' && /role='radiogroup'/.test(scopeTag)
    && /aria-labelledby='scope-head'/.test(scopeTag)
    && /name='scope'/.test(hereRadio) && /value='here'/.test(hereRadio)
    && /\schecked[\s>]/.test(hereRadio)
    && /name='scope'/.test(cityRadio) && /value='city'/.test(cityRadio)
    && !/\schecked[\s>]/.test(cityRadio)
    && markup.indexOf("id='scope'") < markup.indexOf("id='lookup'")
    && markup.indexOf("id='scope'") < markup.indexOf("id='walk-panel'"),
    hereRadio + ' / ' + cityRadio);

  function choicesIn(id) {
    const block = (markup.match(new RegExp("<select id='" + id +
      "'[\\s\\S]*?</select>")) || [''])[0];
    const said = [];
    const option = /<option value='([^']*)'( selected)?>([^<]*)<\/option>/g;
    let found = option.exec(block);
    while (found) {
      said.push({ key: found[1], label: found[3], picked: !!found[2] });
      found = option.exec(block);
    }
    return { said: said, picked: said.filter(function (each) { return each.picked; }) };
  }
  const parkCounts = choicesIn('park-count');
  const metroCounts = choicesIn('metro-count');
  const countsRow = (markup.match(/<p class='counts'>[\s\S]*?<\/p>/) || [''])[0];
  check('the address panel asks how many of each kind an answer holds, and opens at ' +
    'three and two',
    parkCounts.said.length === 5 && parkCounts.picked.length === 1
    && Number(parkCounts.picked[0].key) === DESTINATION_PARKS
    && metroCounts.said.length === 5 && metroCounts.picked.length === 1
    && Number(metroCounts.picked[0].key) === DESTINATION_STATIONS
    && countsRow.indexOf("id='park-count'") >= 0
    && countsRow.indexOf("id='metro-count'") >= 0
    && countsRow.indexOf('green spaces') >= 0
    && markup.indexOf("id='park-count'") > markup.indexOf("id='lookup'")
    && markup.indexOf("id='park-count'") < markup.indexOf("id='lookup-form'"),
    parkCounts.picked.map(function (each) { return each.key; }).join('') + ' parks, ' +
    metroCounts.picked.map(function (each) { return each.key; }).join('') +
    ' stations, from ' + parkCounts.said.length + ' and ' + metroCounts.said.length +
    ' choices');

  const style = fs.readFileSync(path.join(__dirname, 'style.css'), 'utf8');
  const appSource = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  const welcomeSource = fs.readFileSync(path.join(__dirname, 'welcome.js'), 'utf8');
  const themeSource = fs.readFileSync(path.join(__dirname, 'theme.js'), 'utf8');
  check('the stylesheet shows the panel in scope and hides the other',
    /body\.scope-here #walk-panel\s*,[\s\S]{0,40}body\.scope-city #lookup\s*\{[^}]*display:\s*none;/.test(style)
    && style.indexOf('.either') < 0,
    (style.match(/body\.scope-[^{]*\{[^}]*\}/g) || []).join(' '));

  (function () {
    const realDocument = global.document;
    const held = new Set();
    const radios = { 'scope-here': { checked: true }, 'scope-city': { checked: false } };
    global.document = {
      body: { classList: { toggle: function (name, on) {
        if (on) { held.add(name); } else { held.delete(name); }
      } } },
      getElementById: function (id) { return radios[id] || null; }
    };
    const was = page.scope;
    function state() {
      return { scope: page.scope, here: held.has('scope-here'),
               city: held.has('scope-city'),
               hereRadio: radios['scope-here'].checked,
               cityRadio: radios['scope-city'].checked };
    }
    setScope('city');
    const city = state();
    setScope('here');
    const here = state();
    setScope('somewhere else');
    const other = page.scope;
    global.document = undefined;
    const threw = (function () {
      try { setScope('city'); return false; } catch (error) { return error.message; }
    })();
    const bare = page.scope;
    page.scope = was;
    setScope(was);
    global.document = realDocument;
    check('choosing a scope marks the body once, and says the same on the radios',
      city.scope === 'city' && city.city === true && city.here === false
      && city.cityRadio === true && city.hereRadio === false
      && here.scope === 'here' && here.here === true && here.city === false
      && here.hereRadio === true && here.cityRadio === false
      && other === 'here', JSON.stringify([city, here, other]));
    check('choosing a scope needs no document, and throws nothing',
      threw === false && bare === 'city', String(threw));
  })();

// --- Saved views -----------------------------------------------------------
  const savedTag = (markup.match(/<section[^>]*id='saved'[^>]*>/) || [])[0] || '';
  const shelfIds = ['saved-head', 'saved-state', 'saved-step', 'saved-prev',
                    'saved-here', 'saved-next', 'saved-list', 'saved-say',
                    'saved-save', 'saved-share'];
  check('the column has a shelf of saved views under both panels, above the legend',
    savedTag !== '' && /aria-labelledby='saved-head'/.test(savedTag)
    && shelfIds.every(function (id) { return markup.indexOf("id='" + id + "'") >= 0; })
    && /id='saved-say' aria-live='polite'/.test(markup)
    && markup.indexOf("id='saved'") > markup.indexOf("id='walk-reset'")
    && markup.indexOf("id='saved'") < markup.indexOf("id='legend'"),
    savedTag);

  const pageScripts = (markup.match(/<script src='[^']+'><\/script>/g) || []);
  check('the page loads views.js once, after app.js, and hands it a view\'s three parts',
    pageScripts.indexOf("<script src='app.js'></script>") >= 0
    && pageScripts.indexOf("<script src='views.js'></script>")
      > pageScripts.indexOf("<script src='app.js'></script>")
    && /addViews\(\{ capture: captureView, name: viewName, apply: applyView \}\);/
      .test(markup)
    && markup.indexOf("src='memory.js'") < 0
    && !fs.existsSync(path.join(__dirname, 'memory.js')),
    pageScripts.join(' '));

  const viewsSource = fs.readFileSync(path.join(__dirname, 'views.js'), 'utf8');
  check('views.js keeps the views in this browser, and keeps nothing it was refused',
    /function addViews\(parts\)/.test(viewsSource)
    && /fwdm-views:/.test(viewsSource)
    && /localStorage\.getItem/.test(viewsSource)
    && /localStorage\.setItem/.test(viewsSource)
    && /version: 1/.test(viewsSource)
    && viewsSource.indexOf('innerHTML') < 0
    && /go\.textContent = nameOf\(view\)/.test(viewsSource)
    && /go\.title = nameOf\(view\)/.test(viewsSource)
    && /said === 'superseded'/.test(viewsSource)
    && viewsSource.indexOf("id === 'scope-here'") < 0
    && viewsSource.indexOf("id === 'scope-city'") < 0
    && /if \(!writeStore\(wanted\)\) \{[\s\S]{0,160}?return;/.test(viewsSource),
    viewsSource.length + ' bytes');

  (function () {
    const realDocument = global.document;
    const realMap = map;
    const wasCounts = page.counts;
    const wasScope = page.scope;
    const wasLast = page.last;
    global.document = undefined;
    map = null;
    page.counts = null;
    page.last = null;
    page.scope = 'city';
    const blank = captureView();
    page.last = { point: [-73.6, 45.5], label: '4250 Rue Sherbrooke Est',
                  how: 'address' };
    const answered = captureView();
    page.last = null;
    page.scope = 'here';
    const emptyHere = captureView();
    page.last = wasLast;
    page.scope = wasScope;
    page.counts = wasCounts;
    map = realMap;
    global.document = realDocument;
    check('a view is the scope, the counts, the five menus and the point, or nothing',
      blank.scope === 'city'
      && JSON.stringify(blank.counts) ===
        JSON.stringify({ park: DESTINATION_PARKS, metro: DESTINATION_STATIONS })
      && Object.keys(blank.filters).length === 5
      && Object.keys(FILTER_NONE).every(function (id) {
        return blank.filters[id] === FILTER_NONE[id];
      })
      && blank.at === null && blank.camera === null
      && !!answered.at && answered.at.lng === -73.6 && answered.at.lat === 45.5
      && answered.at.label === '4250 Rue Sherbrooke Est'
      && answered.at.how === 'address'
      && emptyHere.scope === 'here' && emptyHere.at === null
      && Object.keys(FILTER_NONE).every(function (id) {
        return emptyHere.filters[id] === FILTER_NONE[id];
      }),
      JSON.stringify([blank, answered, emptyHere]));
  })();

  (function () {
    const realDocument = global.document;
    const values = { 'park-minutes': '15', 'park-kind': 'city', 'park-band': '10up',
                     'metro-minutes': 'none', 'metro-kind': 'stepfree',
                     'park-count': '4', 'metro-count': '1' };
    global.document = {
      getElementById: function (id) {
        return Object.prototype.hasOwnProperty.call(values, id)
          ? { value: values[id] } : null;
      }
    };
    const wasCounts = page.counts;
    const wasLast = page.last;
    const wasScope = page.scope;
    page.counts = null;
    page.last = null;
    page.scope = 'city';
    const view = captureView();
    page.counts = wasCounts;
    page.last = wasLast;
    page.scope = wasScope;
    global.document = realDocument;
    check('a view built from the page reads the menus the map was drawn from',
      view.filters['park-minutes'] === '15' && view.filters['park-kind'] === 'city'
      && view.filters['park-band'] === '10up'
      && view.filters['metro-minutes'] === 'none'
      && view.filters['metro-kind'] === 'stepfree'
      && view.counts.park === 4 && view.counts.metro === 1
      && viewName(view) === 'Within 15 min of a city park of 10 ha or more',
      JSON.stringify([view, viewName(view)]));
  })();

  const calls = [
    { view: { scope: 'here', filters: {}, at: { label: '4250 Rue Sherbrooke Est' } },
      want: '4250 Rue Sherbrooke Est' },
    { view: { scope: 'city',
              filters: { 'park-minutes': '5', 'park-kind': 'any', 'park-band': '1to5' } },
      want: 'Within 5 min of a green space of 1 to 5 ha' },
    { view: { scope: 'city', filters: { 'metro-minutes': '30', 'metro-kind': 'stepfree' } },
      want: 'Within 30 min of a step-free metro entrance' },
    { view: { scope: 'city', filters: { 'park-minutes': '15', 'metro-minutes': '5' } },
      want: '15 min to green space, 5 min to metro' },
    { view: { scope: 'city', filters: {} }, want: 'The whole city, nothing asked' },
    { view: { scope: 'here', filters: {} }, want: 'Nothing asked' }
  ];
  check('a saved view is named for the question it asks, not for where the map was',
    calls.every(function (one) { return viewName(one.view) === one.want; }),
    calls.map(function (one) { return viewName(one.view); }).join(' | '));

  (function () {
    const realDocument = global.document;
    const wasCounts = page.counts;
    const wasScope = page.scope;
    const wasAsked = walk.asked;
    const choices = {
      'park-minutes': ['none', '5', '15', '30'],
      'park-kind': ['any', 'city', 'borough', 'other'],
      'park-band': ['any', '0to1', '1to5', '5to10', '10up'],
      'metro-minutes': ['none', '5', '15', '30'],
      'metro-kind': ['any', 'stepfree'],
      'park-count': ['1', '2', '3', '4', '5'],
      'metro-count': ['1', '2', '3', '4', '5']
    };
    const menus = {};
    Object.keys(choices).forEach(function (id) {
      menus[id] = { value: FILTER_NONE[id] || (id === 'park-count' ? '3' : '2'),
                    options: choices[id].map(function (value) { return { value: value }; }) };
    });
    global.document = { getElementById: function (id) { return menus[id] || null; } };
    const said = applyView({
      scope: 'city', counts: { park: 4, metro: 5 },
      filters: { 'park-minutes': '30', 'park-kind': 'borough', 'park-band': '10up',
                 'metro-minutes': 'none', 'metro-kind': 'stepfree' },
      at: null, camera: null
    });
    const back = { minutes: menus['park-minutes'].value,
                   kind: menus['park-kind'].value,
                   band: menus['park-band'].value,
                   metro: menus['metro-minutes'].value,
                   entrance: menus['metro-kind'].value,
                   counts: menus['park-count'].value + '/' + menus['metro-count'].value,
                   scope: page.scope };
    const junk = applyView({
      scope: 'city', counts: { park: 9, metro: 0 },
      filters: { 'park-minutes': '45', 'park-kind': 'nonsense' }, at: null
    });
    const kept = { minutes: menus['park-minutes'].value,
                   kind: menus['park-kind'].value,
                   counts: menus['park-count'].value + '/' + menus['metro-count'].value,
                   scope: page.scope };
    const blank = applyView({ scope: 'here', counts: { park: 3, metro: 2 },
                              filters: FILTER_NONE, at: null });
    const blankScope = page.scope;
    page.scope = wasScope;
    page.counts = wasCounts;
    walk.asked = wasAsked;
    global.document = realDocument;
    check('a view is put back through the menus, and a choice the page no longer ' +
      'offers is left alone',
      said === 'filtered' && back.minutes === '30' && back.kind === 'borough'
      && back.band === '10up' && back.metro === 'none'
      && back.entrance === 'stepfree' && back.counts === '4/5'
      && back.scope === 'city'
      && junk === 'filtered' && kept.minutes === '30' && kept.kind === 'borough'
      && kept.counts === '4/5' && kept.scope === 'city'
      && blank === 'empty' && blankScope === 'here',
      JSON.stringify([said, back, junk, kept, blank, blankScope]));
  })();

  (function () {
    const realDocument = global.document;
    const wasScope = page.scope;
    const wasAsked = walk.asked;
    global.document = undefined;
    const filters = applyView({ scope: 'city', counts: { park: 2, metro: 1 },
                                filters: FILTER_NONE, at: null });
    const point = applyView({ scope: 'here', counts: { park: 3, metro: 2 },
                              filters: FILTER_NONE,
                              at: { lng: -73.6, lat: 45.5, label: 'a', how: 'click' } });
    const moved = page.scope;
    page.scope = wasScope;
    walk.asked = wasAsked;
    global.document = realDocument;
    check('a view on a page with no document moves the scope and claims nothing else',
      filters === 'empty' && point === 'loading' && moved === 'here',
      JSON.stringify([filters, point, moved]));
  })();

  (function () {
    const wasToken = page.viewToken;
    const wasScope = page.scope;
    page.viewToken = 5;
    const said = applyView({ scope: 'city', counts: { park: 3, metro: 2 },
                             filters: FILTER_NONE, at: null });
    const moved = page.viewToken;
    page.viewToken = wasToken;
    page.scope = wasScope;
    check('putting a view back takes a new token, so an older answer cannot land over it',
      said === 'empty' && moved === 6, JSON.stringify([said, moved]));
  })();

  check('the stylesheet draws the shelf, and neither scope can hide it',
    /#saved-step\s*\{/.test(style) && /#saved-save\s*\{/.test(style)
    && /\.saved-row\s*\{/.test(style) && /\.saved-drop\s*\{/.test(style)
    && /\.saved-go\s*\{/.test(style) && /#saved-say:empty\s*\{/.test(style)
    && !/body\.scope-[^{]*#saved/.test(style),
    (style.match(/body\.scope-[^{]*\{[^}]*\}/g) || []).join(' '));

// --- Leaving the city, or the point, cleanly --------------------------------
  (function () {
    const realDocument = global.document;
    const realGroup = page.walkGroup;
    const realAsked = walk.asked;
    const realToken = page.drawToken;
    const realCorners = walk.corners;
    const wasScope = page.scope;
    const wasAnswered = page.answered;
    let cleared = 0;
    const legend = { innerHTML: '' };
    page.walkGroup = { clearLayers: function () { cleared += 1; } };
    page.drawToken = 41;
    walk.asked = { park: {} };
    walk.corners = [0];
    page.scope = 'here';
    page.answered = false;
    global.document = {
      getElementById: function (id) {
        return id === 'legend-body' ? legend : null;
      }
    };
    clearCityDraw();
    const after = { token: page.drawToken, asked: Object.keys(walk.asked).length,
                    legend: legend.innerHTML };
    page.walkGroup = realGroup;
    walk.asked = realAsked;
    page.drawToken = realToken;
    walk.corners = realCorners;
    page.scope = wasScope;
    page.answered = wasAnswered;
    global.document = realDocument;
    check('leaving the city clears its dots, stops a draw in flight, and says the map is empty',
      cleared === 1 && after.token === 42 && after.asked === 0
      && after.legend.indexOf('Click a spot') >= 0,
      cleared + ' layers cleared, token ' + after.token + ', ' + after.asked +
      ' questions left');
  })();

  (function () {
    const realDocument = global.document;
    const realGroup = page.lookupGroup;
    const wasAnswered = page.answered;
    const wasLast = page.last;
    const wasOffers = page.offers;
    let cleared = 0;
    page.lookupGroup = { clearLayers: function () { cleared += 1; } };
    page.answered = true;
    page.last = { point: [0, 0], label: 'a point', how: null };
    page.offers = [{ label: 'a street' }];
    global.document = { getElementById: function () { return null; } };
    const did = clearPointAnswer();
    const after = { answered: page.answered, last: page.last, offers: page.offers };
    page.lookupGroup = realGroup;
    page.answered = wasAnswered;
    page.last = wasLast;
    page.offers = wasOffers;
    global.document = realDocument;
    check('a point answer is taken off the map and out of the panel when the page leaves it',
      did === true && after.answered === false && after.last === null
      && after.offers === null && cleared === 1,
      JSON.stringify(after));
  })();

  (function () {
    const wasScope = page.scope;
    const wasAnswered = page.answered;
    page.answered = false;
    page.scope = 'here';
    const here = questionText([]);
    page.scope = 'city';
    const empty = questionText([]);
    page.answered = true;
    const point = questionText([]);
    page.scope = wasScope;
    page.answered = wasAnswered;
    check('the key asks for a point in one scope, a time in the other, and says when a ' +
      'point is shown',
      here.indexOf('Click a spot') >= 0 && empty.indexOf('Set a walking time') >= 0
      && point.indexOf('walks from the point') >= 0,
      [here, empty, point].join(' | '));
  })();

  check('the phone fold button says Hide panel, and changes to Show panel when folded',
    /aria-controls='panel'>Hide panel<\/button>/.test(markup)
    && /button\.textContent = want \? 'Show panel' : 'Hide panel'/.test(appSource)
    && /button\.textContent = 'Hide panel'/.test(appSource)
    && markup.indexOf('Toggle filters') < 0);

  check('the column starts busy, and the controls that need the data wait for it',
    /<main class='panel' id='panel' aria-busy='true'>/.test(markup)
    && /const NEEDS_DATA = \[[\s\S]*?'saved-share'\]/.test(appSource)
    && /function enableControls\(\)/.test(appSource)
    && /panel\.setAttribute\('aria-busy', 'true'\)/.test(appSource)
    && /panel\.removeAttribute\('aria-busy'\)/.test(appSource)
    && /#saved-share:disabled/.test(style));

  (function () {
    const realDocument = global.document;
    const controls = {};
    NEEDS_DATA.forEach(function (id) { controls[id] = { disabled: false }; });
    const panel = { busy: null,
      setAttribute: function (name, value) {
        if (name === 'aria-busy') { panel.busy = value; }
      },
      removeAttribute: function (name) {
        if (name === 'aria-busy') { panel.busy = null; }
      } };
    global.document = {
      getElementById: function (id) {
        return id === 'panel' ? panel : controls[id] || null;
      }
    };
    lockControls();
    const locked = NEEDS_DATA.every(function (id) {
      return controls[id].disabled === true;
    }) && panel.busy === 'true';
    enableControls();
    const opened = NEEDS_DATA.every(function (id) {
      return controls[id].disabled === false;
    }) && panel.busy === null;
    global.document = realDocument;
    check('the data-less controls are locked while the column is busy, and freed when it opens',
      locked && opened, JSON.stringify({ locked: locked, opened: opened }));
  })();

  check('each panel has a real second-level heading, and the legend does too',
    (markup.match(/<h2 class='mode-head'>/g) || []).length === 3
    && !/<p class='mode-head'>/.test(markup)
    && /<h2 class='info-head'>/.test(markup)
    && /<h2 id='welcome-head'>/.test(markup));

  check('the page has a welcome dialog, opened once and bringable back from the bar',
    /<dialog id='welcome'[^>]*aria-labelledby='welcome-head'/.test(markup)
    && /id='welcome-open'[^>]*aria-haspopup='dialog'/.test(markup)
    && /id='welcome-start'/.test(markup)
    && !/id='welcome-close'/.test(markup)
    && !/welcome-close/.test(welcomeSource)
    && !/#welcome-close/.test(style)
    && markup.indexOf("src='welcome.js'") > markup.indexOf("src='app.js'")
    && /addWelcome\(\)/.test(markup)
    && /fwdm-welcome:1/.test(welcomeSource)
    && /localStorage\.getItem\(KEY\) === 'seen'/.test(welcomeSource)
    && /localStorage\.setItem\(KEY, 'seen'\)/.test(welcomeSource)
    && /if \(!seen\(\)\) \{ open\(\); \}/.test(welcomeSource)
    && /showModal/.test(welcomeSource)
    && /#welcome::backdrop/.test(style));

  check('control borders and placeholders have darker tokens, and the controls wear them',
    /--line-control:\s*#666A5E;/.test(style)
    && /--ink-placeholder:\s*#4F544C;/.test(style)
    && /#lookup input::placeholder\s*\{[^}]*var\(--ink-placeholder\)/.test(style)
    && /\.filter select\s*\{[^}]*var\(--line-control\)/.test(style)
    && /#lookup input\s*\{[^}]*var\(--line-control\)/.test(style)
    && /#saved-share\s*\{[^}]*var\(--line-control\)/.test(style)
    && /\.filter select:hover\s*\{[^}]*var\(--ink-muted\)/.test(style)
    && /#lookup input:hover\s*\{[^}]*var\(--ink-muted\)/.test(style));

  check('an empty shelf is compact, and its Save and Share buttons stay',
    /#saved\.empty #saved-step\s*\{\s*display:\s*none;/.test(style)
    && /classList\.toggle\('empty', views\.length === 0\)/.test(viewsSource)
    && /<div class='saved-actions'>/.test(markup)
    && /id='saved-save'/.test(markup) && /id='saved-share'/.test(markup)
    && /\.saved-actions\s*\{[^}]*display:\s*flex/.test(style));

  check('the scope switch scrolls with the column instead of sticking over it',
    !/position:\s*sticky/.test(style)
    && !/#scope\s*\{[^}]*box-shadow:\s*0 4px 10px/.test(style));

  (function () {
    const realLocation = global.location;
    const realHistory = global.history;
    const wasLive = page.urlLive;
    const sample = { scope: 'here', counts: { park: 4, metro: 5 },
      filters: { 'park-minutes': '15', 'metro-minutes': '30',
                 'park-kind': 'city', 'park-band': '1to5',
                 'metro-kind': 'stepfree' },
      at: { lng: -73.6, lat: 45.5,
            label: '4250 Rue Sherbrooke Est, Montréal', how: 'exact' },
      camera: { lat: 45.5, lng: -73.6, zoom: 12.5 } };
    const legacy = JSON.stringify({ scope: 'city', counts: { park: 1, metro: 2 },
      filters: { 'park-minutes': '5' }, at: null,
      camera: { lat: 45.5, lng: -73.6, zoom: 11 } });
    let written = null;
    global.location = { href: 'https://example.test/map/?keep=1',
                        search: '?keep=1' };
    global.history = { replaceState: function (state, title, url) { written = url; } };
    page.urlLive = true;
    const link = viewUrl(sample);
    const parsed = new URL(link);
    const synced = syncUrl(sample);
    const encoded = parsed.searchParams.get('view');
    global.location = { href: 'https://example.test/map/',
      search: '?view=' + encodeURIComponent(encoded || '') + '&keep=1' };
    const read = viewFromUrl();
    global.location = { href: 'https://example.test/map/',
      search: '?view=' + encodeURIComponent(legacy) };
    const readLegacy = viewFromUrl();
    global.location = { href: 'https://example.test/map/',
                        search: '?view=not-a-view' };
    const bad = viewFromUrl();
    global.location = { href: 'https://example.test/map/',
      search: '?view=' + encodeURIComponent(JSON.stringify([2, 'city'])) };
    const short = viewFromUrl();
    const cityLink = viewUrl({ scope: 'city', counts: { park: 3, metro: 2 },
      filters: {}, at: null, camera: { lat: 45.5, lng: -73.6, zoom: 12 } });
    const cityToken = new URL(cityLink).searchParams.get('view');
    global.location = { href: 'https://example.test/map/',
      search: '?view=' + encodeURIComponent(cityToken || '') };
    const readCity = viewFromUrl();
    page.urlLive = wasLive;
    global.location = realLocation;
    global.history = realHistory;
    check('a view travels as a short URL-safe code, an older raw-JSON link ' +
      'still opens, and a malformed one is refused',
      !!encoded && /^[A-Za-z0-9_-]+$/.test(encoded)
      && encoded.length < 320 && encoded.length < JSON.stringify(sample).length
      && parsed.searchParams.get('keep') === '1'
      && synced === true && written === link
      && !!read && read.scope === 'here'
      && read.counts.park === 4 && read.counts.metro === 5
      && read.filters['park-minutes'] === '15'
      && read.filters['metro-minutes'] === '30'
      && read.filters['park-kind'] === 'city'
      && read.filters['park-band'] === '1to5'
      && read.filters['metro-kind'] === 'stepfree'
      && read.at.label === sample.at.label && read.at.how === 'exact'
      && read.at.lng === sample.at.lng && read.at.lat === sample.at.lat
      && read.camera.zoom === 12.5
      && !!readLegacy && readLegacy.scope === 'city'
      && readLegacy.filters['park-minutes'] === '5'
      && !!readCity && readCity.scope === 'city' && readCity.at === null
      && readCity.counts.park === 3 && readCity.counts.metro === 2
      && readCity.filters['park-minutes'] === 'none'
      && !!cityToken && cityToken.length < 160
      && bad === null && short === null,
      encoded.length + ' characters against ' + JSON.stringify(sample).length +
      ': ' + (encoded || 'no code') + ' / ' + (written || 'nothing written'));
  })();

  check('Share copies a link to the current view, with a clipboard fallback',
    /function shareView\(\)/.test(appSource)
    && /navigator\.clipboard\.writeText\(link\)/.test(appSource)
    && /function legacyCopy\(text\)/.test(appSource)
    && /document\.execCommand\('copy'\)/.test(appSource)
    && /function wireShare\(\)/.test(appSource)
    && /id='saved-share'/.test(markup)
    && /id='saved-say'/.test(markup));

  check('the first automatic redraw leaves the address bar alone',
    /afterChange\(true\)/.test(appSource)
    && /if \(!initial\) \{ syncUrl\(\); \}/.test(appSource));

  (function () {
    const realDocument = global.document;
    const field = { value: '', style: {}, attrs: {},
      setAttribute: function (name, value) { field.attrs[name] = value; },
      select: function () {}, setSelectionRange: function () {},
      remove: function () {} };
    global.document = {
      body: { appendChild: function () {}, removeChild: function () {} },
      createElement: function () { return field; },
      execCommand: function () { return true; }
    };
    const copied = legacyCopy('a link');
    global.document = realDocument;
    check('the clipboard fallback copies through a temporary field',
      copied === true && field.value === 'a link' && field.attrs.readonly === '',
      JSON.stringify([copied, field.value, field.attrs]));
  })();

  (function () {
    const safe = (function () {
      try {
        return { view: viewFromUrl(), written: syncUrl() };
      } catch (error) {
        return error.message;
      }
    })();
    check('the link helpers need no address bar, and throw nothing',
      safe && safe.view === null && safe.written === false, JSON.stringify(safe));
  })();

  check('the page can wear a dark chrome, remembered in this browser, and leaves the map light',
    /fwdm-theme/.test(themeSource)
    && /data-theme/.test(themeSource)
    && /localStorage\.getItem\(THEME_KEY\)/.test(themeSource)
    && /localStorage\.setItem\(THEME_KEY, next\)/.test(themeSource)
    && /<button id='theme-toggle'[^>]*aria-pressed='false'/.test(markup)
    && /<button id='theme-toggle'[^>]*aria-label='Dark mode'/.test(markup)
    && /<button id='theme-toggle'[\s\S]{0,240}<svg[\s\S]{0,240}M21 12\.79A9 9/.test(markup)
    && markup.indexOf("id='theme-toggle'") < markup.indexOf("class='repo'")
    && !/button\.textContent/.test(themeSource)
    && /#theme-toggle svg\s*\{[^}]*fill:\s*currentColor;/.test(style)
    && /#theme-toggle\[aria-pressed='true'\]/.test(style)
    && markup.indexOf("src='theme.js'") < markup.indexOf("href='style.css'")
    && /:root\[data-theme='dark'\]/.test(style)
    && /--page:\s*#171B19;/.test(style)
    && /#map\s*\{[^}]*background:\s*#E9EBEE;/.test(style)
    && !/\[data-theme='dark'\][^{]*#map/.test(style)
    && /addTheme\(\)/.test(markup));

// --- The arm on the map ----------------------------------------------------
  const realMask = page.mask;
  const realLookupGroup = page.lookupGroup;
  const realPickGroup = page.pickGroup;
  const realWalkGroup = page.walkGroup;
  page.mask = { kind: 'mask' };
  const shape = { kind: 'park' };
  const answer = { kind: 'route' };
  page.lookupGroup = { hasLayer: function (layer) { return layer === answer; } };
  page.pickGroup = { hasLayer: function () { return false; } };
  page.walkGroup = { hasLayer: function () { return false; } };
  const means = [
    ['a click in the point view', clickMeans({}, liveMap(false, 'here')), 'ask'],
    ['a click in the city view before arming',
      clickMeans({}, liveMap(false, 'city')), 'nothing'],
    ['an armed click in the city view',
      clickMeans({}, liveMap(true, 'city')), 'ask'],
    ['a click on the mask', clickMeans({ layer: page.mask }, true), 'ask'],
    ['a click on a park', clickMeans({ layer: shape }, true), 'ask'],
    ['a click on an answer route', clickMeans({ layer: answer }, true), 'layer'],
    ['an unarmed click on an answer route',
      clickMeans({ layer: answer }, false), 'layer']
  ];
  const wrongMeans = means.filter(function (each) { return each[1] !== each[2]; });
  check('a click picks in the point view, while the city view still waits for the button',
    wrongMeans.length === 0,
    wrongMeans.length ? wrongMeans.map(function (each) {
      return each[0] + ' -> ' + each[1];
    }).join(', ') : means.map(function (each) {
      return each[0] + ' -> ' + each[1];
    }).join('; '));

  const live = [
    ['the point view, unarmed', liveMap(false, 'here'), true],
    ['the point view, armed', liveMap(true, 'here'), true],
    ['the city view, unarmed', liveMap(false, 'city'), false],
    ['the city view, armed', liveMap(true, 'city'), true]
  ];
  check('a click is live in the point view, armed anywhere, and otherwise inert',
    live.every(function (each) { return each[1] === each[2]; }),
    live.map(function (each) { return each[0] + ' -> ' + each[1]; }).join('; '));

  const actions = [
    ['a first point inside', clickAction('ask', false, true), 'ask'],
    ['a second point inside', clickAction('ask', true, true), 'confirm'],
    ['a point outside', clickAction('ask', false, false), 'refuse'],
    ['a point outside after an answer', clickAction('ask', true, false), 'refuse'],
    ['a drawn feature', clickAction('layer', true, true), 'layer'],
    ['the city view before arming', clickAction('nothing', true, false), 'nothing']
  ];
  const wrongActions = actions.filter(function (each) {
    return each[1] !== each[2];
  });
  check('a first point answers, a second confirms, and an outside point is refused',
    wrongActions.length === 0,
    wrongActions.length ? wrongActions.map(function (each) {
      return each[0] + ' -> ' + each[1];
    }).join(', ') : actions.map(function (each) {
      return each[0] + ' -> ' + each[1];
    }).join('; '));

  check('answer marks and city dots keep their own clicks, so a card does not ask again',
    LOOKUP_START.bubblingMouseEvents === false
    && LOOKUP_PARK_END.bubblingMouseEvents === false
    && LOOKUP_ENTRANCE.bubblingMouseEvents === false
    && LOOKUP_PENDING.bubblingMouseEvents === false
    && LOOKUP_REFUSED.bubblingMouseEvents === false
    && LOOKUP_PARK.bubblingMouseEvents === false
    && lookupRouteStyle(0).bubblingMouseEvents === false
    && /fillOpacity: 0\.95,\s*bubblingMouseEvents: false/.test(appSource)
    && /if \(piece\.options\) \{ piece\.options\.bubblingMouseEvents = false; \}/
      .test(appSource),
    'lookup ' + LOOKUP_START.bubblingMouseEvents + ', pending ' +
      LOOKUP_PENDING.bubblingMouseEvents + ', route ' +
      lookupRouteStyle(0).bubblingMouseEvents);

  const confirm = pendingPopup();
  check('the confirm popup offers the new point or the current view',
    confirm.indexOf('Use this point') >= 0
    && confirm.indexOf('Keep current view') >= 0
    && /class="pick-actions"/.test(confirm)
    && /class="pick-go"/.test(confirm)
    && /class="pick-keep"/.test(confirm),
    confirm);

  (function () {
    const realL = global.L;
    const realDocument = global.document;
    const realGroup = page.pickGroup;
    const realPending = page.pending;
    const realLookupPoint = lookupPoint;
    const realAnswered = page.answered;
    const realScope = page.scope;
    const realWired = page.wired;
    const hint = { textContent: '' };
    const error = { textContent: '', hidden: true,
      setAttribute: function (name) {
        if (name === 'hidden') { error.hidden = true; }
      },
      removeAttribute: function (name) {
        if (name === 'hidden') { error.hidden = false; }
      } };
    const layers = [];
    page.pickGroup = {
      addLayer: function (layer) { layers.push(layer); },
      removeLayer: function (layer) {
        const at = layers.indexOf(layer);
        if (at >= 0) { layers.splice(at, 1); }
      },
      eachLayer: function (visit) { layers.slice().forEach(visit); }
    };
    page.answered = true;
    page.scope = 'here';
    page.wired = true;
    global.document = {
      getElementById: function (id) {
        if (id === 'lookup-hint') { return hint; }
        if (id === 'lookup-error') { return error; }
        return null;
      }
    };
    global.L = {
      circleMarker: function (at, style) {
        const marker = {
          at: at, style: style, popup: '', options: null, handlers: {},
          bindPopup: function (html, options) {
            marker.popup = html;
            marker.options = options;
            return marker;
          },
          on: function (name, visit) { marker.handlers[name] = visit; },
          openPopup: function () {
            if (marker.handlers.popupopen) { marker.handlers.popupopen(); }
          },
          closePopup: function () {
            if (marker.handlers.popupclose) { marker.handlers.popupclose(); }
          },
          getPopup: function () {
            return { getElement: function () { return null; } };
          }
        };
        return marker;
      }
    };
    let asked = null;
    lookupPoint = function (lat, lng) { asked = [lat, lng]; };

    markPending(45.5, -73.6);
    const held = page.pending;
    const marked = { layers: layers.length, at: held && held.marker.at,
                     style: held && held.marker.style,
                     popup: held && held.marker.popup,
                     hint: hint.textContent, asked: asked };
    usePending();
    const used = { layers: layers.length, pending: page.pending, asked: asked,
                   hint: hint.textContent };

    asked = null;
    markPending(45.51, -73.61);
    const cancelMarker = page.pending.marker;
    cancelMarker.handlers.popupclose();
    const cancelled = { layers: layers.length, pending: page.pending,
                        hint: hint.textContent };

    error.hidden = true;
    error.textContent = '';
    refusePoint(45.2, -73.8, 'That spot is outside.');
    const refused = { layers: layers.length, pending: !!page.pending,
                      style: page.pending && page.pending.marker.style,
                      error: error.textContent, hidden: error.hidden,
                      hint: hint.textContent };
    clearPending();

    lookupPoint = realLookupPoint;
    page.pickGroup = realGroup;
    page.pending = realPending;
    page.answered = realAnswered;
    page.scope = realScope;
    page.wired = realWired;
    global.document = realDocument;
    global.L = realL;

    check('a second point is only moved after Use this point, and closing it keeps the answer',
      marked.layers === 1 && marked.at[0] === 45.5 && marked.at[1] === -73.6
      && marked.style === LOOKUP_PENDING && /Use this point/.test(marked.popup)
      && marked.hint === HINT_CONFIRM && marked.asked === null
      && used.layers === 0 && used.pending === null && used.asked[0] === 45.5
      && used.asked[1] === -73.6 && used.hint === HINT_SECOND
      && cancelled.layers === 0 && cancelled.pending === null
      && cancelled.hint === HINT_SECOND,
      JSON.stringify([marked, used, cancelled]));

    check('an outside point writes a reason and keeps the answer on the map',
      refused.layers === 1 && refused.pending === true
      && refused.style === LOOKUP_REFUSED
      && refused.error.indexOf('That spot is outside.') >= 0
      && refused.error.indexOf('still shows the last answer') >= 0
      && refused.hidden === false && refused.hint === HINT_REFUSED,
      JSON.stringify(refused));
  })();

  check('a refused click has a visible reason, and its mark sits above the grey mask',
    /<p class='error' id='lookup-error' role='alert' hidden>/.test(markup)
    && /#lookup \.error\s*\{[^}]*color:\s*var\(--danger\)/.test(style)
    && /\.pick-popup \.pick-go\s*\{/.test(style)
    && /body\.pick-live\.scope-here #map\.leaflet-container\s*\{\s*cursor:\s*crosshair;/.test(style)
    && /page\.pickGroup = L\.layerGroup\(\)\.addTo\(map\)/.test(appSource)
    && /if \(page\.pickGroup\) \{[\s\S]{0,180}?bringToFront/.test(appSource)
    && /function refusePoint/.test(appSource)
    && /setError\(said\)/.test(appSource),
    'error tag ' + (/id='lookup-error'/.test(markup) ? 'present' : 'missing') +
    ', reason ' + (/function refusePoint/.test(appSource) ? 'written' : 'missing'));

  page.mask = realMask;
  page.lookupGroup = realLookupGroup;
  page.pickGroup = realPickGroup;
  page.walkGroup = realWalkGroup;

  (function () {
    const pressed = { value: null,
      setAttribute: function (name, value) {
        if (name === 'aria-pressed') { pressed.value = value; }
      } };
    const hint = { textContent: '' };
    const classes = {};
    const realDocument = global.document;
    global.document = {
      body: { classList: {
        toggle: function (name, want) { classes[name] = want; },
        contains: function (name) { return classes[name] === true; }
      } },
      getElementById: function (id) {
        if (id === 'lookup-arm') { return pressed; }
        if (id === 'lookup-hint') { return hint; }
        return null;
      }
    };
    armOff();                                  // already down: nothing written
    const rested = hint.textContent;
    armOn();
    const up = { page: page.arming, button: pressed.value,
                 ring: classes.arming === true, hint: hint.textContent };
    armOff();
    const down = { page: page.arming, button: pressed.value,
                   ring: classes.arming === true, hint: hint.textContent };
    global.document = realDocument;
    check('arming the map shows on its button, round its edge and in the line under ' +
      'the button, and disarming puts all three back',
      rested === '' && up.page === true && up.button === 'true' && up.ring === true
      && up.hint === HINT_ARMED && down.page === false && down.button === 'false'
      && down.ring === false && down.hint === HINT_RESTING,
      'armed ' + JSON.stringify(up) + ', down ' + JSON.stringify(down));
  })();

  const hintTag = (markup.match(/<p[^>]*id='lookup-hint'[^>]*>/) || [])[0] || '';
  const hintInMarkup = (markup.match(/id='lookup-hint'[^>]*>([\s\S]*?)<\/p>/) || [])[1];
  const collapsed = String(hintInMarkup || '').replace(/\s+/g, ' ').trim();
  check('the line under the button starts empty, and is a live region that is not hidden',
    collapsed === HINT_RESTING && HINT_RESTING === ''
    && /aria-live='polite'/.test(hintTag) && !/\shidden(\s|>)/.test(hintTag)
    && HINT_ARMED !== HINT_RESTING,
    JSON.stringify(collapsed) + ' in the markup, and the tag reads ' +
      JSON.stringify(hintTag));

  const inside = formatWalk(59);
  check('a walk inside a minute is said as a bound, and escaped where it is printed',
    inside === '< 1 min' && formatWalk(0) === '< 1 min' && formatWalk(60) === '1 min'
    && escapeHtml(inside) === '&lt; 1 min',
    JSON.stringify(inside) + ', ' + JSON.stringify(formatWalk(60)) + ', ' +
    escapeHtml(inside));

  const pale = [shadeColour('park', WALK_SHADES - 1), shadeColour('metro', WALK_SHADES - 1)];
  const dark = [shadeColour('park', 0), shadeColour('metro', 0)];
  check('a count on the key is white on the dark end of a ramp and ink on the pale end',
    pale.every(function (colour) { return inkOn(colour) === '#14181D'; })
    && dark.every(function (colour) { return inkOn(colour) === '#FFFFFF'; }),
    pale.map(function (colour) { return colour + ' ' + inkOn(colour); }).join(', ') +
    '; ' + dark.map(function (colour) { return colour + ' ' + inkOn(colour); }).join(', '));

  (function () {
    const realDocument = global.document;
    const box = { innerHTML: '' };
    global.document = { getElementById: function () { return box; } };
    const asked = walk.asked;
    const at = function (band) {
      return { family: 'park', minutes: 15,
               layer: { kind: 'city', band: band, within: {} } };
    };

    walk.asked = {};
    drawLegend(newCounts(), []);
    const empty = box.innerHTML;

    walk.asked = { park: at('any') };
    drawLegend(newCounts(), ['park']);
    const wide = box.innerHTML;

    walk.asked = { park: at('10up') };
    drawLegend(newCounts(), ['park']);
    const sized = box.innerHTML;

    walk.asked = { park: at('10up'),
                   metro: { family: 'metro', minutes: 15,
                            layer: { kind: 'any', within: {} } } };
    drawLegend(newCounts(), ['park', 'metro']);
    const both = box.innerHTML;

    walk.asked = asked;
    global.document = realDocument;

    const marks = (empty.match(/<li>/g) || []).length;
    check('the key says what the four marks on the map are, before any question is asked',
      marks === 4 && empty.indexOf('What the map draws') >= 0
      && empty.indexOf('Green space, as the city drew it') >= 0
      && empty.indexOf('Metro station') >= 0 && empty.indexOf('Metro entrance') >= 0
      && empty.indexOf('Street corner, coloured by its walk') >= 0,
      marks + ' marks named');

    check('the key names the two units the map measures in: minutes and streets',
      empty.indexOf('walking minutes') >= 0
      && empty.indexOf('number of streets that meet at the corner') >= 0);

    const marked = function (html) { return (html.match(/data-asked/g) || []).length; };
    check('the band at the edge of the key is marked as the time that was asked for',
      marked(empty) === 0 && marked(wide) === 1 && marked(both) === 2,
      marked(empty) + ' marked with nothing asked, ' + marked(wide) + ' with one, ' +
      marked(both) + ' with two');

    check('a question about a size band explains hectares, and no other question does',
      sized.indexOf('one hectare is 100 m by 100 m') >= 0
      && wide.indexOf('one hectare') < 0
      && empty.indexOf('one hectare') < 0);
  })();

  const menus = [['park-minutes', minuteChoices(dots)],
                 ['park-kind', dots.kinds],
                 ['park-band', dots.bands],
                 ['metro-minutes', minuteChoices(dots)],
                 ['metro-kind', dots.metro_kinds]];
  const mismatched = [];
  menus.forEach(function (menu) {
    const id = menu[0];
    const block = markup.match(
      new RegExp('<select id=\'' + id + '\'[\\s\\S]*?</select>')) || [''];
    const said = [];
    const option = /<option value='([^']*)'>([^<]*)<\/option>/g;
    let found = option.exec(block[0]);
    while (found) {
      said.push({ key: found[1], label: found[2] });
      found = option.exec(block[0]);
    }
    if (said.length !== menu[1].length) {
      mismatched.push(id + ' says ' + said.length + ' choices');
      return;
    }
    said.forEach(function (choice, at) {
      if (choice.key !== menu[1][at].key || choice.label !== menu[1][at].label) {
        mismatched.push(id + ' "' + choice.label + '" against "' +
          menu[1][at].label + '"');
      }
    });
  });
  check('the menus in the markup say what the page writes into them',
    mismatched.length === 0, mismatched.join('; '));

  console.log(failures
    ? failures + ' of ' + checked + ' checks failed'
    : 'all ' + checked + ' checks passed');
  process.exitCode = failures ? 1 : 0;
}

if (typeof document === 'undefined') {
  checkWithoutBrowser();
} else {
  start();
}


