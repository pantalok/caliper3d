// 2D image mode: measure on a photo, scan or drawing.
// Calibrate either with a line of known length (flat, straight-on pictures) or with the
// four corners of a real rectangle (pictures taken at an angle: perspective is undone).

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
import { showBrief, download } from './brief.js';

const IMG_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i;
export const isImageName = (n) => IMG_EXT.test(n);
export const is2D = () => document.body.classList.contains('mode-2d');

const cv = $('#img'), ctx = cv.getContext('2d'), viewport = $('#viewport');
const AMBER = '#ffb224', LIVE = '#4cc9f0', PEN = '#ff5d73', WRITTEN = '#7ee081', INK = 'rgba(12,14,18,.9)';
const FONT = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

export const state = {
  img: null, name: '', items: [], rect: null, H: null,
  unit: 'mm', prec: 2, notes: '', key: '', tool: null, pending: [], sel: null,
  view: { x: 0, y: 0, k: 1 }, mouse: null, shift: false,
};
let seq = 0;
let W = 1, H = 1;

// ------------------------------------------------------------------ geometry
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const i2s = (p) => ({ x: p.x * state.view.k + state.view.x, y: p.y * state.view.k + state.view.y });
const s2i = (x, y) => ({ x: (x - state.view.x) / state.view.k, y: (y - state.view.y) / state.view.k });

/** Homography taking 4 source points to 4 destination points, as 8 numbers (h33 = 1). */
export function homography(src, dst) {
  const M = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i];
    M.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    M.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k < 9; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[8] / row[i]);
}
function computeH() {
  state.H = null;
  const r = state.rect;
  if (!r) return true;
  const s = Math.max(state.img.width, state.img.height);
  // the four corners must go round a convex outline
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = r.pts[i], b = r.pts[(i + 1) % 4], c = r.pts[(i + 2) % 4];
    const z = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (z === 0 || (sign && Math.sign(z) !== sign)) return false;
    sign = Math.sign(z);
  }
  state.H = homography(r.pts.map((p) => ({ x: p.x / s, y: p.y / s })), [{ x: 0, y: 0 }, { x: r.w, y: 0 }, { x: r.w, y: r.h }, { x: 0, y: r.h }]);
  return !!state.H;
}
/** Image point -> point on the real surface (before the unit factor). */
function map(p) {
  const h = state.H;
  if (!h) return p;
  const s = Math.max(state.img.width, state.img.height);
  const x = p.x / s, y = p.y / s, w = h[6] * x + h[7] * y + 1;
  return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
}
const rawLen = (it) => dist(map(it.a), map(it.b));
/** Real units per mapped unit, plus how well several references agree. */
function calibration() {
  const f = state.items.filter((it) => it.type === 'line' && it.ref > 0 && rawLen(it) > 0).map((it) => it.ref / rawLen(it));
  if (state.H) f.push(1);
  if (!f.length) return { factor: null, spread: 0, count: 0 };
  const mean = f.reduce((a, b) => a + b, 0) / f.length;
  return { factor: mean, spread: (Math.max(...f) - Math.min(...f)) / mean, count: f.length };
}
export function lengthOf(it) {
  const c = calibration();
  return rawLen(it) * (c.factor ?? 1);
}
function angleOf(it) {
  const a = map(it.a), b = map(it.b), c = map(it.c);
  const u = { x: a.x - b.x, y: a.y - b.y }, v = { x: c.x - b.x, y: c.y - b.y };
  return (Math.acos(Math.max(-1, Math.min(1, (u.x * v.x + u.y * v.y) / (Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y) || 1)))) * 180) / Math.PI;
}
const fmtLen = (v) => (calibration().factor === null ? `${v.toFixed(0)} px` : `${v.toFixed(state.prec)} ${state.unit}`);
function valueOf(it) {
  if (it.type === 'line') return (it.ref > 0 ? '= ' : '') + fmtLen(lengthOf(it));
  if (it.type === 'angle') return `${angleOf(it).toFixed(1)}°`;
  if (it.type === 'text' || it.type === 'dim') return it.text;
  return '';
}
const labelOf = (it) => (it.name ? `${it.name}: ${valueOf(it)}` : valueOf(it));
const KIND = { line: 'Measured line', dim: 'Written size', angle: 'Angle', text: 'Note', pen: 'Scribble' };
const kindOf = (it) => (it.type === 'line' && it.ref > 0 ? 'Known length' : KIND[it.type]);

