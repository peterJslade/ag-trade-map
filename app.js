// Canada agri-food trade map: prototype.
// Data: site/data/trade/<flow>/<group>.parquet (built by pipeline/build_trade.py).
import * as maplibregl from './vendor/maplibre-gl/maplibre-gl.mjs';
import { parquetReadObjects } from './vendor/hyparquet/src/index.js';
import { decompress as zstd } from './vendor/fzstd/index.mjs';
const compressors = { ZSTD: (input, outputLength) => zstd(input, new Uint8Array(outputLength)) };

const $ = (id) => document.getElementById(id);
const RAMP = ['#b6d5f8', '#84b9f3', '#519ced', '#257de0', '#1b64be', '#0f4a96']; // sequential blue, light -> dark
const EMPTY = '#dcdfe3';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const UNIT_NAMES = { TNE: ['Tonnes', '$ per tonne'], NMB: ['Number', '$ each'], LTR: ['Litres', '$ per litre'],
  LPA: ['Litres of pure alcohol', '$ per litre'], DZN: ['Dozens', '$ per dozen'], MIL: ['Thousands', '$ per thousand'] };

const state = { hs6: '', allEvents: false, measure: 'value', flow: 'exp', group: null, commodity: 'all', from: null, to: null, province: 'all', partner: null };
const meta = {};
const cache = new Map();

