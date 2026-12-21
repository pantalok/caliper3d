// Looking inside a layout: the 3D view cut open along a flat plane, and flat slice drawings of that cut.
// A cut is made across one layout axis: across Z gives the top view (XY), across Y the front view (XZ),
// across X the side view (YZ). Each of the three has its own position, so all three slices can be up at once.
import * as THREE from 'three';
import { poseMatrix, slice, outlines, SLICE_AXES } from './fit.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const VIEW = [{ name: 'Side', pair: 'YZ', across: 'X' }, { name: 'Front', pair: 'XZ', across: 'Y' }, { name: 'Top', pair: 'XY', across: 'Z' }];
const AXC = ['#ff6b6b', '#51cf66', '#5c9dff']; // X, Y, Z as everywhere in the app
const mm = (v) => (Math.round(v * 10) / 10).toFixed(1);

let ctx = null; // { gl(), things, allBox(), refresh(), visible(t) } given by layout.js
export const cut = { on: false, axis: 2, flip: false, pos: [0, 0, 0], set: [false, false, false], panes: 0 };
const plane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
const caps = new Map(); // part id -> { back, front, cap }: fills the cut face of a part with its colour
let frame = null;

/** How far a cut can travel along an axis: across everything in view, with a little to spare. */
function range(axis) {
  const box = ctx.allBox();
  if (box.isEmpty()) return [-50, 50];
  return [Math.floor(box.min.getComponent(axis)) - 1, Math.ceil(box.max.getComponent(axis)) + 1];
}
function settle() {
  for (let a = 0; a < 3; a++) {
    const [lo, hi] = range(a);
    if (!cut.set[a]) cut.pos[a] = Math.round((lo + hi) / 2);
    cut.pos[a] = Math.min(hi, Math.max(lo, cut.pos[a]));
  }
  // what stays: below the height seen from the top, behind the cut seen from the front, left of it seen from the right
  const n = new THREE.Vector3().setComponent(cut.axis, (cut.axis === 1 ? 1 : -1) * (cut.flip ? -1 : 1));
  plane.setFromNormalAndCoplanarPoint(n, new THREE.Vector3().setComponent(cut.axis, cut.pos[cut.axis]));
}
/** Is this point in the part of the layout that the cut has taken away? */
export const cutHides = (p) => cut.on && plane.distanceToPoint(p) < 0;

function makeCap(t, scene) {
  // Count the walls of the part in front of and behind the cut plane for every pixel; where they do not cancel,
  // the plane is inside material, and a flat sheet in the part's colour is drawn there.
  const tally = (side, op) => new THREE.Mesh(t.geometry, new THREE.MeshBasicMaterial({
    depthWrite: false, depthTest: false, colorWrite: false, side, clippingPlanes: [plane],
    stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, stencilFail: op, stencilZFail: op, stencilZPass: op,
  }));
  const back = tally(THREE.BackSide, THREE.IncrementWrapStencilOp), front = tally(THREE.FrontSide, THREE.DecrementWrapStencilOp);
  t.group.add(back, front);
  const cap = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({
    roughness: 0.9, metalness: 0, side: THREE.DoubleSide,
    stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc, stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
  }));
  cap.onAfterRender = (renderer) => renderer.clearStencil();
  scene.add(cap);
  return { back, front, cap, group: t.group };
}
function dropCap(id) {
  const c = caps.get(id);
  if (!c) return;
  c.group.remove(c.back, c.front);
  c.cap.parent?.remove(c.cap);
  for (const o of [c.back, c.front, c.cap]) o.material.dispose();
  c.cap.geometry.dispose();
  caps.delete(id);
}
/** A part was unloaded: its cut face goes with it. */
export const forget = dropCap;