// ------------------------------------------------------------------- drawing
function label(c, x, y, text, color, u) {
  c.font = `600 ${12 * u}px ${FONT}`;
  const w = c.measureText(text).width + 12 * u, h = 19 * u;
  c.fillStyle = INK;
  c.beginPath();
  c.roundRect(x - w / 2, y - h / 2, w, h, 4 * u);
  c.fill();
  c.fillStyle = color;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(text, x, y + 0.5 * u);
}
function stroke(c, pts, color, u, width = 2, dash = null, closed = false) {
  if (pts.length < 2) return;
  c.beginPath();
  c.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) c.lineTo(pts[i].x, pts[i].y);
  if (closed) c.closePath();
  c.lineCap = c.lineJoin = 'round';
  c.setLineDash([]);
  c.strokeStyle = INK;
  c.lineWidth = (width + 2.5) * u;
  c.stroke();
  c.setLineDash(dash ? dash.map((d) => d * u) : []);
  c.strokeStyle = color;
  c.lineWidth = width * u;
  c.stroke();
  c.setLineDash([]);
}
function dot(c, p, color, u, r = 4) {
  c.beginPath();
  c.arc(p.x, p.y, r * u, 0, Math.PI * 2);
  c.fillStyle = color;
  c.fill();
  c.lineWidth = 1.5 * u;
  c.strokeStyle = INK;
  c.stroke();
}
function drawLine(c, a, b, text, color, u) {
  stroke(c, [a, b], color, u);
  const d = dist(a, b) || 1, nx = -(b.y - a.y) / d, ny = (b.x - a.x) / d;
  for (const p of [a, b]) stroke(c, [{ x: p.x - nx * 6 * u, y: p.y - ny * 6 * u }, { x: p.x + nx * 6 * u, y: p.y + ny * 6 * u }], color, u);
  const up = ny > 0 ? -1 : 1; // put the label on the upper side of the line
  if (text) label(c, (a.x + b.x) / 2 + nx * 15 * u * up, (a.y + b.y) / 2 + ny * 15 * u * up, text, color, u);
}
function drawAngle(c, a, b, cc, text, color, u) {
  stroke(c, [a, b, cc], color, u);
  const a1 = Math.atan2(a.y - b.y, a.x - b.x), a2 = Math.atan2(cc.y - b.y, cc.x - b.x);
  let d = a2 - a1;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  const r = Math.min(34 * u, 0.4 * Math.min(dist(a, b), dist(cc, b)));
  const arc = [];
  for (let i = 0; i <= 20; i++) arc.push({ x: b.x + r * Math.cos(a1 + (d * i) / 20), y: b.y + r * Math.sin(a1 + (d * i) / 20) });
  stroke(c, arc, color, u, 1.3);
  for (const p of [a, b, cc]) dot(c, p, color, u, 3);
  if (text) label(c, b.x + (r + 22 * u) * Math.cos(a1 + d / 2), b.y + (r + 22 * u) * Math.sin(a1 + d / 2), text, color, u);
}