// ---------- formatting ----------
function money(v) {
  if (v >= 1e9) return `$${(v / 1e9).toFixed(v >= 1e10 ? 1 : 2)} billion`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(v >= 1e8 ? 0 : 1)} million`;
  if (v >= 1e3) return `$${Math.round(v / 1e3).toLocaleString('en-CA')} thousand`;
  return `$${Math.round(v).toLocaleString('en-CA')}`;
}
function moneyShort(v) {
  if (v >= 1e9) return `$${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(v >= 1e8 ? 0 : 1)}M`;
  if (v >= 1e3) return `$${Math.round(v / 1e3)}K`;
  return `$${Math.round(v)}`;
}
const num = (v) => (v >= 100 ? Math.round(v).toLocaleString('en-CA') : v.toLocaleString('en-CA', { maximumFractionDigits: 1 }));
const ymLabel = (ym) => `${MONTHS[(ym % 100) - 1]} ${Math.floor(ym / 100)}`;

// ---------- data ----------
async function loadJSON(path) { const r = await fetch(path); if (!r.ok) throw new Error(path); return r.json(); }

async function loadData(flow, slug, commodity) {
  const key = state.hs6 ? `${flow}/hs6/${state.hs6}` : `${flow}/${slug}/${commodity === 'all' ? '_all' : commodity}`;
  if (!cache.has(key)) {
    cache.set(key, (async () => {
      const buf = await (await fetch(`data/trade/${key}.parquet`)).arrayBuffer();
      return parquetReadObjects({ file: buf, compressors, columns: ['ym', 'partner', 'province', 'unit', 'value', 'value_q', 'qty'] });
    })());
  }
  return cache.get(key);
}

function selectRows(rows, { usePartner = true, useRange = true, useProvince = true } = {}) {
  const lo = state.from * 100 + 1, hi = state.to * 100 + 12;
  return rows.filter((r) => (!useRange || (r.ym >= lo && r.ym <= hi))
    && (!useProvince || state.province === 'all' || r.province === state.province)
    && (!usePartner || !state.partner || r.partner === state.partner));
}

// ---------- controls ----------
function fillSelect(sel, options, value) {
  sel.innerHTML = '';
  for (const [v, label] of options) {
    const o = document.createElement('option'); o.value = v; o.textContent = label; sel.appendChild(o);
  }
  if (value != null && options.some(([v]) => String(v) === String(value))) sel.value = value;
}

function groupObj() { return meta.groups.find((g) => g.slug === state.group); }

function setupControls() {
  fillSelect($('group'), meta.groups.map((g) => [g.slug, g.group]), state.group);
  fillCommodity();
  const years = [];
  for (let y = meta.firstYear; y <= meta.lastYear; y++) years.push([y, y === meta.lastYear && meta.lastMonth < 12 ? `${y} (to ${MONTHS[meta.lastMonth - 1]})` : String(y)]);
  fillSelect($('from'), years, state.from);
  fillSelect($('to'), years, state.to);
  fillSelect($('province'), [['all', 'All of Canada'], ...meta.provinces.map((p) => [p.code, p.name])], state.province);

  document.querySelectorAll('input[name=flow]').forEach((el) => el.addEventListener('change', () => { state.flow = el.value; state.partner = null; update(); }));
  $('group').addEventListener('change', () => { state.group = $('group').value; state.commodity = 'all'; state.hs6 = ''; state.partner = null; fillCommodity(); update(); });
  $('commodity').addEventListener('change', () => { state.commodity = $('commodity').value; state.hs6 = ''; update(); });
  $('hs6').addEventListener('change', () => { state.hs6 = $('hs6').value; update(); });
  $('search').addEventListener('change', onSearch);
  $('search').addEventListener('focus', () => loadHs6(), { once: true });
  $('from').addEventListener('change', () => { state.from = +$('from').value; if (state.to < state.from) { state.to = state.from; $('to').value = state.to; } update(); });
  $('to').addEventListener('change', () => { state.to = +$('to').value; if (state.from > state.to) { state.from = state.to; $('from').value = state.from; } update(); });
  $('province').addEventListener('change', () => { state.province = $('province').value; update(); });
  $('clear-partner').addEventListener('click', () => { state.partner = null; update(); });
  $('info-btn').addEventListener('click', () => $('info').showModal());
  $('play-btn').addEventListener('click', playRange);
  $('download').addEventListener('click', downloadCSV);
  $('all-events').addEventListener('change', () => { state.allEvents = $('all-events').checked; update(); });
  document.querySelectorAll('input[name=measure]').forEach((el) => el.addEventListener('change', () => { state.measure = el.value; update(); }));
}

function fillCommodity() {
  const g = groupObj();
  fillSelect($('commodity'), [['all', `All ${g.group.toLowerCase()}`], ...g.commodities.map((c) => [c.id, c.label])], state.commodity);
}

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (p.get('flow')) state.flow = p.get('flow');
  if (p.get('group') && meta.groups.some((g) => g.slug === p.get('group'))) state.group = p.get('group');
  if (p.get('commodity')) state.commodity = p.get('commodity');
  if (p.get('from')) state.from = +p.get('from');
  if (p.get('to')) state.to = +p.get('to');
  if (p.get('province')) state.province = p.get('province');
  if (p.get('partner')) state.partner = p.get('partner');
  if (/^\d{6}$/.test(p.get('hs6') || '')) state.hs6 = p.get('hs6');
}
function writeHash() {
  const p = new URLSearchParams({ flow: state.flow, group: state.group, commodity: state.commodity, from: state.from, to: state.to, province: state.province });
  if (state.partner) p.set('partner', state.partner);
  if (state.hs6) p.set('hs6', state.hs6);
  history.replaceState(null, '', '#' + p.toString());
}

// ---------- map ----------
let map;
function initMap() {
  map = new maplibregl.Map({
    container: 'map',
    style: { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#eef2f6' } }] },
    center: [-30, 35], zoom: 1.1, minZoom: 0.6, maxZoom: 6, renderWorldCopies: false,
    attributionControl: { compact: true, customAttribution: 'Shapes: Natural Earth' },
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.fitBounds([[-168, -50], [178, 72]], { padding: 10, animate: false });
  return new Promise((res) => map.on('load', () => {
    map.addSource('countries', { type: 'geojson', data: meta.countriesGeo, promoteId: 'iso2' });
    map.addSource('provinces', { type: 'geojson', data: meta.provincesGeo, promoteId: 'code' });
    map.addLayer({ id: 'countries-fill', type: 'fill', source: 'countries', paint: {
      'fill-color': ['coalesce', ['feature-state', 'color'], EMPTY] } });
    map.addLayer({ id: 'countries-line', type: 'line', source: 'countries', paint: {
      'line-color': ['case', ['boolean', ['feature-state', 'selected'], false], '#191919', '#ffffff'],
      'line-width': ['case', ['boolean', ['feature-state', 'selected'], false], 2, 0.5] } });
    map.addLayer({ id: 'provinces-fill', type: 'fill', source: 'provinces', paint: {
      'fill-color': ['coalesce', ['feature-state', 'color'], '#f0e9df'] } });
    map.addLayer({ id: 'provinces-line', type: 'line', source: 'provinces', paint: {
      'line-color': ['case', ['boolean', ['feature-state', 'selected'], false], '#191919', '#a89b8a'],
      'line-width': ['case', ['boolean', ['feature-state', 'selected'], false], 2, 0.6] } });

    const tip = $('tip');
    const showTip = (e, html) => { tip.innerHTML = html; tip.hidden = false; tip.style.left = `${e.originalEvent.clientX + 12}px`; tip.style.top = `${e.originalEvent.clientY + 12}px`; };
    map.on('mousemove', 'countries-fill', (e) => {
      const f = e.features[0]; const d = view.byPartner.get(f.properties.iso2);
      map.getCanvas().style.cursor = 'pointer';
      showTip(e, `<strong>${countryName(f.properties.iso2, f.properties.name)}</strong><br>${d ? money(d.value) + ` (${pct(d.value / view.total)})` : 'No trade recorded'}`);
    });
    map.on('mousemove', 'provinces-fill', (e) => {
      const f = e.features[0]; const v = view.byProvince.get(f.properties.code) || 0;
      map.getCanvas().style.cursor = 'pointer';
      showTip(e, `<strong>${f.properties.name}</strong><br>${v ? money(v) : 'No trade recorded'}<br><span style="opacity:.8">Click to ${state.province === f.properties.code ? 'show all of Canada' : 'show this province only'}</span>`);
    });
    for (const l of ['countries-fill', 'provinces-fill']) map.on('mouseleave', l, () => { tip.hidden = true; map.getCanvas().style.cursor = ''; });
    map.on('click', 'countries-fill', (e) => { const c = e.features[0].properties.iso2; state.partner = state.partner === c ? null : c; update(); });
    map.on('click', 'provinces-fill', (e) => {
      const c = e.features[0].properties.code; state.province = state.province === c ? 'all' : c; $('province').value = state.province; update();
    });
    res();
  }));
}

const pct = (x) => (x >= 0.995 ? '100%' : x < 0.001 ? '<0.1%' : `${(100 * x).toFixed(x < 0.1 ? 1 : 0)}%`);
const NAME_OVERRIDES = { CA: 'Canada (Canadian goods returned)' };
function countryName(code, fallback) { return NAME_OVERRIDES[code] || meta.countryNames.get(code) || fallback || code; }

function classBreaks(values) {
  // Log-spaced classes from the largest partner down three orders of magnitude.
  const max = Math.max(...values, 1);
  const top = Math.log10(max), bottom = top - 3;
  const step = (top - bottom) / RAMP.length;
  return RAMP.map((_, i) => 10 ** (bottom + step * i)); // lower bound of each class
}
function colorFor(v, breaks) {
  let k = 0; for (let i = 0; i < breaks.length; i++) if (v >= breaks[i]) k = i; return RAMP[k];
}

let prevCountryState = new Set(), prevProvState = new Set();
function paintMap(fixedBreaks = null, v = view) {
  for (const id of prevCountryState) map.removeFeatureState({ source: 'countries', id });
  for (const id of prevProvState) map.removeFeatureState({ source: 'provinces', id });
  prevCountryState = new Set(); prevProvState = new Set();
  const breaks = fixedBreaks || classBreaks([...v.byPartner.values()].map((d) => d.value));
  for (const [code, d] of v.byPartner) {
    map.setFeatureState({ source: 'countries', id: code }, { color: colorFor(d.value, breaks), selected: code === state.partner });
    prevCountryState.add(code);
  }
  if (state.partner && !v.byPartner.has(state.partner)) { map.setFeatureState({ source: 'countries', id: state.partner }, { selected: true }); prevCountryState.add(state.partner); }
  // provinces: shaded on their own scale (orange-free: a light-to-dark warm grey keeps them apart from partners)
  const pv = [...v.byProvince.values()]; const pmax = fixedBreaks ? v.provMax : Math.max(...pv, 1);
  const PROV = ['#f0e9df', '#e2d3bf', '#cdb596', '#b0916a', '#8a6c47'];
  for (const p of meta.provinces) {
    const pval = v.byProvince.get(p.code) || 0;
    const k = pval <= 0 ? 0 : Math.min(PROV.length - 1, 1 + Math.floor((PROV.length - 1) * Math.sqrt(Math.min(1, pval / pmax)) - 1e-9));
    map.setFeatureState({ source: 'provinces', id: p.code }, { color: PROV[k], selected: p.code === state.province });
    prevProvState.add(p.code);
  }
  // legend
  const word = state.flow === 'exp' ? 'Exports to' : 'Imports from';
  const rows = RAMP.map((c, i) => [c, i === RAMP.length - 1 ? `${moneyShort(breaks[i])} or more`
    : i === 0 ? `less than ${moneyShort(breaks[1])}` : `${moneyShort(breaks[i])} to ${moneyShort(breaks[i + 1])}`]).reverse();
  rows.push([EMPTY, 'none recorded']);
  $('legend').innerHTML = `<div class="ttl">${word} each country${fixedBreaks ? ', per month' : ''}</div>` + rows.map(([c, t]) => `<div class="row"><span class="sw" style="background:${c}"></span>${t}</div>`).join('')
    + `<div class="row" style="margin-top:.3rem"><span class="sw" style="background:#cdb596"></span>Canada: darker = larger share by province</div>`;
}

// ---------- chart ----------
let chartGeom = null;
function relevantEvents() {
  if (!meta.events) return [];
  const g = groupObj(); const ids = state.commodity === 'all' ? g.commodities.map((c) => c.id) : [state.commodity];
  return meta.events.filter((e) => (e.flow === state.flow || e.flow === 'both')
    && (e.commodities.some((c) => ids.includes(c)) || (state.allEvents && e.commodities.includes('all')))
    && (!state.partner || e.partners.includes('all') || e.partners.includes(state.partner))
    && e.start_ym >= meta.firstYear * 100 + 1 && e.start_ym <= meta.lastYm);
}
function drawChart(series, fmt = money, fmtShort = moneyShort) {
  const el = $('chart');
  const W = el.clientWidth || 400, H = el.clientHeight || 170, m = { l: 44, r: 8, t: 8, b: 20 };
  const months = [];
  for (let y = meta.firstYear; y <= meta.lastYear; y++) for (let k = 1; k <= 12; k++) { const ym = y * 100 + k; if (ym <= meta.lastYm) months.push(ym); }
  const vals = months.map((ym) => (series.has(ym) ? series.get(ym) : (fmt === money ? 0 : null)));
  const max = Math.max(...vals.filter((v) => v != null), 1e-9);
  const x = (i) => m.l + (i / (months.length - 1)) * (W - m.l - m.r);
  const y = (v) => H - m.b - (v / max) * (H - m.t - m.b);
  const lo = months.indexOf(state.from * 100 + 1), hiIdx = months.findLastIndex((ym) => ym <= state.to * 100 + 12);
  const path = vals.map((v, i) => (v == null ? '' : `${i && vals[i - 1] != null ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)).join('');
  const ticks = [0, max / 2, max];
  const yearTicks = []; const span = meta.lastYear - meta.firstYear; const every = span > 30 ? 10 : span > 12 ? 5 : 2;
  for (let yy = Math.ceil(meta.firstYear / every) * every; yy <= meta.lastYear; yy += every) yearTicks.push(yy);
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Monthly value of trade, ${ymLabel(months[0])} to ${ymLabel(months.at(-1))}">
    <rect x="${x(Math.max(lo, 0))}" y="${m.t}" width="${Math.max(2, x(hiIdx) - x(Math.max(lo, 0)))}" height="${H - m.t - m.b}" fill="#eef4fc"/>
    <g class="grid">${ticks.map((t) => `<line x1="${m.l}" x2="${W - m.r}" y1="${y(t)}" y2="${y(t)}"/>`).join('')}</g>
    <g class="axis">${ticks.map((t) => `<text x="${m.l - 6}" y="${y(t) + 3}" text-anchor="end">${fmtShort(t)}</text>`).join('')}
      ${yearTicks.map((yy) => { const i = months.indexOf(yy * 100 + 1); return i < 0 ? '' : `<text x="${x(i)}" y="${H - 5}" text-anchor="middle">${yy}</text>`; }).join('')}</g>
    <g class="events">${relevantEvents().map((e, n) => { const i = months.indexOf(e.start_ym); if (i < 0) return '';
      return `<line x1="${x(i)}" x2="${x(i)}" y1="${m.t + 10}" y2="${H - m.b}" stroke="#5c5c5c" stroke-width="1" stroke-dasharray="2 2"/>`
        + `<circle cx="${x(i)}" cy="${m.t + 5}" r="7" fill="#fff" stroke="#5c5c5c"/><text x="${x(i)}" y="${m.t + 8.5}" text-anchor="middle" font-size="9" fill="#191919">${n + 1}</text>`; }).join('')}</g>
    <path d="${path}" fill="none" stroke="${'#257de0'}" stroke-width="1.5" stroke-linejoin="round"/>
    <line id="playhead" y1="${m.t}" y2="${H - m.b}" stroke="#c0392b" stroke-width="2" visibility="hidden"/>
    <line id="xh" y1="${m.t}" y2="${H - m.b}" stroke="#191919" stroke-width="1" visibility="hidden"/>
    <circle id="xd" r="4" fill="#257de0" stroke="#fff" stroke-width="2" visibility="hidden"/>
    <rect x="${m.l}" y="0" width="${W - m.l - m.r}" height="${H}" fill="transparent" id="hit"/>
  </svg>`;
  const svg = el.querySelector('svg'), tip = $('tip');
  chartGeom = { months, x, svg };
  svg.querySelector('#hit').addEventListener('mousemove', (e) => {
    const r = svg.getBoundingClientRect(); const px = (e.clientX - r.left) * (W / r.width);
    const i = Math.max(0, Math.min(months.length - 1, Math.round(((px - m.l) / (W - m.l - m.r)) * (months.length - 1))));
    for (const id of ['xh', 'xd']) svg.querySelector('#' + id).setAttribute('visibility', 'visible');
    svg.querySelector('#xh').setAttribute('x1', x(i)); svg.querySelector('#xh').setAttribute('x2', x(i));
    svg.querySelector('#xd').setAttribute('cx', x(i)); svg.querySelector('#xd').setAttribute('cy', y(vals[i] ?? 0));
    tip.innerHTML = `<strong>${ymLabel(months[i])}</strong><br>${vals[i] == null ? 'No quantity recorded' : fmt(vals[i])}`; tip.hidden = false;
    tip.style.left = `${e.clientX + 12}px`; tip.style.top = `${e.clientY + 12}px`;
  });
  svg.querySelector('#hit').addEventListener('mouseleave', () => { tip.hidden = true; for (const id of ['xh', 'xd']) svg.querySelector('#' + id).setAttribute('visibility', 'hidden'); });
}

// ---------- main update ----------
let view = { byPartner: new Map(), byProvince: new Map(), total: 0 };
let token = 0;
async function update() {
  stopPlay(false);
  if (state.hs6 && meta.hs6 && !meta.hs6[state.hs6]?.use[state.flow]) state.hs6 = ''; // code not traded in this direction
  fillDetail(); hsNote();
  if (meta.hs6) fillSearch();
  const my = ++token;
  writeHash();
  $('prov-label').textContent = state.flow === 'exp' ? 'Province (where it came from)' : 'Province (where it entered)';
  $('loading').hidden = false;
  const rows = await loadData(state.flow, state.group, state.commodity);
  if (my !== token) return;
  $('loading').hidden = true;

  // In range, all partners (for map and table)
  const sel = selectRows(rows, { usePartner: false });
  const byPartner = new Map(); const byProvince = new Map(); const units = new Map(); let total = 0;
  for (const r of sel) {
    total += r.value;
    let d = byPartner.get(r.partner); if (!d) byPartner.set(r.partner, d = { value: 0, q: {}, vq: {} });
    d.value += r.value;
    if (r.unit && r.qty != null) { d.q[r.unit] = (d.q[r.unit] || 0) + r.qty; d.vq[r.unit] = (d.vq[r.unit] || 0) + r.value_q; units.set(r.unit, (units.get(r.unit) || 0) + r.value); }
  }
  // provinces ignore the province filter so the map keeps showing all of them
  for (const r of selectRows(rows, { usePartner: true, useProvince: false })) byProvince.set(r.province, (byProvince.get(r.province) || 0) + r.value);
  view = { byPartner, byProvince, total, rows };

  // Main unit: the one carrying most of the value with a quantity; shown only if it covers most trade.
  const [mainUnit, unitValue] = [...units.entries()].sort((a, b) => b[1] - a[1])[0] || [null, 0];
  const qtyCover = total ? unitValue / total : 0;

  paintMap();
  // chart: full time line for the selection (+ partner), no range filter
  const monthly = new Map(); // ym -> {v, q, vq} (q and vq for the main unit only)
  for (const r of selectRows(rows, { useRange: false })) {
    let d = monthly.get(r.ym); if (!d) monthly.set(r.ym, d = { v: 0, q: 0, vq: 0 });
    d.v += r.value; if (r.unit === mainUnit && r.qty != null) { d.q += r.qty; d.vq += r.value_q; }
  }
  view.monthly = monthly; view.mainUnit = mainUnit;
  const canQty = mainUnit && qtyCover > 0.5;
  if (!canQty && state.measure !== 'value') state.measure = 'value';
  document.querySelectorAll('input[name=measure]').forEach((el) => { el.disabled = el.value !== 'value' && !canQty; el.checked = el.value === state.measure; });
  const [uName, uvName] = UNIT_NAMES[mainUnit] || [mainUnit || '', '$ per unit'];
  $('measure-qty-label').textContent = canQty ? uName : 'Quantity'; $('measure-uv-label').textContent = canQty ? uvName : 'Unit value';
  const series = new Map();
  for (const [ym, d] of monthly) {
    if (state.measure === 'value') series.set(ym, d.v);
    else if (state.measure === 'qty') series.set(ym, d.q);
    else if (d.q > 0) series.set(ym, d.vq / d.q);
  }
  const qFmt = (v) => `${num(v)} ${uName.toLowerCase()}`, qShort = (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(0)}K` : num(v));
  const uvFmt = (v) => `$${num(v)} ${uvName.replace('$ ', '')}`, uvShort = (v) => `$${v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : Math.round(v)}`;
  if (state.measure === 'value') drawChart(series); else if (state.measure === 'qty') drawChart(series, qFmt, qShort); else drawChart(series, uvFmt, uvShort);
  drawSeason(monthly);
  drawWorld();
  renderEvents();

  // headline
  const g = groupObj();
  const what = state.hs6 ? `HS ${fmtCode(state.hs6)}${meta.hs6?.[state.hs6] ? ` (${esc(meta.hs6[state.hs6].d.toLowerCase())})` : ''}`
    : state.commodity === 'all' ? g.group.toLowerCase() : g.commodities.find((c) => c.id === state.commodity)?.label.toLowerCase();
  const where = state.province === 'all' ? 'Canada' : meta.provinces.find((p) => p.code === state.province).name;
  const period = state.from === state.to ? `in ${state.from}` : `from ${state.from} to ${state.to}`;
  const partial = state.to === meta.lastYear && meta.lastMonth < 12 ? ` (${meta.lastYear} covers January to ${MONTHS[meta.lastMonth - 1]})` : '';
  const verb = state.flow === 'exp' ? 'exported' : 'imported';
  const pName = state.partner ? countryName(state.partner) : null;
  const pv = state.partner ? (byPartner.get(state.partner)?.value || 0) : total;
  $('headline').innerHTML = `${where} ${verb} <strong>${money(pv)}</strong> of ${what} ${state.partner ? (state.flow === 'exp' ? 'to ' : 'from ') + `<strong>${pName}</strong> ` : ''}${period}${partial}.`
    + (state.partner && total ? ` That is ${pct(pv / total)} of the total.` : '');
  $('chart-title').textContent = state.partner ? `Month by month: ${pName}` : 'Month by month';
  $('clear-partner').hidden = !state.partner;

  // table
  const showQty = mainUnit && qtyCover > 0.5;
  const [qh, uh] = UNIT_NAMES[mainUnit] || [mainUnit, '$ per unit'];
  $('qty-head').textContent = showQty ? qh : 'Quantity';
  $('uv-head').textContent = showQty ? uh : 'Unit value';
  const top = [...byPartner.entries()].sort((a, b) => b[1].value - a[1].value);
  const tb = $('partners').querySelector('tbody'); tb.innerHTML = '';
  for (const [code, d] of top.slice(0, 50)) {
    const tr = document.createElement('tr'); if (code === state.partner) tr.className = 'sel';
    const q = showQty ? d.q[mainUnit] : null, vq = showQty ? d.vq[mainUnit] : null;
    tr.innerHTML = `<td>${countryName(code)}</td><td class="num">${moneyShort(d.value)}</td><td class="num">${pct(d.value / total)}</td>`
      + `<td class="num">${q ? num(q) : '–'}</td><td class="num">${q && vq ? '$' + num(vq / q) : '–'}</td>`;
    tr.tabIndex = 0;
    const pick = () => { state.partner = state.partner === code ? null : code; update(); };
    tr.addEventListener('click', pick); tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(); });
    tb.appendChild(tr);
  }
  const notes = [];
  if (top.length >= 2 && total > 0) {
    const s1 = top[0][1].value / total, s3 = top.slice(0, 3).reduce((a, [, d]) => a + d.value, 0) / total;
    const hhi = Math.round(top.reduce((a, [, d]) => a + (100 * d.value / total) ** 2, 0));
    const who = state.flow === 'exp' ? 'buyers' : 'suppliers';
    $('concentration').innerHTML = `${top.length} countries. The largest, ${countryName(top[0][0])}, took ${pct(s1)}; the top three ${who} took ${pct(s3)}.`
      + ` <span class="note" title="Herfindahl-Hirschman index: the sum of squared market shares, from near 0 (spread out) to 10,000 (one country)">Concentration index: ${hhi.toLocaleString('en-CA')} of 10,000.</span>`;
  } else $('concentration').textContent = top.length === 1 ? `All of it with one country, ${countryName(top[0][0])}.` : '';
  if (top.length > 50) notes.push(`Showing the top 50 of ${top.length} countries.`);
  if (!showQty) notes.push('Quantities are left out because this selection mixes units or has no quantity recorded.');
  else if (qtyCover < 0.995) notes.push(`About ${pct(1 - qtyCover)} of the value has no ${qh.toLowerCase()} recorded; unit values use only the part that does.`);
  $('table-note').textContent = notes.join(' ');
  view.top = top; view.showQty = showQty; view.qh = qh; view.uh = uh;
}