/** Bring the 3D view and the slices in line with the cut settings and with where the parts are now. */
export function applyCut() {
  const gl = ctx?.gl();
  if (!gl) return;
  settle();
  const planes = cut.on ? [plane] : [], box = ctx.allBox(), size = box.isEmpty() ? 100 : box.getSize(new THREE.Vector3()).length() * 4;
  const mid = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
  let i = 0;
  for (const [id, t] of ctx.things) {
    t.mesh.material.clippingPlanes = planes;
    if (t.edges) { t.edges.material.clippingPlanes = planes; t.edges.material.needsUpdate = true; }
    let c = caps.get(id);
    if (c && c.group !== t.group) { dropCap(id); c = null; }
    if (cut.on && !c) caps.set(id, (c = makeCap(t, gl.scene)));
    if (!c) continue;
    const show = cut.on && t.group.visible && !t.item.ghost; // a see-through part stays a shell
    c.back.visible = c.front.visible = c.cap.visible = show;
    c.back.renderOrder = c.front.renderOrder = 10 + i;
    c.cap.renderOrder = 10 + i + 0.5;
    c.cap.material.color.set(t.item.color).multiplyScalar(0.62);
    plane.projectPoint(mid, c.cap.position);
    c.cap.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), plane.normal.clone().negate());
    c.cap.scale.setScalar(size);
    i++;
  }
  for (const id of [...caps.keys()]) if (!ctx.things.has(id)) dropCap(id);
  // an outline of where the cut is
  if (!frame) {
    frame = new THREE.LineLoop(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3)), new THREE.LineBasicMaterial({ depthTest: false, transparent: true, opacity: 0.85 }));
    frame.renderOrder = 7;
    frame.frustumCulled = false;
    gl.scene.add(frame);
  }
  frame.visible = cut.on && !box.isEmpty();
  if (frame.visible) {
    const [iu, iv] = SLICE_AXES[cut.axis], p = frame.geometry.attributes.position, lo = box.min.clone().subScalar(3), hi = box.max.clone().addScalar(3);
    [[lo, lo], [hi, lo], [hi, hi], [lo, hi]].forEach(([u, v], k) => {
      const q = new THREE.Vector3().setComponent(cut.axis, cut.pos[cut.axis]).setComponent(iu, u.getComponent(iu)).setComponent(iv, v.getComponent(iv));
      p.setXYZ(k, q.x, q.y, q.z);
    });
    p.needsUpdate = true;
    frame.material.color.set(AXC[cut.axis]);
  }
  bar();
  queueSlices();
}

// ------------------------------------------------------------------- the bar
function bar() {
  const [lo, hi] = range(cut.axis), v = cut.pos[cut.axis];
  for (const b of document.querySelectorAll('#cut-axis button')) b.classList.toggle('on', +b.dataset.axis === (cut.on ? cut.axis : -1));
  for (const b of document.querySelectorAll('#cut-panes button')) b.classList.toggle('on', +b.dataset.panes === cut.panes);
  for (const el of document.querySelectorAll('#lay-cut .when-on')) el.hidden = !cut.on; // each flat slice has its own position box
  $('#cut-flip').classList.toggle('on', cut.flip);
  const s = $('#cut-pos'), n = $('#cut-num');
  s.min = lo; s.max = hi; s.step = 0.5;
  if (document.activeElement !== n) n.value = v;
  s.value = v;
  $('#cut-at').textContent = `${VIEW[cut.axis].across} =`;
  $('#cut-at').style.color = AXC[cut.axis];
}
function setPos(axis, v) {
  if (!Number.isFinite(v)) return;
  const [lo, hi] = range(axis);
  cut.pos[axis] = Math.min(hi, Math.max(lo, Math.round(v * 100) / 100));
  cut.set[axis] = true;
  ctx.refresh();
}