/** Paint everything. T maps image points to canvas points; u scales line widths and text. */
function paint(c, T, u, interactive) {
  const r = state.rect;
  if (r) {
    const p = r.pts.map(T);
    stroke(c, p, LIVE, u, 1.5, [7, 5], true);
    const sides = [fmtSide(r.w), fmtSide(r.h)];
    for (let i = 0; i < 2; i++) label(c, (p[i].x + p[i + 1].x) / 2, (p[i].y + p[i + 1].y) / 2, sides[i], LIVE, u);
    if (interactive) p.forEach((q, i) => { dot(c, q, LIVE, u, 5); label(c, q.x + 14 * u, q.y - 14 * u, String(i + 1), LIVE, u); });
  }
  for (const it of state.items) {
    const sel = interactive && it.id === state.sel;
    let color = sel ? '#ffffff' : it.type === 'line' && it.ref > 0 ? LIVE : AMBER;
    if (it.type === 'line' || it.type === 'dim') {
      if (it.type === 'dim' && !sel) color = WRITTEN;
      drawLine(c, T(it.a), T(it.b), labelOf(it), color, u);
      if (interactive) { dot(c, T(it.a), color, u, 3.5); dot(c, T(it.b), color, u, 3.5); }
    } else if (it.type === 'angle') drawAngle(c, T(it.a), T(it.b), T(it.c), labelOf(it), color, u);
    else if (it.type === 'pen') stroke(c, it.pts.map(T), sel ? '#ffffff' : PEN, u, 2.6);
    else if (it.type === 'text') {
      const p = T(it.p);
      label(c, p.x, p.y, it.text, sel ? '#ffffff' : AMBER, u * 1.1);
    }
  }
  if (!interactive) return;
  // work in progress
  const pend = state.pending.map(T);
  const m = state.mouse && state.tool && state.tool !== 'pen' && state.tool !== 'text' ? T(constrained(state.mouse)) : null;
  const pts = m ? [...pend, m] : pend;
  const t = state.tool;
  if ((t === 'line' || t === 'scale' || t === 'dim') && pts.length === 2) {
    const tmp = { a: state.pending[0], b: constrained(state.mouse) };
    drawLine(c, pts[0], pts[1], t === 'scale' ? 'known length' : t === 'dim' ? 'then type the size' : fmtLen(lengthOf(tmp)), LIVE, u);
  } else if (t === 'angle' && pts.length === 3) drawAngle(c, pts[0], pts[1], pts[2], `${angleOf({ a: state.pending[0], b: state.pending[1], c: state.mouse }).toFixed(1)}°`, LIVE, u);
  else if (t === 'rect' && pts.length > 1) stroke(c, pts, LIVE, u, 1.5, [7, 5], pts.length === 4);
  else if (pts.length === 2) stroke(c, pts, LIVE, u);
  pend.forEach((p, i) => { dot(c, p, LIVE, u); if (t === 'rect') label(c, p.x + 14, p.y - 14, String(i + 1), LIVE, u); });
  if (m) {
    c.strokeStyle = LIVE;
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(m.x - 9, m.y); c.lineTo(m.x + 9, m.y);
    c.moveTo(m.x, m.y - 9); c.lineTo(m.x, m.y + 9);
    c.stroke();
  }
}
const fmtSide = (v) => `${v.toFixed(state.prec)} ${state.unit}`;

let queued = false;
function redraw() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    drawNow();
  });
}
function drawNow() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (!state.img) return;
  const v = state.view;
  ctx.imageSmoothingEnabled = v.k < 3;
  ctx.drawImage(state.img, v.x, v.y, state.img.width * v.k, state.img.height * v.k);
  paint(ctx, i2s, 1, true);
}
function resize() {
  W = Math.max(1, viewport.clientWidth);
  H = Math.max(1, viewport.clientHeight);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  drawNow();
}
new ResizeObserver(resize).observe(viewport);

function fit() {
  if (!state.img) return;
  const k = Math.min((W - 60) / state.img.width, (H - 60) / state.img.height);
  state.view = { k, x: (W - state.img.width * k) / 2, y: (H - state.img.height * k) / 2 };
  redraw();
}

// ------------------------------------------------------------------------ UI
let toastTimer = 0;
function toast(msg, ok = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = ok ? 'ok' : '';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4500);
}