// ---------- Canada's share of world exports (CEPII BACI) ----------
function drawWorld() {
  const el = $('world');
  if (state.flow !== 'exp' || !meta.world || state.hs6) { el.hidden = true; return; }
  let key = state.commodity === 'all' ? `group:${state.group}` : state.commodity;
  let d = meta.world[key], note = '';
  if (d && d.alias) { note = d.note; d = meta.world[d.alias]; }
  if (!d || !d.years) { el.hidden = true; return; }
  el.hidden = false;
  const n = d.years.length, last = d.share_value[n - 1], rank = d.rank[n - 1];
  const ord = (k) => (k === 1 ? '' : k + ((k % 100 >= 11 && k % 100 <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[k % 10] || 'th')) + ' ');
  // rank 1 reads "the largest exporter"; others "the 2nd largest exporter
  const W = 150, H = 34, max = Math.max(...d.share_value, 0.01);
  const pts = d.share_value.map((v, i) => `${(i / (n - 1) * W).toFixed(1)},${(H - 2 - v / max * (H - 4)).toFixed(1)}`).join(' ');
  const what = note ? 'wheat of all kinds, durum included'
    : state.commodity === 'all' ? groupObj().group.toLowerCase() : groupObj().commodities.find((c) => c.id === state.commodity)?.label.toLowerCase();
  el.innerHTML = `<div class="world-text">In ${d.years[n - 1]}, Canada supplied <strong>${pct(last)}</strong> of the world's exports of ${what} by value${rank ? `, the ${ord(rank)}largest exporter` : ''}.`
    + ` <span class="note">Largest: ${d.top_latest.slice(0, 3).map(([c, s]) => `${c} ${pct(s)}`).join(', ')}.${note ? ' ' + note : ''} Source: CEPII BACI.</span></div>`
    + `<svg class="spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="Canada's share of world exports, ${d.years[0]} to ${d.years[n - 1]}: from ${pct(d.share_value[0])} to ${pct(last)}">`
    + `<polyline points="${pts}" fill="none" stroke="#257de0" stroke-width="1.5"/><text x="0" y="${H}" font-size="8" fill="#5c5c5c">${d.years[0]}</text>`
    + `<text x="${W}" y="${H}" font-size="8" fill="#5c5c5c" text-anchor="end">${d.years[n - 1]}</text></svg>`;
}

