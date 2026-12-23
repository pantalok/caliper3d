// 2D image mode: measure on a photo, scan or drawing.
// Calibrate either with a line of known length (flat, straight-on pictures) or with the
// four corners of a real rectangle (pictures taken at an angle: perspective is undone).

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
import { showBrief, download } from './brief.js';

import { isHeic, heicBitmap } from './heic.js';
const IMG_EXT = /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i;
export const isImageName = (n) => IMG_EXT.test(n);
export const is2D = () => document.body.classList.contains('mode-2d');

const cv = $('#img'), ctx = cv.getContext('2d'), viewport = $('#viewport');
const AMBER = '#ffb224', LIVE = '#4cc9f0', PEN = '#ff5d73', WRITTEN = '#7ee081', INK = 'rgba(12,14,18,.9)';
const FONT = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

export const state = {
  img: null, name: '', items: [], rect: null, H: null,
  unit: 'mm', prec: 2, notes: '', key: '', tool: null, pending: [], sel: null,
  view: { x: 0, y: 0, k: 1 }, mouse: null, shift: false,
  // src is the picture as opened; img is what is shown: src turned by rot (0/90/180/270) and cut to crop.
  src: null, rot: 0, crop: null,
  store: null, // a job keeps the work itself: { load(), save(data) }
  preset: null, // fields for the next written size, when placing a part's dimension on the photo
};
/** Lets a job add controls to each row of the list and choose colours. */
export const hooks = {
  rowExtra: null, onChange: null,
  sizeChoices: null, // (item) -> sizes already typed elsewhere that this new size could reuse: [{ show, value, label, dimId, part }]
  tagInfo: null, // (item) -> { name, color } of the part a "tag" box marks
  onTag: null, // (item, isNew): ask which part a tag box marks
};
let seq = 0;
let W = 1, H = 1;

// ------------------------------------------------------------------ geometry
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const i2s = (p) => ({ x: p.x * state.view.k + state.view.x, y: p.y * state.view.k + state.view.y });
export const toScreen = (p) => i2s(p);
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
  if (it.type === 'text' || it.type === 'dim' || it.type === 'arrow' || it.type === 'box') return it.text;
  if (it.type === 'tag') return hooks.tagInfo?.(it)?.name || '';
  return '';
}
const labelOf = (it) => (it.name ? `${it.name}: ${valueOf(it)}` : valueOf(it));
/** Every mark carries its number, the same one as in the list and in the brief. */
const numbered = (it, text) => `#${state.items.indexOf(it) + 1}${text ? ` ${text}` : ''}`;
const KIND = { line: 'Measured line', dim: 'Size', angle: 'Angle', text: 'Note', pen: 'Scribble', arrow: 'Arrow', box: 'Box', tag: 'Part' };
/**
 * "58.4 mm outer diameter", "inner 53.9mm", "outer - 40" -> the size and what it is.
 * The number may come first or last; a number without a unit is taken as millimetres.
 */