const HINTS = {
  line: ['Line: click the start, or drag from start to end', 'Line: click the end · hold Shift to keep it straight'],
  scale: ['Known length: click one end of something whose real size you know', 'Click the other end, then type its real length'],
  dim: ['Write a size: click the first point, or drag between the two', 'Click the second point, then type the size you know (no calibration needed)'],
  angle: ['Angle: click a point on the first arm', 'Angle: click the corner', 'Angle: click a point on the second arm'],
  rect: ['Angled photo: click corner 1 of a real rectangle on the part', 'Click corner 2 (the next corner along the width)', 'Click corner 3', 'Click corner 4, then type width x height'],
  pen: ['Scribble: drag to draw'],
  text: ['Note: click where the note should go'],
};
function updateHint() {
  if (!is2D()) return;
  $('#hint').textContent = !state.img ? '' : state.tool ? HINTS[state.tool][state.pending.length] || '' : state.items.length || state.rect ? 'Drag to pan · wheel to zoom · drag a point to adjust · double-click a line to type its real length' : 'Start with “Known length” (flat photo) or “Angled photo” (4 corners), then draw lines';
}
function renderPanel() {
  const c = calibration();
  let s;
  if (c.factor === null) s = 'Not calibrated yet. Lengths show in pixels.';
  else {
    const refs = state.items.filter((it) => it.type === 'line' && it.ref > 0).length;
    s = state.H ? `Perspective corrected from a ${fmtSide(state.rect.w)} × ${fmtSide(state.rect.h)} rectangle` : 'Flat scale';
    if (refs) s += `${state.H ? ', plus' : ' from'} ${refs} known length${refs > 1 ? 's' : ''}`;
    s += '.';
    if (c.count > 1 && c.spread > 0.02) s += ` The references disagree by ${(c.spread * 100).toFixed(1)} %: check them, or use “Angled photo” if the picture was not taken straight on.`;
  }
  $('#cal-status').textContent = s;
  $('#cal-status').classList.toggle('warn', c.count > 1 && c.spread > 0.02);
  $('#ilist-empty').hidden = state.items.length > 0;
  $('#ilist').innerHTML = state.items.map((it, i) => {
    const v = it.type === 'pen' ? 'freehand' : valueOf(it);
    return `<li data-id="${it.id}" class="${it.id === state.sel ? 'sel' : ''}${it.type === 'line' && it.ref > 0 ? ' ref' : ''}${it.type === 'dim' ? ' written' : ''}"><div class="kind">${i + 1} · ${kindOf(it)}</div><div class="val">${esc(v)}</div>${it.type === 'pen' ? '' : `<input class="nm" type="text" value="${esc(it.name || '')}" placeholder="name it, e.g. USB opening" aria-label="Name">`}<button class="del" title="Remove" aria-label="Remove">×</button></li>`;
  }).join('');
}
function changed() {
  save();
  renderPanel();
  updateHint();
  redraw();
}

export function setTool(t) {
  state.tool = t === state.tool ? null : t;
  state.pending = [];
  for (const b of $$('#tools2d button[data-tool2]')) b.classList.toggle('active', b.dataset.tool2 === state.tool);
  cv.classList.toggle('picking', !!state.tool);
  changed();
}
export function setMode(m) {
  const two = m === '2d';
  if (two === is2D() && document.body.classList.contains(two ? 'mode-2d' : 'mode-3d')) return;
  document.body.classList.toggle('mode-2d', two);
  document.body.classList.toggle('mode-3d', !two);
  for (const b of $$('#mode button')) b.classList.toggle('on', b.dataset.mode === m);
  $('#hint').textContent = '';
  resize();
  updateHint();
  window.dispatchEvent(new Event('caliper-mode'));
}

export async function openImage(name, buffer) {
  const img = await createImageBitmap(new Blob([buffer]));
  state.img = img;
  state.name = name;
  state.items = [];
  state.rect = null;
  state.H = null;
  state.pending = [];
  state.sel = null;
  state.notes = '';
  state.key = '';
  const key = `caliper.s2.${name}.${buffer.byteLength}.${img.width}x${img.height}`;
  state.key = key;
  const n = restore();
  $('#img-notes').value = state.notes;
  $('#img-unit').value = state.unit;
  $('#img-prec').value = String(state.prec);
  $('#empty2d').hidden = true;
  setMode('2d');
  fit();
  changed();
  if (n) toast('Picked up where you left off on this picture', true);
  document.title = `${name} · Caliper3D`;
}