// ---------- seasonality ----------
function drawSeason(monthly) {
  // Average share of each calendar month in the chosen years (full years only).
  const sums = Array(12).fill(0); let years = 0;
  for (let y = state.from; y <= state.to; y++) {
    if (y * 100 + 12 > meta.lastYm) continue;
    const vals = []; for (let k = 1; k <= 12; k++) vals.push(monthly.get(y * 100 + k)?.v || 0);
    const t = vals.reduce((a, b) => a + b, 0); if (t <= 0) continue;
    vals.forEach((v, k) => { sums[k] += v / t; }); years++;
  }
  const el = $('season');
  if (!years) { el.innerHTML = '<p class="note">Pick at least one full year to see the typical pattern.</p>'; return; }
  const sh = sums.map((v) => v / years), W = el.clientWidth || 360, H = 90, m = { l: 4, r: 4, t: 14, b: 16 };
  const bw = (W - m.l - m.r) / 12, max = Math.max(...sh, 1 / 12);
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Average share of the year's trade by month">
    <line x1="${m.l}" x2="${W - m.r}" y1="${H - m.b - (1 / 12 / max) * (H - m.t - m.b)}" y2="${H - m.b - (1 / 12 / max) * (H - m.t - m.b)}" stroke="#5c5c5c" stroke-dasharray="3 3"/>
    ${sh.map((v, k) => { const h = (v / max) * (H - m.t - m.b); return `<rect x="${m.l + k * bw + 1}" y="${H - m.b - h}" width="${bw - 2}" height="${h}" rx="2" fill="#257de0"><title>${MONTHS[k]}: ${pct(v)} of the year on average</title></rect>
      <text x="${m.l + k * bw + bw / 2}" y="${H - 4}" text-anchor="middle" font-size="9" fill="#5c5c5c">${MONTHS[k][0]}</text>`; }).join('')}
  </svg>`;
  $('season-note').textContent = `Average over ${years} full year${years > 1 ? 's' : ''}. The dashed line is an even spread (1/12 a month).`;
}

// ---------- download ----------
function downloadCSV() {
  const g = groupObj();
  const what = state.hs6 ? `HS ${fmtCode(state.hs6)} ${meta.hs6?.[state.hs6]?.d || ''}` : state.commodity === 'all' ? `All ${g.group.toLowerCase()}` : g.commodities.find((c) => c.id === state.commodity)?.label;
  const where = state.province === 'all' ? 'Canada' : meta.provinces.find((p) => p.code === state.province).name;
  const q = (t) => `"${String(t).replace(/"/g, '""')}"`;
  const lines = [
    `# ${state.flow === 'exp' ? 'Domestic exports' : 'Imports'}; ${what}; ${where}; ${state.from}-${state.to}; values in Canadian dollars`,
    `# ${meta.notes.source}`,
    '',
    ['country_code', 'country', 'value_cad', 'share', view.showQty ? `quantity_${view.qh.toLowerCase().replace(/ /g, '_')}` : 'quantity', 'value_with_quantity_cad'].join(','),
    ...view.top.map(([c, d]) => [c, q(countryName(c)), Math.round(d.value), (d.value / view.total).toFixed(5),
      view.showQty ? (d.q[view.mainUnit] != null ? +d.q[view.mainUnit].toFixed(3) : '') : '', view.showQty ? Math.round(d.vq[view.mainUnit] ?? 0) : ''].join(',')),
    '',
    `# Monthly totals${state.partner ? ' with ' + countryName(state.partner) : ''}, all years`,
    ['year_month', 'value_cad', view.showQty ? `quantity_${view.qh.toLowerCase().replace(/ /g, '_')}` : 'quantity'].join(','),
    ...[...view.monthly.entries()].sort((a, b) => a[0] - b[0]).map(([ym, d]) => [`${Math.floor(ym / 100)}-${String(ym % 100).padStart(2, '0')}`, Math.round(d.v), view.showQty ? +d.q.toFixed(3) : ''].join(',')),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = `canada-${state.flow}-${state.hs6 ? 'hs' + state.hs6 : state.commodity === 'all' ? state.group : state.commodity}-${state.province}-${state.from}-${state.to}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}


// ---------- HS6 detail ----------
const fmtCode = (c) => `${c.slice(0, 4)}.${c.slice(4)}`;
let hs6Promise = null;
function loadHs6() {
  if (!hs6Promise) hs6Promise = loadJSON('data/meta/hs6.json').then((d) => { meta.hs6 = d; fillSearch(); return d; });
  return hs6Promise;
}
function groupOfCommodity(id) { return meta.groups.find((g) => g.commodities.some((c) => c.id === id)); }
function fillSearch() {
  const opts = Object.entries(meta.hs6).filter(([, e]) => e.use[state.flow])
    .sort((a, b) => b[1].use[state.flow][2] - a[1].use[state.flow][2])
    .map(([c, e]) => `<option value="${fmtCode(c)} ${esc(e.d)}"></option>`);
  $('hs-list').innerHTML = opts.join('');
}
function fillDetail() {
  const sel = $('hs6');
  if (!meta.hs6) { sel.innerHTML = '<option value="">All codes</option>'; if (state.hs6) sel.innerHTML += `<option value="${state.hs6}" selected>${fmtCode(state.hs6)}</option>`; return; }
  const ids = state.commodity === 'all' ? groupObj().commodities.map((c) => c.id) : [state.commodity];
  const codes = Object.entries(meta.hs6).filter(([, e]) => e.use[state.flow] && e.c.some((c) => ids.includes(c)))
    .sort((a, b) => b[1].use[state.flow][2] - a[1].use[state.flow][2]);
  sel.innerHTML = `<option value="">All codes (${codes.length})</option>` + codes.map(([c, e]) => {
    const [a, b] = e.use[state.flow];
    const yrs = b < meta.lastYm || a > meta.firstYear * 100 + 1 ? ` (${Math.floor(a / 100)}–${b >= meta.lastYm ? 'now' : Math.floor(b / 100)})` : '';
    return `<option value="${c}">${fmtCode(c)} ${esc(e.d.length > 70 ? e.d.slice(0, 68) + '…' : e.d)}${yrs}</option>`;
  }).join('');
  sel.value = state.hs6 && codes.some(([c]) => c === state.hs6) ? state.hs6 : '';
}
function onSearch() {
  const m = $('search').value.match(/^(\d{4})\.(\d{2})\b/);
  if (!m || !meta.hs6) return;
  const code = m[1] + m[2], e = meta.hs6[code];
  if (!e || !e.c.length) return;
  const g = groupOfCommodity(e.c[0]);
  state.group = g.slug; state.commodity = e.c[0]; state.hs6 = code; state.partner = null;
  $('group').value = state.group; fillCommodity(); $('search').value = ''; $('search').blur();
  update();
}
function hsNote() {
  const el = $('hs-note');
  if (!state.hs6 || !meta.hs6?.[state.hs6]) { el.hidden = true; return; }
  const e = meta.hs6[state.hs6], [a, b] = e.use[state.flow] || [0, 0];
  const lo = state.from * 100 + 1, hi = state.to * 100 + 12, notes = [];
  const inRange = e.h.filter(([s, t]) => s <= hi && t >= lo);
  if (inRange.length > 1) notes.push(`The meaning of this code changed during these years: ${inRange.map(([s, t, d]) => `${Math.floor(s / 100)}–${t >= 999900 ? 'now' : Math.floor(t / 100)}: ${esc(d)}`).join('; ')}.`);
  if (a > lo || b < Math.min(hi, meta.lastYm)) notes.push(`Trade is recorded under this code from ${ymLabel(a)} to ${ymLabel(b)}; codes are revised every few years, so earlier or later trade may sit under another code.`);
  el.innerHTML = `<strong>HS ${fmtCode(state.hs6)}</strong>: ${esc(e.d)}. ${notes.join(' ')}`;
  el.hidden = false;
}

// ---------- events and time-lapse ----------
const play = { timer: null, frames: [], i: 0, event: null };
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function renderEvents() {
  const list = relevantEvents();
  const el = $('events');
  if (!list.length) { el.innerHTML = '<p class="note">No events listed for this selection yet.</p>'; return; }
  el.innerHTML = list.map((e, n) => `<li>
      <div class="ev-head"><span class="ev-num" aria-hidden="true">${n + 1}</span>
        <strong>${esc(e.title)}</strong> <span class="ev-date">${ymLabel(e.start_ym)}</span></div>
      <p>${esc(e.description)}</p>
      <div class="ev-foot"><button type="button" class="play-ev" data-id="${esc(e.id)}">▶ Play the months around it</button>
        <span class="note">Source: ${e.sources.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.publisher)}</a>`).join(', ')}</span></div>
    </li>`).join('');
  el.querySelectorAll('.play-ev').forEach((b) => b.addEventListener('click', () => playEvent(meta.events.find((e) => e.id === b.dataset.id))));
}