export function splitSize(v) {
  const s = String(v).trim();
  const all = [...s.matchAll(/(\d+(?:[.,]\d+)?)\s*(mm|cm|inch|in|ft|m|"|″)?(?![a-z\d])/gi)];
  if (!all.length) return { text: s, name: null };
  const m = /^\D{0,2}\d/.test(s) ? all[0] : all[all.length - 1];
  const name = `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').replace(/^[\s:=,\-–]+|[\s:=,\-–]+$/g, '');
  return { text: `${m[1].replace(',', '.')} ${m[2] || 'mm'}`, name: name || null };
}
const kindOf = (it) => (it.type === 'line' && it.ref > 0 ? 'Known length' : KIND[it.type]);

// ------------------------------------------------------------------- drawing
/** Labels already drawn in this pass, so a new one can step clear of them instead of covering one. */
let placed = [];
function label(c, x, y, text, color, u, anchor = null) {
  c.font = `600 ${12 * u}px ${FONT}`;
  const w = c.measureText(text).width + 12 * u, h = 19 * u;
  const x0 = x, y0 = y, clash = () => placed.some((r) => Math.abs(r.x - x) < (r.w + w) / 2 + 2 * u && Math.abs(r.y - y) < (r.h + h) / 2 + 2 * u);
  for (let i = 1; i <= 14 && clash(); i++) y = y0 + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * (h + 3 * u); // step below, above, further below…
  placed.push({ x, y, w, h });
  // A thin leader ties the label to its mark: always for a size (to the middle of its line), otherwise only when the label had to move.
  const to = anchor || (y !== y0 ? { x: x0, y: y0 } : null);
  if (to) {
    const from = { x: Math.max(x - w / 2, Math.min(x + w / 2, to.x)), y: Math.max(y - h / 2, Math.min(y + h / 2, to.y)) };
    if (dist(from, to) > 2 * u) {
      c.setLineDash([]);
      c.lineCap = 'round';
      for (const [col, lw] of [[INK, 3.4 * u], [color, 1.4 * u]]) { c.strokeStyle = col; c.lineWidth = lw; c.beginPath(); c.moveTo(from.x, from.y); c.lineTo(to.x, to.y); c.stroke(); }
    }
    if (anchor) dot(c, anchor, color, u, 3.2);
  }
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
/** A filled arrow head with its tip at `tip`, pointing away from `from`. */
function head(c, tip, from, color, u) {
  const d = dist(tip, from) || 1, ux = (tip.x - from.x) / d, uy = (tip.y - from.y) / d, L = Math.min(13 * u, d * 0.45), w = L * 0.42;
  c.beginPath();
  c.moveTo(tip.x, tip.y);
  c.lineTo(tip.x - ux * L - uy * w, tip.y - uy * L + ux * w);
  c.lineTo(tip.x - ux * L + uy * w, tip.y - uy * L - ux * w);
  c.closePath();
  c.fillStyle = color;
  c.fill();
  c.lineJoin = 'round';
  c.lineWidth = 1.2 * u;
  c.strokeStyle = INK;
  c.stroke();
}
/** A pointer: the text sits at the tail (a), the head touches what it is about (b). */
function drawArrow(c, a, b, text, color, u) {
  stroke(c, [a, b], color, u, 2.4);
  head(c, b, a, color, u * 1.2);
  if (!text) return;
  const d = dist(a, b) || 1;
  label(c, a.x + ((a.x - b.x) / d) * 8 * u, a.y + ((a.y - b.y) / d) * 14 * u, text, color, u * 1.1);
}
const corners = (a, b) => [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
function drawBox(c, a, b, text, color, u) {
  stroke(c, corners(a, b), color, u, 2.2, null, true);
  if (text) label(c, (a.x + b.x) / 2, Math.min(a.y, b.y) - 13 * u, text, color, u * 1.1);
}
function drawLine(c, a, b, text, color, u, arrows = false) {
  stroke(c, [a, b], color, u);
  const d = dist(a, b) || 1, nx = -(b.y - a.y) / d, ny = (b.x - a.x) / d;
  if (arrows) { head(c, a, b, color, u); head(c, b, a, color, u); }
  else for (const p of [a, b]) stroke(c, [{ x: p.x - nx * 6 * u, y: p.y - ny * 6 * u }, { x: p.x + nx * 6 * u, y: p.y + ny * 6 * u }], color, u);
  const up = ny > 0 ? -1 : 1; // put the label on the upper side of the line
  if (!text) return;
  c.font = `600 ${12 * u}px ${FONT}`;
  const off = (15 * u + Math.abs(nx) * (c.measureText(text).width / 2 + 4 * u)) * up; // beside a steep line, not across it
  label(c, (a.x + b.x) / 2 + nx * off, (a.y + b.y) / 2 + ny * off, text, color, u, arrows ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : null);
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
  placed = [];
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
      drawLine(c, T(it.a), T(it.b), numbered(it, labelOf(it)), color, u, it.type === 'dim');
      if (interactive && it.type === 'line') { dot(c, T(it.a), color, u, 3.5); dot(c, T(it.b), color, u, 3.5); }
    } else if (it.type === 'angle') drawAngle(c, T(it.a), T(it.b), T(it.c), numbered(it, labelOf(it)), color, u);
    else if (it.type === 'pen') stroke(c, it.pts.map(T), sel ? '#ffffff' : PEN, u, 2.6);
    else if (it.type === 'arrow') drawArrow(c, T(it.a), T(it.b), numbered(it, it.text), sel ? '#ffffff' : PEN, u);
    else if (it.type === 'box') drawBox(c, T(it.a), T(it.b), numbered(it, it.text), sel ? '#ffffff' : PEN, u);
    else if (it.type === 'tag') {
      const info = hooks.tagInfo?.(it) || {};
      const a = T(it.a), b = T(it.b), col = sel ? '#ffffff' : info.color || LIVE;
      stroke(c, corners(a, b), col, u, 3, [10, 6], true);
      if (info.name) label(c, (a.x + b.x) / 2, Math.min(a.y, b.y) - 14 * u, info.name.toUpperCase(), col, u * 1.2);
    } else if (it.type === 'text') {
      const p = T(it.p);
      label(c, p.x, p.y, numbered(it, it.text), sel ? '#ffffff' : AMBER, u * 1.1);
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
    drawLine(c, pts[0], pts[1], t === 'scale' ? 'known length' : t === 'dim' ? 'then type the size' : fmtLen(lengthOf(tmp)), LIVE, u, t === 'dim');
  } else if (t === 'arrow' && pts.length === 2) drawArrow(c, pts[0], pts[1], '', LIVE, u);
  else if ((t === 'box' || t === 'tag') && pts.length === 2) drawBox(c, pts[0], pts[1], '', LIVE, u); else if (t === 'angle' && pts.length === 3) drawAngle(c, pts[0], pts[1], pts[2], `${angleOf({ a: state.pending[0], b: state.pending[1], c: state.mouse }).toFixed(1)}°`, LIVE, u);
  else if (t === 'crop' && pts.length === 2) stroke(c, [pts[0], { x: pts[1].x, y: pts[0].y }, pts[1], { x: pts[0].x, y: pts[1].y }], '#ffffff', u, 1.5, [7, 5], true);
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
  const strip = document.body.classList.contains('has-job') ? 96 : 0; // room for the photo strip
  const k = Math.min((W - 60) / state.img.width, (H - 60 - strip) / state.img.height);
  state.view = { k, x: (W - state.img.width * k) / 2, y: (H - strip - state.img.height * k) / 2 };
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
  dim: ['Size: drag across the thing you measured (or click its two ends)', 'Click the other end, then type the size and what it is, e.g. 58.4 mm outer diameter'],
  arrow: ['Arrow: drag from where the words should sit to the thing you mean', 'Click the thing you are pointing at, then type what it is'],
  tag: ['Part: drag a box around one object in the photo', 'Click the opposite corner, then pick the part or name a new one'],
  box: ['Box: drag around the area you mean', 'Click the opposite corner, then type what it is'],
  angle: ['Angle: click a point on the first arm', 'Angle: click the corner', 'Angle: click a point on the second arm'],
  rect: ['Angled photo: click corner 1 of a real rectangle on the part', 'Click corner 2 (the next corner along the width)', 'Click corner 3', 'Click corner 4, then type width x height'],
  pen: ['Scribble: drag to draw'],
  text: ['Note: click where the note should go'],
  crop: ['Crop: drag a box around what to keep', 'Crop: click the opposite corner'],
};
function updateHint() {
  if (!is2D()) return;
  $('#hint').textContent = !state.img ? '' : state.preset?.box ? `Drag a box around “${state.preset.box}” in this photo` : state.preset ? `Show “${state.preset.name}” on the photo: click its two ends, or drag between them` : state.tool ? HINTS[state.tool][state.pending.length] || '' : state.sel && state.store ? 'Selected: double-click to retype · drag its ends to move · Delete removes it' : state.items.length || state.rect ? 'Drag to pan · wheel to zoom · drag a point to adjust · double-click anything to retype it' : state.store ? 'Start with Part: drag a box around one object and name it. Then Size: drag across what you measured and type it' : 'Start with “Known length” (flat photo) or “Angled photo” (4 corners), then draw lines';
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
    return `<li data-id="${it.id}" class="${it.id === state.sel ? 'sel' : ''}${it.type === 'line' && it.ref > 0 ? ' ref' : ''}${it.type === 'dim' ? ' written' : ''}"><div class="kind">${i + 1} · ${kindOf(it)}</div><div class="val">${esc(v)}</div>${['pen', 'arrow', 'box', 'text', 'tag'].includes(it.type) ? '' : `<input class="nm" type="text" value="${esc(it.name || '')}" placeholder="name it, e.g. USB opening" aria-label="Name">`}${hooks.rowExtra ? hooks.rowExtra(it) : ''}<button class="del" title="Remove" aria-label="Remove">×</button></li>`;
  }).join('');
}
// ---- undo / redo: every change to the picture (marks, crop, turn, scale) is one step
let past = [], future = [], lastSnap = null, replaying = false, amendNext = false;
const snapshot = () => JSON.stringify({ items: state.items.map(({ id, ...it }) => it), rect: state.rect, rot: state.rot, crop: state.crop });
/** The next change belongs to the step before it (a mark and the words typed for it are one step). */
export function amend() { amendNext = true; }
function record() {
  const s = snapshot();
  if (lastSnap !== null && s !== lastSnap && !replaying) {
    if (!amendNext) past.push(lastSnap);
    else if (past[past.length - 1] === s) past.pop(); // drawn, then cancelled: nothing happened
    if (past.length > 200) past.shift();
    future = [];
  }
  amendNext = false;
  lastSnap = s;
  for (const [id, list] of [['#undo2d', past], ['#redo2d', future]]) $(id).disabled = !list.length;
  $('#uncrop').disabled = !state.crop;
  $('#crop-note').hidden = !state.crop;
}
function replay(from, to) {
  if (!state.src || !from.length) return;
  to.push(lastSnap);
  const d = JSON.parse(from.pop()), size = `${state.img.width}x${state.img.height}`;
  state.items = d.items.map((it) => ({ ...it, id: ++seq }));
  state.rect = d.rect;
  state.rot = d.rot || 0;
  state.crop = d.crop || null;
  state.img = state.rot || state.crop ? derive(state.src, state.rot, state.crop) : state.src;
  state.sel = null;
  state.pending = [];
  computeH();
  if (size !== `${state.img.width}x${state.img.height}`) fit();
  lastSnap = null; // so this change is not recorded as a new step
  replaying = true;
  changed();
  replaying = false;
}
export const undo = () => (state.pending.length ? (state.pending.pop(), changed()) : replay(past, future));
export const redo = () => replay(future, past);

export function changed() {
  hooks.onChange?.();
  record();
  save();
  renderPanel();
  updateHint();
  redraw();
}

export function setTool(t, preset = null) {
  state.tool = t === state.tool && !preset ? null : t;
  state.preset = state.tool === 'dim' || state.tool === 'tag' ? preset : null;
  state.pending = [];
  for (const b of $$('button[data-tool2]')) b.classList.toggle('active', b.dataset.tool2 === state.tool);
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

/** The shown picture: the source turned by rot and cut to crop. */
function derive(src, rot, crop) {
  const q = rot % 180 !== 0, fw = q ? src.height : src.width, fh = q ? src.width : src.height;
  const r = crop || { x: 0, y: 0, w: fw, h: fh };
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(r.w));
  c.height = Math.max(1, Math.round(r.h));
  const x = c.getContext('2d');
  x.translate(-r.x, -r.y);
  x.translate(fw / 2, fh / 2);
  x.rotate((rot * Math.PI) / 180);
  x.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}
const fullSize = () => (state.rot % 180 ? { w: state.src.height, h: state.src.width } : { w: state.src.width, h: state.src.height });
/** Move every point drawn on the picture (after a crop or a turn). */
function movePoints(fn) {
  const mv = (p) => { const q = fn(p); p.x = q.x; p.y = q.y; };
  for (const it of state.items) {
    for (const k of ['a', 'b', 'c', 'p']) if (it[k]) mv(it[k]);
    if (it.pts) it.pts.forEach(mv);
  }
  if (state.rect) state.rect.pts.forEach(mv);
}
function reshaped() {
  state.img = derive(state.src, state.rot, state.crop);
  computeH();
  state.pending = [];
  fit();
  changed();
}
/** Turn the picture a quarter: dir 1 is clockwise, -1 anticlockwise. Everything drawn turns with it. */
export function rotate(dir) {
  if (!state.src) return;
  const w = state.img.width, h = state.img.height, f = fullSize(), c = state.crop;
  if (dir > 0) {
    movePoints((p) => ({ x: h - p.y, y: p.x }));
    if (c) state.crop = { x: f.h - (c.y + c.h), y: c.x, w: c.h, h: c.w };
  } else {
    movePoints((p) => ({ x: p.y, y: w - p.x }));
    if (c) state.crop = { x: c.y, y: f.w - (c.x + c.w), w: c.h, h: c.w };
  }
  state.rot = (state.rot + (dir > 0 ? 90 : 270)) % 360;
  reshaped();
}
function applyCrop(a, b) {
  const x0 = Math.max(0, Math.round(Math.min(a.x, b.x))), y0 = Math.max(0, Math.round(Math.min(a.y, b.y)));
  const x1 = Math.min(state.img.width, Math.round(Math.max(a.x, b.x))), y1 = Math.min(state.img.height, Math.round(Math.max(a.y, b.y)));
  if (x1 - x0 < 20 || y1 - y0 < 20) return toast('Drag a bigger box to crop');
  const c = state.crop || { x: 0, y: 0 };
  state.crop = { x: c.x + x0, y: c.y + y0, w: x1 - x0, h: y1 - y0 };
  movePoints((p) => ({ x: p.x - x0, y: p.y - y0 }));
  setTool(null);
  reshaped();
}
/** Back to the whole picture. */
export function uncrop() {
  const c = state.crop;
  if (!c) return;
  state.crop = null;
  movePoints((p) => ({ x: p.x + c.x, y: p.y + c.y }));
  reshaped();
}

export async function openImage(name, buffer, opts = {}) {
  let img;
  try {
    img = await createImageBitmap(new Blob([buffer]));
  } catch (e) {
    if (!isHeic(name, buffer)) throw e;
    img = await heicBitmap(name, buffer); // asks before it fetches the decoder
  }
  document.body.classList.add('has-pic'); // the picture tools and panels only show once there is a picture
  state.src = img;
  state.rot = 0;
  state.crop = null;
  state.store = opts.store || null;
  state.preset = null;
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
  if (state.rot || state.crop) { state.img = derive(img, state.rot, state.crop); computeH(); }
  $('#img-notes').value = state.notes;
  $('#img-unit').value = state.unit;
  $('#img-prec').value = String(state.prec);
  $('#empty2d').hidden = true;
  setMode('2d');
  fit();
  past = [];
  future = [];
  lastSnap = null;
  changed();
  if (n && !state.store) toast('Picked up where you left off on this picture', true);
  document.title = `${name} · Caliper3D`;
}

/** Small text box at a canvas position; resolves to the typed text, or null when cancelled. */
/** `choices` are ready-made answers shown under the box; picking one resolves to { choice }. */
function ask(x, y, placeholder, initial = '', choices = []) {
  return new Promise((resolve) => {
    const box = $('#img-ask'), inp = box.querySelector('input'), list = box.querySelector('.choices');
    list.innerHTML = choices.length ? `<div class="sub">or reuse a size of this part</div>${choices.map((c, i) => `<button data-i="${i}">${esc(c.show)}</button>`).join('')}` : '';
    list.hidden = !choices.length;
    list.onmousedown = (e) => e.preventDefault(); // the text box keeps the focus
    list.onclick = (e) => { const b = e.target.closest('button'); if (b) done({ choice: choices[Number(b.dataset.i)] }); };
    const tall = 44 + (choices.length ? 30 + 28 * choices.length : 0) + (document.body.classList.contains('has-job') ? 96 : 0);
    box.style.left = `${Math.max(8, Math.min(W - 290, x - 120))}px`;
    box.style.top = `${Math.max(8, Math.min(H - tall, y + 14))}px`;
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
      inp.blur(); // give the keyboard shortcuts back at once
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
  const v = await ask((a.x + b.x) / 2, (a.y + b.y) / 2, 'e.g. 58.4 mm outer diameter', isNew ? '' : [it.text, it.name].filter(Boolean).join(' '), isNew ? hooks.sizeChoices?.(it) || [] : []);
  if (v?.choice) {
    Object.assign(it, { text: v.choice.value, name: v.choice.label, dimId: v.choice.dimId, part: v.choice.part });
  } else if (v) {
    const s = splitSize(v);
    it.text = s.text;
    if (s.name) it.name = s.name;
  } else if (isNew) { amend(); return remove(it.id); }
  if (isNew) amend();
  changed();
}
/** Words for an arrow or a box. Esc on a new one throws it away. */
async function askWords(it, isNew) {
  const p = i2s(it.type === 'box' ? { x: (it.a.x + it.b.x) / 2, y: Math.min(it.a.y, it.b.y) } : it.a);
  const v = await ask(p.x, p.y, it.type === 'box' ? 'What is in the box? e.g. latch tab' : 'What is it? e.g. raised ring', it.text);
  if (isNew) amend();
  if (v === null) { if (isNew) return remove(it.id); } else it.text = v;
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
export function remove(id) {
  state.items = state.items.filter((it) => it.id !== id);
  if (state.sel === id) state.sel = null;
  changed();
}

/** Shift keeps a line horizontal, vertical or at 45 degrees from the previous point. */
function constrained(p) {
  const prev = state.pending[state.pending.length - 1];
  if (!state.shift || !prev || !p || state.tool === 'crop' || state.tool === 'box' || state.tool === 'tag') return p;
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
  const need = { line: 2, scale: 2, dim: 2, angle: 3, rect: 4, crop: 2, arrow: 2, box: 2, tag: 2 }[t];
  if (state.pending.length < need) return changed();
  const pts = state.pending;
  state.pending = [];
  if (t === 'line' || t === 'scale') {
    if (dist(pts[0], pts[1]) === 0) return changed();
    const it = push({ type: 'line', a: pts[0], b: pts[1] });
    if (t === 'scale') askRef(it);
  } else if (t === 'dim') {
    if (dist(pts[0], pts[1]) === 0) return changed();
    if (state.preset) {
      push({ type: 'dim', a: pts[0], b: pts[1], ...state.preset });
      return setTool(null);
    }
    const it = push({ type: 'dim', a: pts[0], b: pts[1], text: '?' });
    askDim(it, true);
  } else if (t === 'crop') applyCrop(pts[0], pts[1]);
  else if (t === 'arrow' || t === 'box') {
    if (dist(pts[0], pts[1]) < 3) return changed();
    askWords(push({ type: t, a: pts[0], b: pts[1], text: '' }), true);
  } else if (t === 'tag') {
    if (!hooks.onTag || Math.abs(pts[0].x - pts[1].x) < 8 || Math.abs(pts[0].y - pts[1].y) < 8) return changed();
    hooks.onTag(push({ type: 'tag', a: pts[0], b: pts[1], part: state.preset?.part ?? null }), true);
  } else if (t === 'angle') push({ type: 'angle', a: pts[0], b: pts[1], c: pts[2] });
  else if (t === 'rect') askRect(pts);
}

// hit testing, in screen pixels
function handles() {
  const hs = [];
  for (const it of state.items) {
    if (['line', 'dim', 'arrow', 'box', 'tag'].includes(it.type)) hs.push({ p: it.a, it }, { p: it.b, it });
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
    if (it.type === 'line' || it.type === 'dim' || it.type === 'arrow') d = segDist(p, i2s(it.a), i2s(it.b));
    else if (it.type === 'tag' && Math.abs(p.x - (i2s(it.a).x + i2s(it.b).x) / 2) < 70 && Math.abs(p.y - (Math.min(i2s(it.a).y, i2s(it.b).y) - 14)) < 13) d = 0; // its name
    else if (it.type === 'box' || it.type === 'tag') { const q = corners(i2s(it.a), i2s(it.b)); for (let k = 0; k < 4; k++) d = Math.min(d, segDist(p, q[k], q[(k + 1) % 4])); }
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
    drag.fresh = ['line', 'scale', 'dim', 'crop', 'arrow', 'box', 'tag'].includes(state.tool) && state.pending.length === 0;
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
  // a plain click on a part's box (or its name) opens the choice of part
  if (!state.tool && d.kind !== 'pen' && d.moved <= 4 && e.button === 0) {
    const it = itemAt(d.sx, d.sy);
    if (it?.type === 'tag' && hooks.onTag) { changed(); return hooks.onTag(it, false); }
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
  else if (it.type === 'arrow' || it.type === 'box') askWords(it, false);
  else if (it.type === 'tag') hooks.onTag?.(it, false);
  else if (it.type === 'text') {
    const v = await ask(s.x, s.y, 'Note or dimension', it.text);
    if (v) it.text = v;
    changed();
  }
});
cv.addEventListener('contextmenu', (e) => e.preventDefault());

window.addEventListener('keydown', (e) => {
  if (!is2D() || document.body.classList.contains('asm') || document.querySelector('dialog[open]') || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.target.isContentEditable) return;
  if (e.key === 'Shift') { state.shift = true; return redraw(); }
  const k = e.key.toLowerCase();
  if ((e.metaKey || e.ctrlKey) && k === 'y') { e.preventDefault(); return redo(); }
  if ((e.metaKey || e.ctrlKey) && k === 'z') {
    e.preventDefault();
    return e.shiftKey ? redo() : undo();
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tools = { l: 'line', d: 'dim', k: 'scale', a: 'angle', r: 'rect', p: 'pen', t: 'text', c: 'crop', w: 'arrow', b: 'box' };
  if (document.body.classList.contains('has-job')) tools.g = 'tag';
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
$('#crop-note').addEventListener('click', uncrop);
$('#undo2d').addEventListener('click', undo);
$('#redo2d').addEventListener('click', redo);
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
  if (!li || /^(INPUT|SELECT|OPTION)$/.test(e.target.tagName)) return;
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
  const notes = state.items.filter((it) => it.type === 'text' || ((it.type === 'arrow' || it.type === 'box') && it.text)).map((it) => (it.type === 'text' ? it : { ...it, p: it.b, text: `${it.type === 'box' ? 'Box' : 'Arrow'}: ${it.text}` }));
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
  const d = { items: state.items.map(({ id, ...it }) => it), rect: state.rect, unit: state.unit, prec: state.prec, notes: state.notes, rot: state.rot, crop: state.crop };
  if (state.store) return state.store.save(JSON.parse(JSON.stringify(d)));
  try {
    localStorage.setItem(state.key, JSON.stringify(d));
  } catch {}
}
function adopt(d) {
  state.items = JSON.parse(JSON.stringify(d.items || [])).map((it) => ({ ...it, id: ++seq }));
  state.rect = d.rect ? JSON.parse(JSON.stringify(d.rect)) : null;
  state.unit = d.unit || 'mm';
  state.prec = d.prec ?? 2;
  state.notes = d.notes || '';
  state.rot = d.rot || 0;
  state.crop = d.crop || null;
}
function restore() {
  let d = null;
  try {
    d = state.store ? state.store.load() : JSON.parse(localStorage.getItem(state.key));
  } catch {}
  if (!d) return 0;
  adopt(d);
  computeH();
  return state.items.length + (state.rect ? 1 : 0);
}

/**
 * For a job's package: one saved photo drawn off-screen, without touching what is open.
 * Returns the marked-up picture, a clean copy, and its dimensions as text rows.
 */
export function renderSaved(src, d, maxSide = 1600, footer = []) {
  const keep = { ...state };
  try {
    state.src = src;
    state.sel = null;
    state.pending = [];
    adopt(d);
    state.img = derive(src, state.rot, state.crop);
    computeH();
    const k = Math.min(1, maxSide / Math.max(state.img.width, state.img.height));
    const make = (marked) => {
      const c = document.createElement('canvas');
      c.width = Math.round(state.img.width * k);
      c.height = Math.round(state.img.height * k);
      const x = c.getContext('2d');
      x.drawImage(state.img, 0, 0, c.width, c.height);
      const u = Math.max(1, Math.max(c.width, c.height) / 880); // text about 22 px tall on a 1600 px picture
      if (marked) paint(x, (p) => ({ x: p.x * k, y: p.y * k }), u, false);
      if (!marked || !footer.length) return c;
      // a strip under the picture that says what it shows and how to read the marks
      const fs = 13 * u, pad = 10 * u, band = footer.length * fs * 1.45 + pad * 2;
      const out = document.createElement('canvas');
      out.width = c.width;
      out.height = Math.round(c.height + band);
      const o = out.getContext('2d');
      o.fillStyle = '#0c0e12';
      o.fillRect(0, 0, out.width, out.height);
      o.drawImage(c, 0, 0);
      o.textBaseline = 'top';
      footer.forEach((line, i) => {
        let size = fs;
        do { o.font = `${i ? 400 : 600} ${size}px ${FONT}`; } while (o.measureText(line).width > out.width - 2 * pad && (size -= 1) > 8);
        o.fillStyle = i ? '#b6c0cc' : '#ffffff';
        o.fillText(line, pad, c.height + pad + i * fs * 1.45);
      });
      return out;
    };
    const cal = calibration();
    const all = state.items;
    const rows = all.filter((it) => it.type !== 'pen').map((it) => ({
      n: all.indexOf(it) + 1, type: it.type, name: it.name || '', value: valueOf(it).replace(/^= /, ''), part: it.part || null, dimId: it.dimId || null,
      source: it.type === 'dim' ? 'typed by me' : it.type === 'tag' ? 'part box' : it.type === 'text' ? 'note' : it.type === 'arrow' ? 'arrow' : it.type === 'box' ? 'box' : it.type === 'angle' ? 'angle from photo' : it.ref > 0 ? 'known length' : cal.factor === null ? 'pixels only' : 'from photo',
    }));
    return { marked: make(true), clean: make(false), rows, scaled: cal.factor !== null, perspective: !!state.H, hasMarks: state.items.length > 0 || !!state.rect };
  } finally {
    Object.assign(state, keep);
  }
}

// paste a screenshot straight from the clipboard
window.addEventListener('paste', async (e) => {
  if (/^(INPUT|TEXTAREA)$/.test(e.target.tagName) || e.target.isContentEditable) return;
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