/** Small text box at a canvas position; resolves to the typed text, or null when cancelled. */
function ask(x, y, placeholder, initial = '') {
  return new Promise((resolve) => {
    const box = $('#img-ask'), inp = box.querySelector('input');
    box.style.left = `${Math.max(8, Math.min(W - 250, x - 120))}px`;
    box.style.top = `${Math.max(8, Math.min(H - 44, y + 14))}px`;
    inp.value = initial;
    inp.placeholder = placeholder;
    box.hidden = false;
    inp.focus();
    inp.select();
    let finished = false;
    const done = (v) => {
      if (finished) return;
      finished = true;
      box.hidden = true;
      inp.onkeydown = inp.onblur = null;
      resolve(v);
    };
    inp.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') done(inp.value.trim());
      else if (e.key === 'Escape') done(null);
    };
    inp.onblur = () => done(null);
  });
}
const num = (s) => {
  const v = parseFloat(String(s).replace(',', '.'));
  return Number.isFinite(v) && v > 0 ? v : null;
};
async function askRef(it) {
  const a = i2s(it.a), b = i2s(it.b);
  const v = await ask((a.x + b.x) / 2, (a.y + b.y) / 2, `Real length in ${state.unit}`, it.ref ? String(it.ref) : '');
  if (v === null) return;
  if (v === '') delete it.ref;
  else if (num(v)) it.ref = num(v);
  else toast('Type the length as a number, for example 25.4');
  changed();
}
async function askDim(it, isNew) {
  const a = i2s(it.a), b = i2s(it.b);
  const v = await ask((a.x + b.x) / 2, (a.y + b.y) / 2, 'Size as you know it, e.g. 85 mm', isNew ? '' : it.text);
  if (v) it.text = v;
  else if (isNew) return remove(it.id);
  changed();
}
async function askRect(pts) {
  const p = i2s(pts[2]);
  const v = await ask(p.x, p.y, `width x height in ${state.unit}, e.g. 60 x 40`, state.rect ? `${state.rect.w} x ${state.rect.h}` : '');
  if (v === null) return changed();
  const m = v.split(/[x×*,;\s]+/i).map(num).filter(Boolean);
  if (m.length !== 2) {
    toast('Type two numbers: the side from corner 1 to 2, then the side from 2 to 3');
    return changed();
  }
  const prev = state.rect;
  state.rect = { pts, w: m[0], h: m[1] };
  if (!computeH()) {
    state.rect = prev;
    computeH();
    toast('Click the four corners in order around the rectangle');
  }
  changed();
}
function push(it) {
  it.id = ++seq;
  state.items.push(it);
  state.sel = it.id;
  changed();
  return it;
}
function remove(id) {
  state.items = state.items.filter((it) => it.id !== id);
  if (state.sel === id) state.sel = null;
  changed();
}

/** Shift keeps a line horizontal, vertical or at 45 degrees from the previous point. */
function constrained(p) {
  const prev = state.pending[state.pending.length - 1];
  if (!state.shift || !prev || !p) return p;
  const d = dist(prev, p), a = Math.round(Math.atan2(p.y - prev.y, p.x - prev.x) / (Math.PI / 4)) * (Math.PI / 4);
  return { x: prev.x + d * Math.cos(a), y: prev.y + d * Math.sin(a) };
}
function addPoint(p) {
  const t = state.tool;
  if (t === 'text') {
    const s = i2s(p);
    ask(s.x, s.y, 'Note or dimension').then((v) => v && push({ type: 'text', p, text: v }));
    return;
  }
  state.pending.push(constrained(p));
  const need = { line: 2, scale: 2, dim: 2, angle: 3, rect: 4 }[t];
  if (state.pending.length < need) return changed();
  const pts = state.pending;
  state.pending = [];
  if (t === 'line' || t === 'scale') {
    if (dist(pts[0], pts[1]) === 0) return changed();
    const it = push({ type: 'line', a: pts[0], b: pts[1] });
    if (t === 'scale') askRef(it);
  } else if (t === 'dim') {
    if (dist(pts[0], pts[1]) === 0) return changed();
    const it = push({ type: 'dim', a: pts[0], b: pts[1], text: '?' });
    askDim(it, true);
  } else if (t === 'angle') push({ type: 'angle', a: pts[0], b: pts[1], c: pts[2] });
  else if (t === 'rect') askRect(pts);
}