const addMonths = (ym, k) => { const t = Math.floor(ym / 100) * 12 + (ym % 100 - 1) + k; return Math.floor(t / 12) * 100 + (t % 12) + 1; };
function monthRange(a, b) { const out = []; for (let ym = a; ym <= b; ym = addMonths(ym, 1)) out.push(ym); return out; }

function monthView(rows, ym) {
  const byPartner = new Map(), byProvince = new Map(); let total = 0;
  for (const r of rows) {
    if (r.ym !== ym) continue;
    if (!state.partner || r.partner === state.partner) byProvince.set(r.province, (byProvince.get(r.province) || 0) + r.value);
    if (state.province !== 'all' && r.province !== state.province) continue;
    total += r.value;
    const d = byPartner.get(r.partner); if (d) d.value += r.value; else byPartner.set(r.partner, { value: r.value });
  }
  return { byPartner, byProvince, total };
}

function startPlay(frames, event = null) {
  stopPlay(false);
  const rows = view.rows;
  // Fixed scale for the whole run so colours compare across months.
  const views = frames.map((ym) => monthView(rows, ym));
  const maxPartner = Math.max(1, ...views.flatMap((v) => [...v.byPartner.values()].map((d) => d.value)));
  const breaks = classBreaks([maxPartner]);
  const provMax = Math.max(1, ...views.flatMap((v) => [...v.byProvince.values()]));
  Object.assign(play, { frames, views, breaks, provMax, i: 0, event });
  $('play-btn').textContent = '■ Stop'; $('play-btn').setAttribute('aria-pressed', 'true');
  const step = () => {
    if (play.i >= play.frames.length) { stopPlay(true); return; }
    showFrame(play.i++);
    play.timer = setTimeout(step, matchMedia('(prefers-reduced-motion: reduce)').matches ? 1400 : 800);
  };
  step();
}