// ------------------------------------------------------------------- slices
const panes = new Map(); // axis -> { el, svg, parts: [{ id, name, segs }], k }
let queued = false;
function queueSlices() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; drawSlices(); });
}
function layoutPanes() {
  const want = cut.panes === 3 ? [2, 1, 0] : cut.panes === 1 ? [cut.axis] : [], view = $('#lay-view');
  if (want.join() === [...panes.keys()].join()) return;
  for (const p of panes.values()) p.el.remove();
  panes.clear();
  view.className = `s${want.length}`;
  for (const axis of want) {
    const el = document.createElement('div');
    el.className = 'slice';
    el.dataset.axis = axis;
    const pick = want.length === 1 ? `<span class="seg sl-pick">${[2, 1, 0].map((a) => `<button data-pick="${a}" class="${a === axis ? 'on' : ''}" title="Show the ${VIEW[a].name.toLowerCase()} slice (${VIEW[a].pair})">${VIEW[a].name}</button>`).join('')}</span>` : `<b style="color:${AXC[axis]}" title="Cut the 3D view open along this slice">${VIEW[axis].name} (${VIEW[axis].pair})</b>`;
    el.innerHTML = `<div class="sl-head">${pick}<span class="muted">cut at ${VIEW[axis].across} =</span><input type="number" step="0.5" aria-label="Cut position in mm"><span class="muted">mm</span></div><svg xmlns="http://www.w3.org/2000/svg"></svg><div class="sl-foot"><span class="sl-read"></span><span class="sl-tip muted">Squares are 10 mm · point at a gap or a wall to read it · scroll to move the cut</span></div>`;
    view.append(el);
    panes.set(axis, { el, svg: el.querySelector('svg'), parts: [], k: 1 });
  }
}
function drawSlices() {
  if (!ctx?.gl()) return;
  layoutPanes();
  for (const [axis, p] of panes) drawPane(axis, p);
}
function drawPane(axis, p) {
  const [iu, iv] = SLICE_AXES[axis], box = ctx.allBox(), inp = p.el.querySelector('input');
  if (document.activeElement !== inp) inp.value = cut.pos[axis];
  p.el.classList.toggle('cur', cut.on && cut.axis === axis);
  const W = p.svg.clientWidth || 300, H = p.svg.clientHeight || 300;
  if (box.isEmpty()) { p.svg.innerHTML = ''; p.parts = []; return; }
  let u0 = box.min.getComponent(iu), u1 = box.max.getComponent(iu), v0 = box.min.getComponent(iv), v1 = box.max.getComponent(iv);
  const pad = Math.max(u1 - u0, v1 - v0) * 0.08 + 4;
  u0 -= pad; u1 += pad; v0 -= pad; v1 += pad;
  // widen the shorter side so the drawing fills the pane and one square is the same size both ways
  const k = Math.max((u1 - u0) / W, (v1 - v0) / H), du = (W * k - (u1 - u0)) / 2, dv = (H * k - (v1 - v0)) / 2;
  u0 -= du; u1 += du; v0 -= dv; v1 += dv;
  p.k = k;
  p.box = [u0, v0, u1, v1];
  p.svg.setAttribute('viewBox', `${u0} ${-v1} ${u1 - u0} ${v1 - v0}`);
  let grid = '', bold = '';
  for (let x = Math.ceil(u0 / 10) * 10; x <= u1; x += 10) (x % 50 === 0 ? (bold += `M${x} ${v0}V${v1}`) : (grid += `M${x} ${v0}V${v1}`));
  for (let y = Math.ceil(v0 / 10) * 10; y <= v1; y += 10) (y % 50 === 0 ? (bold += `M${u0} ${y}H${u1}`) : (grid += `M${u0} ${y}H${u1}`));
  p.parts = [];
  let shapes = '';
  for (const t of ctx.things.values()) {
    if (!t.group.visible) continue;
    const segs = slice(t.body, poseMatrix(t.item), axis, cut.pos[axis]);
    if (!segs.length) continue;
    p.parts.push({ id: t.item.id, name: t.item.name, segs });
    const d = outlines(segs).map((l) => `M${l.map((q) => `${+q[0].toFixed(3)} ${+q[1].toFixed(3)}`).join('L')}${l.closed ? 'Z' : ''}`).join('');
    shapes += `<path d="${d}" fill="${esc(t.item.color)}" fill-opacity="${t.item.ghost ? 0.12 : 0.5}" fill-rule="evenodd" stroke="${esc(t.item.color)}" stroke-width="1.6"${t.item.ghost ? ' stroke-dasharray="4 3"' : ''}/>`;
  }
  const f = 11 * k, cross = cut.panes === 3
    ? `<line class="x" data-axis="${iu}" x1="${cut.pos[iu]}" x2="${cut.pos[iu]}" y1="${v0}" y2="${v1}" stroke="${AXC[iu]}"/><line class="x" data-axis="${iv}" x1="${u0}" x2="${u1}" y1="${cut.pos[iv]}" y2="${cut.pos[iv]}" stroke="${AXC[iv]}"/>` : '';
  p.svg.innerHTML = `<g transform="scale(1,-1)"><path class="grid" d="${grid}"/><path class="grid bold" d="${bold}"/>${shapes}${cross}<g class="meas"></g></g>
    <text x="${u0 + 8 * k}" y="${-v0 - 8 * k}" font-size="${f}" fill="${AXC[iu]}">${'XYZ'[iu]} →</text><text x="${u0 + 8 * k}" y="${-v0 - 24 * k}" font-size="${f}" fill="${AXC[iv]}">${'XYZ'[iv]} ↑</text>
    ${p.parts.length ? '' : `<text x="${(u0 + u1) / 2}" y="${-(v0 + v1) / 2}" font-size="${f * 1.1}" text-anchor="middle" class="none">The cut passes through nothing here</text>`}`;
}