// hit testing, in screen pixels
function handles() {
  const hs = [];
  for (const it of state.items) {
    if (it.type === 'line' || it.type === 'dim') hs.push({ p: it.a, it }, { p: it.b, it });
    else if (it.type === 'angle') hs.push({ p: it.a, it }, { p: it.b, it }, { p: it.c, it });
    else if (it.type === 'text') hs.push({ p: it.p, it });
  }
  if (state.rect) for (const p of state.rect.pts) hs.push({ p, rect: true });
  return hs;
}
function segDist(p, a, b) {
  const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2)) : 0;
  return Math.hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y));
}
function itemAt(sx, sy) {
  const p = { x: sx, y: sy };
  for (let i = state.items.length - 1; i >= 0; i--) {
    const it = state.items[i];
    let d = Infinity;
    if (it.type === 'line' || it.type === 'dim') d = segDist(p, i2s(it.a), i2s(it.b));
    else if (it.type === 'angle') d = Math.min(segDist(p, i2s(it.a), i2s(it.b)), segDist(p, i2s(it.b), i2s(it.c)));
    else if (it.type === 'text') d = dist(p, i2s(it.p)) - 12;
    else if (it.type === 'pen') for (let k = 1; k < it.pts.length; k++) d = Math.min(d, segDist(p, i2s(it.pts[k - 1]), i2s(it.pts[k])));
    if (d < 8) return it;
  }
  return null;
}

let drag = null;
const local = (e) => {
  const r = cv.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};
cv.addEventListener('pointerdown', (e) => {
  if (!state.img) return;
  cv.setPointerCapture(e.pointerId);
  const s = local(e);
  drag = { sx: s.x, sy: s.y, moved: 0, kind: 'pan', vx: state.view.x, vy: state.view.y };
  if (e.button !== 0) return;
  if (state.tool === 'pen') {
    drag.kind = 'pen';
    drag.item = push({ type: 'pen', pts: [s2i(s.x, s.y)] });
  } else if (state.tool) {
    drag.kind = 'tool';
    drag.fresh = ['line', 'scale', 'dim'].includes(state.tool) && state.pending.length === 0;
  } else {
    const h = handles().find((q) => dist(i2s(q.p), s) < 10);
    const it = h ? h.it : itemAt(s.x, s.y);
    state.sel = it ? it.id : null;
    if (h) {
      drag.kind = 'handle';
      drag.h = h;
    }
    changed();
  }
});
cv.addEventListener('pointermove', (e) => {
  const s = local(e);
  state.mouse = s2i(s.x, s.y);
  state.shift = e.shiftKey;
  if (drag) {
    drag.moved = Math.max(drag.moved, Math.hypot(s.x - drag.sx, s.y - drag.sy));
    if (drag.kind === 'pan') {
      state.view.x = drag.vx + s.x - drag.sx;
      state.view.y = drag.vy + s.y - drag.sy;
    } else if (drag.kind === 'pen') drag.item.pts.push(state.mouse);
    else if (drag.kind === 'handle') {
      drag.h.p.x = state.mouse.x;
      drag.h.p.y = state.mouse.y;
      if (drag.h.rect) computeH();
      renderPanel();
    } else if (drag.kind === 'tool' && drag.fresh && drag.moved > 6 && state.pending.length === 0) {
      state.pending.push(s2i(drag.sx, drag.sy)); // press and drag draws the line in one go
    }
  }
  const p = state.mouse;
  $('#st-pos').textContent = state.img && is2D() ? `x ${p.x.toFixed(0)}  y ${p.y.toFixed(0)} px` : '';
  redraw();
});
cv.addEventListener('pointerup', (e) => {
  if (!drag) return;
  const d = drag, s = local(e);
  drag = null;
  state.shift = e.shiftKey;
  if (d.kind === 'pen') {
    if (d.item.pts.length < 2) remove(d.item.id);
    return changed();
  }
  if (d.kind === 'tool' && (d.moved <= 4 || (d.fresh && d.moved > 6))) addPoint(s2i(s.x, s.y));
  changed();
});
cv.addEventListener('pointerleave', () => {
  state.mouse = null;
  redraw();
});
cv.addEventListener('wheel', (e) => {
  if (!state.img) return;
  e.preventDefault();
  const s = local(e), v = state.view;
  const k = Math.max(0.02, Math.min(80, v.k * Math.exp(-e.deltaY * 0.0016)));
  v.x = s.x - ((s.x - v.x) * k) / v.k;
  v.y = s.y - ((s.y - v.y) * k) / v.k;
  v.k = k;
  redraw();
}, { passive: false });
cv.addEventListener('dblclick', async (e) => {
  if (state.tool) return;
  const s = local(e), it = itemAt(s.x, s.y);
  if (!it) return;
  if (it.type === 'line') askRef(it);
  else if (it.type === 'dim') askDim(it, false);
  else if (it.type === 'text') {
    const v = await ask(s.x, s.y, 'Note or dimension', it.text);
    if (v) it.text = v;
    changed();
  }
});
cv.addEventListener('contextmenu', (e) => e.preventDefault());