function showFrame(i) {
  const ym = play.frames[i], v = play.views[i];
  v.provMax = play.provMax;
  paintMap(play.breaks, v);
  const g = groupObj();
  const what = state.commodity === 'all' ? g.group.toLowerCase() : g.commodities.find((c) => c.id === state.commodity)?.label.toLowerCase();
  const where = state.province === 'all' ? 'Canada' : meta.provinces.find((p) => p.code === state.province).name;
  const verb = state.flow === 'exp' ? 'exported' : 'imported';
  const pv = state.partner ? (v.byPartner.get(state.partner)?.value || 0) : v.total;
  const to = state.partner ? ` ${state.flow === 'exp' ? 'to' : 'from'} ${countryName(state.partner)}` : '';
  const e = play.event;
  const marker = e && ym === e.start_ym ? ` <span class="ev-flag">← ${esc(e.title)}</span>` : e && ym > e.start_ym ? ` <span class="note">(${monthsBetween(e.start_ym, ym)} after: ${esc(e.title)})</span>` : '';
  $('headline').innerHTML = `<strong>${ymLabel(ym)}</strong>: ${where} ${verb} <strong>${money(pv)}</strong> of ${what}${to}.${marker}`;
  if (chartGeom) {
    const k = chartGeom.months.indexOf(ym), ph = chartGeom.svg.querySelector('#playhead');
    if (k >= 0) { ph.setAttribute('x1', chartGeom.x(k)); ph.setAttribute('x2', chartGeom.x(k)); ph.setAttribute('visibility', 'visible'); }
  }
}
const monthsBetween = (a, b) => { const n = (Math.floor(b / 100) - Math.floor(a / 100)) * 12 + (b % 100) - (a % 100); return n === 1 ? '1 month' : `${n} months`; };