/** Where the pointer is in a slice, in mm. */
function at(p, e) {
  const r = p.svg.getBoundingClientRect(), [u0, , , v1] = p.box;
  return [u0 + (e.clientX - r.left) * p.k, v1 - (e.clientY - r.top) * p.k];
}
/**
 * The free space or the material the pointer is in, measured straight across and straight up and down:
 * between the two outlines either side of it. In a gap that is the gap; inside a part it is the wall thickness.
 */
function span(p, u, v, along) {
  let lo = -Infinity, hi = Infinity, inside = false, name = '';
  const a = along, b = 1 - along, c = [u, v];
  for (const part of p.parts) {
    let left = 0;
    const s = part.segs;
    for (let i = 0; i < s.length; i += 4) {
      const p1 = [s[i], s[i + 1]], p2 = [s[i + 2], s[i + 3]];
      if (p1[b] > c[b] === p2[b] > c[b]) continue;
      const x = p1[a] + ((c[b] - p1[b]) / (p2[b] - p1[b])) * (p2[a] - p1[a]);
      if (x < c[a]) { left++; if (x > lo) lo = x; } else if (x < hi) hi = x;
    }
    if (left & 1) { inside = true; name = part.name; }
  }
  return Number.isFinite(lo) && Number.isFinite(hi) ? { lo, hi, inside, name } : null;
}
function measure(p, e) {
  const [u, v] = at(p, e), g = p.svg.querySelector('.meas'), read = p.el.querySelector('.sl-read'), [iu, iv] = SLICE_AXES[+p.el.dataset.axis];
  if (!g) return;
  const h = span(p, u, v, 0), w = span(p, u, v, 1), f = 11 * p.k, t = 5 * p.k;
  let s = '';
  const label = (x, y, text, cls) => `<g transform="scale(1,-1)"><text x="${x}" y="${-y}" font-size="${f}" class="${cls}" text-anchor="middle" paint-order="stroke">${text}</text></g>`;
  if (h) s += `<path class="${h.inside ? 'wall' : 'gap'}" d="M${h.lo} ${v}H${h.hi}M${h.lo} ${v - t}v${2 * t}M${h.hi} ${v - t}v${2 * t}"/>${label((h.lo + h.hi) / 2, v + 7 * p.k, mm(h.hi - h.lo), h.inside ? 'wall' : 'gap')}`;
  if (w) s += `<path class="${w.inside ? 'wall' : 'gap'}" d="M${u} ${w.lo}V${w.hi}M${u - t} ${w.lo}h${2 * t}M${u - t} ${w.hi}h${2 * t}"/>${label(u + 16 * p.k, (w.lo + w.hi) / 2 - 4 * p.k, mm(w.hi - w.lo), w.inside ? 'wall' : 'gap')}`;
  g.innerHTML = s;
  const what = (m) => (m ? `${m.inside ? 'wall' : 'gap'} ${mm(m.hi - m.lo)} mm` : '');
  const on = (h || w)?.inside ? (h?.name || w?.name) : '';
  read.textContent = `${on ? `${on}   ` : ''}${'XYZ'[iu]} ${mm(u)}  ${'XYZ'[iv]} ${mm(v)}${h ? `   ↔ ${what(h)}` : ''}${w ? `   ↕ ${what(w)}` : ''}`;
}