window.addEventListener('keydown', (e) => {
  if (!is2D() || document.querySelector('dialog[open]') || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  if (e.key === 'Shift') { state.shift = true; return redraw(); }
  const k = e.key.toLowerCase();
  if ((e.metaKey || e.ctrlKey) && k === 'z') {
    if (state.pending.length) state.pending.pop();
    else state.items.pop();
    e.preventDefault();
    return changed();
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tools = { l: 'line', d: 'dim', k: 'scale', a: 'angle', r: 'rect', p: 'pen', t: 'text' };
  if (tools[k]) setTool(tools[k]);
  else if (k === 'z') fit();
  else if (k === 'escape') {
    if (state.pending.length) state.pending = [];
    else if (state.tool) return setTool(state.tool);
    else state.sel = null;
    changed();
  } else if ((k === 'delete' || k === 'backspace') && state.sel) remove(state.sel);
  else return;
  e.preventDefault();
});
window.addEventListener('keyup', (e) => {
  if (e.key === 'Shift') { state.shift = false; redraw(); }
});

$('#tools2d').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tool2]');
  if (b) setTool(b.dataset.tool2);
});
$('#fit2d').addEventListener('click', fit);
$('#mode').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (b) setMode(b.dataset.mode);
});
$('#ilist').addEventListener('input', (e) => {
  const li = e.target.closest('li');
  const it = li && state.items.find((x) => x.id === Number(li.dataset.id));
  if (!it || !e.target.classList.contains('nm')) return;
  it.name = e.target.value;
  save();
  redraw(); // not renderPanel: that would drop the cursor out of the box
});
$('#img-notes').addEventListener('input', (e) => { state.notes = e.target.value; save(); });
$('#img-brief').addEventListener('click', () => {
  if (!state.img) return toast('Open a picture first');
  showBrief(brief(), `${state.name.replace(/\.[^.]+$/, '')}-brief.md`, exportPNG);
});
$('#ilist').addEventListener('click', (e) => {
  const li = e.target.closest('li');
  if (!li || e.target.classList.contains('nm')) return;
  const id = Number(li.dataset.id);
  if (e.target.closest('.del')) return remove(id);
  state.sel = state.sel === id ? null : id;
  changed();
});
$('#img-unit').addEventListener('change', (e) => { state.unit = e.target.value; changed(); });
$('#img-prec').addEventListener('change', (e) => { state.prec = Number(e.target.value); changed(); });
$('#cal-reset').addEventListener('click', () => {
  state.rect = null;
  state.H = null;
  for (const it of state.items) delete it.ref;
  changed();
});
$('#img-clear').addEventListener('click', () => {
  state.items = [];
  state.sel = null;
  changed();
});
$('#img-copy').addEventListener('click', async () => {
  const rows = state.items.filter((it) => it.type !== 'pen').map((it, i) => `${i + 1}\t${it.name || ''}\t${kindOf(it)}\t${valueOf(it)}`);
  if (!rows.length) return toast('Nothing to copy yet');
  try {
    await navigator.clipboard.writeText(rows.join('\n'));
    toast('Measurements copied', true);
  } catch {
    toast('The browser blocked clipboard access');
  }
});
$('#img-export').addEventListener('click', () => exportPNG());
function exportPNG() {
  if (!state.img) return toast('Open a picture first');
  const c = document.createElement('canvas');
  c.width = state.img.width;
  c.height = state.img.height;
  const x = c.getContext('2d');
  x.drawImage(state.img, 0, 0);
  paint(x, (p) => p, Math.max(1, Math.max(c.width, c.height) / 1200), false);
  c.toBlob((blob) => download(blob, `${state.name.replace(/\.[^.]+$/, '')}-measured.png`), 'image/png');
}