function stopPlay(restore) {
  if (play.timer) clearTimeout(play.timer);
  const was = play.timer !== null || play.frames.length; play.timer = null; play.frames = [];
  const b = $('play-btn'); if (b) { b.textContent = '▶ Play month by month'; b.setAttribute('aria-pressed', 'false'); }
  if (restore && was) update();
}

function playEvent(e) {
  // Window: 6 months before to 12 months after, within the data.
  const a = Math.max(addMonths(e.start_ym, -6), meta.firstYear * 100 + 1), b = Math.min(addMonths(e.start_ym, 12), meta.lastYm);
  state.from = Math.floor(a / 100); state.to = Math.floor(b / 100); $('from').value = state.from; $('to').value = state.to;
  update().then(() => { $('chart').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); startPlay(monthRange(a, b), e); });
}

function playRange() {
  if (play.timer) { stopPlay(true); return; }
  startPlay(monthRange(state.from * 100 + 1, Math.min(state.to * 100 + 12, meta.lastYm)));
}

// ---------- start ----------
async function main() {
  const [commodities, countries, provinces, notes, countriesGeo, provincesGeo, coverage, events, world] = await Promise.all([
    loadJSON('data/meta/commodities.json'), loadJSON('data/meta/countries.json'), loadJSON('data/meta/provinces.json'),
    loadJSON('data/meta/notes.json'), loadJSON('data/geo/countries.geojson'), loadJSON('data/geo/provinces.geojson'),
    loadJSON('data/meta/coverage.json'), loadJSON('data/meta/events.json').catch(() => []),
    loadJSON('data/world/share.json').catch(() => null)]);
  meta.events = events; meta.world = world;
  Object.assign(meta, { notes, groups: commodities, provinces, countriesGeo, provincesGeo,
    countryNames: new Map(countries.map((c) => [c.code, c.name])),
    firstYear: Math.floor(coverage.first_ym / 100), lastYear: Math.floor(coverage.last_ym / 100),
    lastMonth: coverage.last_ym % 100, lastYm: coverage.last_ym });
  state.group = commodities.find((g) => g.slug === 'oilseeds_and_oils') ? 'oilseeds_and_oils' : commodities[0].slug;
  state.commodity = 'canola_seed';
  state.to = meta.lastMonth === 12 ? meta.lastYear : meta.lastYear - 1; state.from = state.to;
  readHash();
  document.querySelector(`input[name=flow][value=${state.flow}]`).checked = true;
  setupControls();
  $('source').textContent = notes.source;
  $('info-body').innerHTML = ['exports', 'imports', 'values', 'quantities', 'scope'].map((k) => `<p>${notes[k]}</p>`).join('')
    + `<p>${notes.source}</p><p>Map shapes: Natural Earth (public domain). Country names follow Statistics Canada.</p>`;
  loadData(state.flow, state.group, state.commodity); // start the first data fetch alongside the map
  if (state.hs6) await loadHs6();
  await initMap();
  await update();
  loadHs6().then(() => { fillDetail(); hsNote(); });
  window.addEventListener('resize', () => update());
}
main().catch((e) => { console.error(e); $('headline').textContent = 'Something went wrong loading the data.'; });