// -------------------------------------------------------------------- events
export function initCut(c) {
  ctx = c;
  $('#lay-cut').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'cut-flip') cut.flip = !cut.flip;
    else if (b.dataset.axis) { cut.on = +b.dataset.axis >= 0; if (cut.on) cut.axis = +b.dataset.axis; }
    else if (b.dataset.panes) { cut.panes = +b.dataset.panes; layoutPanes(); ctx.refit(); } // the 3D view changes size: keep everything in it
    else return;
    ctx.refresh();
  });
  $('#cut-pos').addEventListener('input', (e) => setPos(cut.axis, +e.target.value));
  $('#cut-num').addEventListener('change', (e) => setPos(cut.axis, parseFloat(e.target.value)));
  const view = $('#lay-view');
  const paneOf = (e) => { const el = e.target.closest?.('.slice'); return el ? panes.get(+el.dataset.axis) : null; };
  view.addEventListener('change', (e) => { const p = paneOf(e); if (p && e.target.matches('input')) setPos(+p.el.dataset.axis, parseFloat(e.target.value)); });
  view.addEventListener('click', (e) => {
    const p = paneOf(e), pick = e.target.closest('[data-pick]');
    if (p && pick) { cut.axis = +pick.dataset.pick; ctx.refresh(); }
    else if (p && e.target.closest('.sl-head b')) { cut.axis = +p.el.dataset.axis; cut.on = true; ctx.refresh(); }
  });
  view.addEventListener('wheel', (e) => {
    const p = paneOf(e);
    if (!p || e.target.closest('input')) return;
    e.preventDefault();
    const axis = +p.el.dataset.axis;
    setPos(axis, cut.pos[axis] - Math.sign(e.deltaY) * (e.shiftKey ? 5 : 0.5));
  }, { passive: false });
  // in the three-slice layout the coloured lines show where the other two cuts are: drag one to move that cut
  let pull = null;
  view.addEventListener('pointerdown', (e) => {
    const p = paneOf(e);
    if (!p || !e.target.closest('svg') || cut.panes !== 3) return;
    const [u, v] = at(p, e), [iu, iv] = SLICE_AXES[+p.el.dataset.axis], du = Math.abs(u - cut.pos[iu]) / p.k, dv = Math.abs(v - cut.pos[iv]) / p.k;
    if (Math.min(du, dv) > 7) return;
    pull = { p, axis: du <= dv ? iu : iv, k: du <= dv ? 0 : 1 };
    p.svg.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  view.addEventListener('pointermove', (e) => {
    if (pull) return setPos(pull.axis, Math.round(at(pull.p, e)[pull.k] * 2) / 2);
    const p = paneOf(e);
    if (p && e.target.closest('svg') && p.box) measure(p, e);
  });
  const end = () => { pull = null; };
  view.addEventListener('pointerup', end);
  view.addEventListener('pointercancel', end);
  view.addEventListener('pointerleave', (e) => { if (e.target.tagName === 'svg' || e.target === view) for (const p of panes.values()) { const g = p.svg.querySelector('.meas'); if (g) g.innerHTML = ''; p.el.querySelector('.sl-read').textContent = ''; } }, true);
  new ResizeObserver(queueSlices).observe(view);
}
/** A new job: start with nothing cut. */
export function resetCut() {
  Object.assign(cut, { on: false, axis: 2, flip: false, pos: [0, 0, 0], set: [false, false, false], panes: 0 });
  for (const id of [...caps.keys()]) dropCap(id);
}