// ------------------------------------------------------ brief and saved work
const px = (p) => `${p.x.toFixed(0)}, ${p.y.toFixed(0)}`;
function brief() {
  const L = [`# Picture brief: ${state.name}`, '', `Picture size ${state.img.width} × ${state.img.height} px. Pixel positions below are x, y from the top-left corner of the picture, so each dimension can be matched to the attached marked-up picture.`, ''];
  const c = calibration();
  L.push('## How the sizes were obtained');
  if (state.H) L.push(`- Measured lines are perspective-corrected using a real ${fmtSide(state.rect.w)} × ${fmtSide(state.rect.h)} rectangle with corners at pixels ${state.rect.pts.map((p) => `(${px(p)})`).join(', ')}. They are valid for features in that same flat plane.`);
  else if (c.factor !== null) L.push('- Measured lines are scaled from a known length marked on the picture. They assume a flat, straight-on view.');
  else L.push('- The picture has no scale set, so measured lines are in pixels only.');
  L.push('- “Written size” entries were typed in by me from the real object and should be trusted over anything measured from the picture.', '');
  const rows = state.items.filter((it) => it.type === 'line' || it.type === 'dim' || it.type === 'angle');
  if (rows.length) {
    L.push('## Dimensions', '', '| # | Name | Source | Value | From (px) | To (px) |', '|---|---|---|---|---|---|');
    rows.forEach((it, i) => {
      const src = it.type === 'dim' ? 'written by me' : it.type === 'angle' ? 'measured angle' : it.ref > 0 ? 'known length (reference)' : c.factor === null ? 'measured, pixels' : 'measured from picture';
      const from = it.type === 'angle' ? `corner ${px(it.b)}` : px(it.a), to = it.type === 'angle' ? `arms ${px(it.a)} / ${px(it.c)}` : px(it.b);
      L.push(`| ${i + 1} | ${it.name || ''} | ${src} | ${valueOf(it).replace(/^= /, '')} | ${from} | ${to} |`);
    });
    L.push('');
  }
  const notes = state.items.filter((it) => it.type === 'text');
  if (notes.length) {
    L.push('## Notes placed on the picture');
    for (const it of notes) L.push(`- At (${px(it.p)}): ${it.text}`);
    L.push('');
  }
  if (state.notes.trim()) L.push('## Requirements and notes', state.notes.trim(), '');
  L.push('## Attachments', '- The marked-up picture saved from this tool (“Save PNG”).');
  return L.join('\n');
}

function save() {
  if (!state.img || !state.key) return;
  try {
    localStorage.setItem(state.key, JSON.stringify({ items: state.items, rect: state.rect, unit: state.unit, prec: state.prec, notes: state.notes }));
  } catch {}
}
function restore() {
  let d = null;
  try {
    d = JSON.parse(localStorage.getItem(state.key));
  } catch {}
  if (!d) return 0;
  state.items = (d.items || []).map((it) => ({ ...it, id: ++seq }));
  state.rect = d.rect || null;
  state.unit = d.unit || 'mm';
  state.prec = d.prec ?? 2;
  state.notes = d.notes || '';
  computeH();
  return state.items.length + (state.rect ? 1 : 0);
}

// paste a screenshot straight from the clipboard
window.addEventListener('paste', async (e) => {
  if (/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
  const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'));
  if (!f) return;
  e.preventDefault();
  try {
    await openImage(f.name || 'pasted-image.png', await f.arrayBuffer());
  } catch {
    toast('Could not read the pasted picture');
  }
});

/** For the console and automated checks. */
export const api = {
  state, lengthOf, valueOf, calibration, setTool, i2s, fit, open: openImage,
  setRect(pts, w, h) { state.rect = { pts, w, h }; const ok = computeH(); changed(); return ok; },
  add(it) { return push(it); },
};
