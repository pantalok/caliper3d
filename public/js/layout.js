// The 3D layout of a job: the real parts you have (as STL or STEP files) and the parts being designed around them,
// all in one space measured in millimetres with Z up and the floor at Z = 0.
// Each part keeps a pose ({ pos, rot } as in fit.js), so the chat and the fit checks see exactly what is on screen.
// Saved in the job as job.scene.items; added files are copied into the job's "components" folder as STL.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { buildTopology } from './analysis.js';
import { poseMatrix, poseFrom, makeBody, collide, gaps, gapLines, clearance, printCheck } from './fit.js';
import { initCut, applyCut, resetCut, forget as forgetCut, cutHides, cut } from './cut.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const HAVE = ['#8fb4d9', '#7ee081', '#b197fc', '#63e6be', '#f783ac', '#4cc9f0', '#ffd43b', '#c0a080'], MAKE = ['#ffb224', '#ff8f3d', '#ffd166', '#f4a259'];
const UNIT = { mm: 1, cm: 10, m: 1000, in: 25.4 };
const CAD = { step: 'step', stp: 'step', iges: 'iges', igs: 'iges', brep: 'brep' };
const ext = (name) => name.toLowerCase().split('.').pop();
const ICON = {
  eye: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M1 8s2.6-4.5 7-4.5S15 8 15 8s-2.6 4.5-7 4.5S1 8 1 8z" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="8" r="2.1" fill="currentColor"/></svg>',
  off: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M1 8s2.6-4.5 7-4.5S15 8 15 8s-2.6 4.5-7 4.5S1 8 1 8z" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".45"/><path d="M2.5 13.5l11-11" stroke="currentColor" stroke-width="1.5"/></svg>',
  ghost: '<svg viewBox="0 0 16 16" width="14" height="14"><rect x="2.5" y="2.5" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.4 1.8"/></svg>',
};

let host = null; // { job(), dir(), dirty(), toast(msg, ok), busy(text), models(), refresh(), measure(path) } given by job.js
let gl = null; // renderer, scene, camera and controls, made the first time the layout is shown
const things = new Map(); // item id -> { item, geometry, body, group, mesh, edges, size }
let selected = null, solo = null, found = [];
let active = false; // the last click was in the layout, so its keys (arrows, undo, delete) belong to it
let snapOn = true;
let xray = false; // every part see-through except the picked one: look at one part with its neighbours still around it
let hover = []; // ids of the parts a row of a list is pointing at
const ghostNow = (it) => !!it.ghost || (xray && it.id !== selected);
const SNAP = 1; // mm
const broken = new Map(); // item id -> why its file could not be read

const items = () => { const j = host.job(); j.scene ||= { items: [] }; j.scene.items ||= []; return j.scene.items; };
const item = (id) => items().find((i) => i.id === id);
const uid = () => Math.random().toString(36).slice(2, 8);
const SKIP = /\.print\.stl$|^(tmp|temp|check|probe|test)[-_ ]/i; // print copies and the chat's throwaway test pieces are not parts of the layout
/** The file a part is drawn from: its own, or the kept version of it that is being looked at. */
const fileOf = (it) => (it.show && it.versions?.find((v) => v.n === it.show)?.file) || it.file;
const stampOf = (it) => `${fileOf(it)}|${it.unit}|${it.rev || 0}`; // when this changes, the part's file has to be read again
const shownNow = (it) => (solo ? it.id === solo : !it.hidden);
const mm = (v) => String(Math.round(v * 10) / 10);

// A part boxed on the photos and its 3D shape in the layout are one part: one name, one colour, wherever it is shown.
// The item in the layout points at the part of the photos with item.part.
const pparts = () => host.parts?.() || [];
const ppart = (id) => pparts().find((p) => p.id === id);
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const shapeless = () => pparts().filter((p) => p.role !== 'make' && !items().some((i) => i.part === p.id)); // on the photos, not in the layout yet
function linkParts() {
  const taken = new Set(items().map((i) => i.part).filter(Boolean));
  for (const it of items()) {
    if (it.part && !ppart(it.part)) delete it.part;
    if (!it.part && !it.nolink && it.role !== 'make') { // the same name on the photos: the same part
      const p = pparts().find((q) => !taken.has(q.id) && q.name.trim() && same(q.name, it.name));
      if (p) { it.part = p.id; taken.add(p.id); }
    }
    const p = it.part && ppart(it.part);
    if (p) { if (p.name.trim()) it.name = p.name.trim(); if (p.color) it.color = p.color; }
  }
}
let linkTo = null; // the part of the photos that the next added file is the shape of

// ------------------------------------------------------------ stand-in blocks
// A part with no 3D file gets a plain box or cylinder of its measured size: enough to design around.
/** A typed size in millimetres: "5.2 cm" -> 52. */
function toMm(v) {
  const m = String(v).match(/(\d+(?:\.\d+)?)\s*(mm|cm|in|ft|m)?/i);
  return m ? Number(m[1]) * { mm: 1, cm: 10, in: 25.4, ft: 304.8, m: 1000 }[(m[2] || 'mm').toLowerCase()] : null;
}
/** The block a part's hand-measured sizes suggest, going by what each size is called: { shape, size: [x, y, z] }. */
function guessBlock(p) {
  const d = (p?.dims || []).map((x) => ({ v: toMm(x.value), l: x.label.toLowerCase() })).filter((x) => x.v > 0);
  const find = (re) => d.find((x) => re.test(x.l))?.v;
  const dia = find(/diam|outer|outside|\bod\b|ø/), len = find(/length|long/), wid = find(/width|wide/), hei = find(/height|tall|high|thick|depth|deep/);
  if (dia && !wid) return { shape: 'cyl', size: [dia, dia, len ?? hei ?? ''] };
  const rest = d.map((x) => x.v).filter((v) => ![len, wid, hei].includes(v)).sort((a, b) => b - a);
  return { shape: 'box', size: [len ?? rest.shift() ?? '', wid ?? rest.shift() ?? '', hei ?? rest.shift() ?? ''] };
}
/** The triangles of a block, standing on the floor with its lowest corner at 0, 0, 0. */
function blockShape({ shape, size: [x, y, z] }) {
  const g = shape === 'cyl' ? new THREE.CylinderGeometry(x / 2, x / 2, z, 72).rotateX(Math.PI / 2).translate(x / 2, x / 2, z / 2) : new THREE.BoxGeometry(x, y, z).translate(x / 2, y / 2, z / 2);
  const flat = g.toNonIndexed(), pos = flat.attributes.position.array;
  g.dispose(); flat.dispose();
  return pos;
}
/**
 * A hand-measured size against the 3D model: which of the model's three overall sizes it agrees with, if any.
 * Only sizes that are named as an overall size (length, width, height, thickness, diameter) are expected to agree;
 * others (a hole spacing, a plug) get a tick when they happen to match and no remark when they do not.
 * Returns { ok: 'X' } | { off: text } | null.
 */
function handVsModel(d, size) {
  const v = toMm(d.value);
  if (!(v > 0)) return null;
  const s = [size.x, size.y, size.z], tol = (m) => Math.max(0.5, m * 0.02), near = s.map((m, i) => ({ i, m, e: Math.abs(m - v) })).sort((a, b) => a.e - b.e)[0];
  if (near.e <= tol(near.m)) return { ok: 'XYZ'[near.i], m: near.m };
  if (!/length|long|width|wide|height|tall|high|thick|diam|outer|overall/i.test(d.label)) return null;
  // the same number in another unit is a model saved in the wrong unit, not a wrong measurement
  for (const [k, u] of [[25.4, 'inches'], [10, 'cm'], [0.1, 'a tenth'], [1000, 'metres'], [1 / 25.4, 'inches read as mm']]) if (s.some((m) => Math.abs(m * k - v) <= tol(v))) return { off: `model looks ${k > 1 ? `${k}× too small` : `${Math.round(1 / k * 10) / 10}× too big`}: check “File is in” under More`, unit: true };
  return { off: `model: ${s.map(mm).join(' × ')}` };
}
let blockFor = null; // what the open form is for: { part } a part of the photos, { item } a block to change, or {} a new one
function openBlock(target = {}) {
  blockFor = target;
  const it = target.item, p = ppart(target.part || it?.part), b = it?.block || (p ? guessBlock(p) : { shape: 'box', size: ['', '', ''] });
  $('#blk-title').textContent = it ? `Sizes of ${it.name}` : p ? `A block for ${p.name || 'this part'}` : 'A block from sizes';
  $('#blk-why').hidden = !!it;
  $('#blk-name').value = it?.name || p?.name || '';
  $('#blk-name').disabled = !!(it || p);
  [0, 1, 2].forEach((i) => { $(`#blk-${i}`).value = b.size[i] === '' ? '' : Math.round(b.size[i] * 100) / 100; });
  const hand = (p?.dims || []).filter((d) => d.value.trim());
  $('#blk-hand').hidden = !hand.length;
  $('#blk-hand').textContent = hand.length ? `You measured: ${hand.map((d) => `${d.value} ${d.label}`.trim()).join(' · ')}` : '';
  $('#blk-ok').textContent = it ? 'Change the block' : 'Add the block';
  $('#blk-msg').textContent = '';
  blockForm(b.shape);
  $('#lay-block').showModal();
  (it || p ? $('#blk-0') : $('#blk-name')).focus();
}
function blockForm(shape) {
  for (const b of document.querySelectorAll('#blk-shape button')) b.classList.toggle('on', b.dataset.shape === shape);
  $('#blk-l0').textContent = shape === 'cyl' ? 'Diameter' : 'Length (X)';
  $('#blk-w1').hidden = shape === 'cyl';
}
async function saveBlock() {
  const shape = document.querySelector('#blk-shape button.on').dataset.shape, v = [0, 1, 2].map((i) => parseFloat($(`#blk-${i}`).value));
  if (shape === 'cyl') v[1] = v[0];
  const name = $('#blk-name').value.trim();
  if (!name) return ($('#blk-msg').textContent = 'Give it a name.');
  if (!v.every((x) => x > 0 && x < 5000)) return ($('#blk-msg').textContent = 'Type every size in mm.');
  const block = { shape, size: v }, target = blockFor;
  $('#lay-block').close();
  try {
    host.busy('Making the block…');
    let it = target.item, file = it?.file;
    if (!file) {
      const base = name.replace(/[^\w .-]+/g, '_').replace(/^[^\w]+/, '').slice(0, 60) || 'part';
      file = `components/${base}-block.stl`;
      for (let n = 2; items().some((i) => i.file === file) || found.includes(file); n++) file = `components/${base}-block-${n}.stl`;
    }
    const r = await fetch(`api/save?dir=${encodeURIComponent(host.dir())}&name=${encodeURIComponent(file)}`, { method: 'POST', headers: { 'X-Caliper': '1' }, body: toSTL(blockShape(block), null) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
    if (it) it.rev = Date.now(); // same part, new shape: it stays where it is
    else {
      it = addItem(file, 'have');
      it.name = name;
      if (target.part && ppart(target.part)) it.part = target.part;
    }
    it.block = block;
    await sync();
    detail();
  } catch (e) {
    host.toast(`Could not make the block: ${e.message}`);
  } finally {
    host.busy(false);
  }
}
$('#lay-block form').addEventListener('submit', (e) => { e.preventDefault(); saveBlock(); });
$('#blk-cancel').addEventListener('click', () => $('#lay-block').close());
$('#blk-shape').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) blockForm(b.dataset.shape); });
$('#lay-block').addEventListener('keydown', (e) => e.stopPropagation()); // typing a size is not a key for the layout
$('#lay-block-btn').addEventListener('click', () => openBlock());

// ------------------------------------------------------------------ scene
function setup() {
  if (gl) return;
  const canvas = $('#lay-gl'), view = $('#lay-stage');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true, stencil: true }); // stencil: for the filled faces of a cut
  renderer.localClippingEnabled = true;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.5, 20000);
  camera.up.set(0, 0, 1);
  camera.position.set(140, -180, 120);
  const hemi = new THREE.HemisphereLight(0xffffff, 0x5a6272, 1.9);
  hemi.position.set(0, 0, 1);
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  scene.add(hemi, key, key.target);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = false;
  controls.zoomToCursor = true;
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
  controls.addEventListener('change', draw);
  const axes = new THREE.AxesHelper(12);
  axes.material.depthTest = false;
  axes.renderOrder = 5;
  scene.add(axes);
  gl = { renderer, scene, camera, controls, key, grid: null, dirty: false, W: 1, H: 1 };
  new ResizeObserver(resize).observe(view);

  // A click picks the part under the pointer. Dragging the picked part moves it; dragging anything else turns the view,
  // so a box around everything never gets in the way of looking around.
  let down = null;
  canvas.addEventListener('pointerdown', (e) => {
    down = { x: e.clientX, y: e.clientY };
    if (e.button || tool) return; // with the caliper on, clicks measure and nothing moves
    const hit = hitAt(e.clientX, e.clientY), it = hit && item(hit.id);
    if (!it || it.id !== selected || it.lock) return;
    controls.enabled = false;
    canvas.setPointerCapture(e.pointerId);
    drag = { it, from: [...it.pos], point: hit.point.clone(), lift: e.shiftKey, min: boxOf(things.get(it.id)).min.clone(), moved: false };
    hint('');
  }, true);
  canvas.addEventListener('pointermove', (e) => {
    if (drag) return dragTo(e);
    if (e.buttons) return hint('');
    if (tool) { const h = hitAt(e.clientX, e.clientY); if (calFrom) { calTo = h ? snapPoint(h) : null; drawMeasures(); } return hint(''); }
    const hit = hitAt(e.clientX, e.clientY), it = hit && item(hit.id);
    canvas.style.cursor = it && it.id === selected && !it.lock ? 'move' : '';
    hint(it ? (it.id === selected ? (it.lock ? `${it.name} (locked)` : '') : it.name) : '', e);
  });
  const up = (e) => {
    if (drag) {
      const d = drag;
      drag = null;
      controls.enabled = true;
      if (d.moved) { commit(); detail(); }
      return;
    }
    if (!down || e.type !== 'pointerup' || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5 || e.button) return;
    if (tool === 'mark') return markClick(hitAt(e.clientX, e.clientY));
    if (tool) return caliperClick(hitAt(e.clientX, e.clientY));
    select(hitAt(e.clientX, e.clientY)?.id);
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('pointerleave', () => hint(''));
  gl.marks = new THREE.Group();
  scene.add(gl.marks);
}
let drag = null;
const plane = new THREE.Plane(), spot = new THREE.Vector3();
/** Move the picked part with the pointer: across the floor, or straight up and down with Shift held. */
function dragTo(e) {
  aim(e.clientX, e.clientY);
  const d = drag, delta = new THREE.Vector3();
  if (d.lift) {
    const n = gl.camera.getWorldDirection(new THREE.Vector3()).setZ(0);
    if (n.lengthSq() < 1e-6) return; // looking straight down: there is no up on screen
    plane.setFromNormalAndCoplanarPoint(n.normalize(), d.point);
    if (!ray.ray.intersectPlane(plane, spot)) return;
    delta.z = spot.z - d.point.z;
  } else {
    plane.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 0, 1), d.point);
    if (!ray.ray.intersectPlane(plane, spot)) return;
    delta.set(spot.x - d.point.x, spot.y - d.point.y, 0);
  }
  // snapping works on the part's lowest corner, so parts line up on the same millimetres whatever their own zero is
  if (snapOn && !e.altKey) for (const k of d.lift ? ['z'] : ['x', 'y']) delta[k] = Math.round((d.min[k] + delta[k]) / SNAP) * SNAP - d.min[k];
  d.it.pos = [d.from[0] + delta.x, d.from[1] + delta.y, d.from[2] + delta.z].map((v) => Math.round(v * 1e3) / 1e3);
  d.moved = true;
  apply();
  live();
  if (!slowFit) queueFit();
}
function resize() {
  if (!gl) return;
  const view = $('#lay-stage'), W = view.clientWidth, H = view.clientHeight;
  if (!W || !H) return;
  gl.W = W; gl.H = H;
  gl.renderer.setSize(W, H, false);
  gl.camera.aspect = W / H;
  gl.camera.updateProjectionMatrix();
  draw();
}
function draw() {
  if (!gl || gl.dirty) return;
  gl.dirty = true;
  requestAnimationFrame(() => {
    gl.dirty = false;
    const { camera, controls, key } = gl, d = camera.position.distanceTo(controls.target) || 1;
    const r = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0), u = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    key.position.copy(camera.position).addScaledVector(r, -0.35 * d).addScaledVector(u, 0.45 * d);
    key.target.position.copy(controls.target);
    gl.renderer.render(gl.scene, camera);
    placeLabels();
  });
}
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
function aim(x, y) {
  const r = $('#lay-gl').getBoundingClientRect();
  ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, gl.camera);
}
/** The part under the pointer and the point on it: { id, point }, or null. */
function hitAt(x, y) {
  aim(x, y);
  ray.firstHitOnly = !cut.on; // with the view cut open, the first thing hit may be in the part that was cut away
  const hit = ray.intersectObjects([...things.values()].filter((t) => t.group.visible).map((t) => t.mesh), false).find((h) => !cutHides(h.point));
  return hit ? { id: hit.object.userData.id, point: hit.point, raw: hit } : null;
}
function hint(text, e) {
  const el = $('#lay-tip');
  el.hidden = !text;
  if (!text) return;
  const r = $('#lay-stage').getBoundingClientRect();
  el.textContent = text;
  el.style.left = `${e.clientX - r.left + 14}px`;
  el.style.top = `${e.clientY - r.top + 14}px`;
}

/** The space a part takes up in the layout. */
function boxOf(t) {
  return t.geometry.boundingBox.clone().applyMatrix4(poseMatrix(t.item));
}
function allBox(only = (t) => t.group.visible) {
  const box = new THREE.Box3();
  for (const t of things.values()) if (only(t)) box.union(boxOf(t));
  return box;
}
/** Floor grid in 10 mm squares, big enough for everything on it. */
function floor() {
  const box = allBox(() => true), size = box.isEmpty() ? 100 : Math.max(Math.abs(box.min.x), Math.abs(box.max.x), Math.abs(box.min.y), Math.abs(box.max.y));
  const half = Math.max(100, Math.ceil((size * 1.4) / 50) * 50);
  const low = Math.min(0, box.isEmpty() ? 0 : box.min.z) - 0.02; // a box designed around parts standing on the floor reaches below it: the grid goes down with it
  if (gl.grid) gl.grid.position.z = low;
  if (gl.grid?.userData.half === half) return;
  if (gl.grid) { gl.scene.remove(gl.grid); gl.grid.geometry.dispose(); gl.grid.material.dispose(); }
  const g = new THREE.GridHelper(half * 2, (half * 2) / 10, 0x5b6676, 0x333b47);
  g.rotation.x = Math.PI / 2;
  g.position.z = low;
  g.material.transparent = true;
  g.material.opacity = 0.6;
  g.material.depthWrite = false;
  g.userData.half = half;
  gl.scene.add(g);
  gl.grid = g;
}
const VIEWS = { iso: [1, -1.3, 0.9], top: [0, -0.001, 1], front: [0, -1, 0], right: [1, 0, 0] };
/** Bring everything into view from a named side, or (name 'same') from where the view is looking now. */
function look(name = 'iso') {
  if (!gl) return;
  let box = allBox();
  if (box.isEmpty()) box = new THREE.Box3(new THREE.Vector3(-40, -40, 0), new THREE.Vector3(40, 40, 30));
  const s = box.getBoundingSphere(new THREE.Sphere()), { camera, controls } = gl;
  const fov = (camera.fov * Math.PI) / 180, fit = Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * camera.aspect));
  const dir = name === 'same' ? camera.position.clone().sub(controls.target).normalize() : new THREE.Vector3(...VIEWS[name]).normalize(), p = new THREE.Vector3();
  let dist = (Math.max(s.radius, 5) / Math.sin(fit / 2)) * 1.08;
  controls.target.copy(s.center);
  // the ball around everything is a loose fit for flat layouts: step in until the corners fill most of the view
  for (let pass = 0; pass < 4; pass++) {
    camera.position.copy(s.center).addScaledVector(dir, dist);
    camera.near = dist / 200;
    camera.far = dist * 40;
    camera.updateProjectionMatrix();
    camera.lookAt(s.center);
    camera.updateMatrixWorld();
    let reach = 0;
    for (let i = 0; i < 8; i++) {
      p.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).project(camera);
      reach = Math.max(reach, Math.abs(p.x), Math.abs(p.y));
    }
    if (!(reach > 0.01)) break;
    dist *= Math.max(reach / 0.78, 0.3);
  }
  camera.position.copy(s.center).addScaledVector(dir, dist);
  camera.near = dist / 200;
  camera.far = dist * 40;
  camera.updateProjectionMatrix();
  controls.update();
  draw();
}

// ------------------------------------------------------------------ parts
let cadWorker = null, cadSeq = 0;
function cadRead(kind, buffer) {
  cadWorker ??= new Worker(new URL('./cad-worker.js', import.meta.url));
  const id = `lay${++cadSeq}`;
  return new Promise((resolve, reject) => {
    const on = (e) => {
      if (e.data.id !== id) return;
      cadWorker.removeEventListener('message', on);
      e.data.error ? reject(new Error(e.data.error)) : resolve(e.data);
    };
    cadWorker.addEventListener('message', on);
    cadWorker.postMessage({ id, kind, buffer }, [buffer]);
  });
}
/** Triangles of an STL, STEP, IGES or BREP file: { positions, normals, index }. */
async function readShape(name, buffer) {
  const e = ext(name);
  if (e === 'stl') {
    const g = new STLLoader().parse(buffer);
    return { positions: g.attributes.position.array, normals: g.attributes.normal?.array ?? null, index: null };
  }
  if (CAD[e]) return cadRead(CAD[e], buffer);
  throw new Error(`.${e} files cannot be used as a 3D part. Use STL or STEP.`);
}
/** A binary STL of a triangle mesh: how every added part is kept in the job, whatever format it came in. */
function toSTL(positions, index) {
  const n = (index ? index.length : positions.length / 3) / 3, buf = new ArrayBuffer(84 + n * 50), v = new DataView(buf);
  v.setUint32(80, n, true);
  for (let t = 0, o = 84; t < n; t++, o += 50) {
    const p = [0, 1, 2].map((k) => { const i = (index ? index[3 * t + k] : 3 * t + k) * 3; return [positions[i], positions[i + 1], positions[i + 2]]; });
    const a = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]], b = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
    const nx = a[1] * b[2] - a[2] * b[1], ny = a[2] * b[0] - a[0] * b[2], nz = a[0] * b[1] - a[1] * b[0], l = Math.hypot(nx, ny, nz) || 1;
    [nx / l, ny / l, nz / l, ...p[0], ...p[1], ...p[2]].forEach((x, i) => v.setFloat32(o + i * 4, x, true));
  }
  return buf;
}

function drop(id) {
  const t = things.get(id);
  if (!t) return;
  forgetCut(id);
  gl?.scene.remove(t.group);
  t.geometry.disposeBoundsTree?.();
  t.geometry.dispose();
  t.mesh.material.dispose();
  t.edges?.geometry.dispose();
  t.edges?.material.dispose();
  things.delete(id);
}
async function load(it) {
  const r = await fetch(`api/file?path=${encodeURIComponent(`${host.dir()}/${fileOf(it)}`)}`);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  const data = await readShape(it.file, await r.arrayBuffer());
  if (!data.positions || data.positions.length < 9) throw new Error('this file has no shape in it');
  if (!item(it.id)) return; // removed while it was loading
  const k = UNIT[it.unit] || 1, positions = k === 1 ? data.positions : data.positions.map((x) => x * k);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  if (data.index) geometry.setIndex(new THREE.BufferAttribute(data.index, 1));
  if (data.normals) geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  else geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  const body = makeBody(geometry);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0.05, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
  mesh.userData.id = it.id;
  const group = new THREE.Group();
  group.matrixAutoUpdate = false;
  group.add(mesh);
  let edges = null;
  if (positions.length / 9 < 600000) {
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.BufferAttribute(buildTopology(positions, data.index).edgeLines, 3));
    edges = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ transparent: true }));
    group.add(edges);
  }
  drop(it.id);
  things.set(it.id, { item: it, loaded: stampOf(it), geometry, body, group, mesh, edges, size: geometry.boundingBox.getSize(new THREE.Vector3()) });
  gl.scene.add(group);
}
/** A new part goes on the floor, to the right of what is already there, so nothing lands inside something else. */
function settle(it) {
  const t = things.get(it.id), b = t.geometry.boundingBox, others = allBox((o) => o !== t);
  const x = others.isEmpty() ? -(b.min.x + b.max.x) / 2 : others.max.x + 10 - b.min.x;
  it.pos = [x, -(b.min.y + b.max.y) / 2, -b.min.z].map((v) => Math.round(v * 100) / 100);
  it.rot = [0, 0, 0];
}
/** Put each part where and how its item says: place, colour, hidden, see-through, picked. */
function apply() {
  if (!gl) return;
  const bad = new Set(clashes.flatMap((c) => [c.a, c.b]));
  for (const t of things.values()) {
    const it = t.item, on = it.id === selected, hit = bad.has(it.id), m = t.mesh.material, g = ghostNow(it), hov = !on && hover.includes(it.id);
    t.ghost = g;
    t.group.matrix.copy(poseMatrix(it));
    t.group.matrixWorldNeedsUpdate = true;
    t.group.visible = shownNow(it);
    m.color.set(it.color);
    m.emissive.set(hit ? 0x6a0f16 : on ? 0x2a1c00 : hov ? 0x123846 : 0x000000);
    m.transparent = g;
    m.opacity = g ? (hov ? 0.5 : 0.24) : 1;
    m.depthWrite = !g;
    m.needsUpdate = true;
    // a see-through part keeps its outline in its own colour, so it still reads as that part
    if (t.edges) { t.edges.material.color.set(hit ? 0xff4d5e : on ? 0xffb224 : hov ? 0x4cc9f0 : g ? it.color : 0x0b0d11); t.edges.material.opacity = on || hit || hov ? 1 : g ? 0.6 : 0.7; }
  }
  floor();
  applyCut();
  draw();
}

let syncing = null;
/** Bring the scene in line with the job: load what is missing, drop what was removed. */
function sync() {
  return (syncing = (syncing || Promise.resolve()).then(async () => {
    for (const [id, t] of [...things]) {
      const it = item(id);
      if (!it || t.loaded !== stampOf(it)) drop(id);
      else t.item = it; // after an undo the job holds fresh copies of the items
    }
    linkParts();
    const missing = items().filter((it) => !things.has(it.id) && !broken.has(it.id));
    for (const it of missing) {
      host.busy(`Reading ${it.name}…`);
      try {
        await load(it);
        if (!it.pos) settle(it);
      } catch (e) {
        broken.set(it.id, String(e.message || e));
      }
    }
    host.busy(false);
    commit();
    apply();
    list();
    detail();
    queueFit(true);
    host.partsShown?.(); // the list of the photos says which parts are in the layout
    if (missing.length) look();
  }));
}

function select(id) {
  selected = id && item(id) ? id : null;
  apply();
  list();
  detail();
  queueFit(true);
}

// ------------------------------------------------------------------- undo
// Every change to the layout is one step: a move, a turn, a rename, a part added or removed.
let undo = [], redo = [], last = '[]';
/** Call after any change: saves the job and remembers the step. */
function commit() {
  const now = JSON.stringify(items());
  if (now === last) return;
  undo.push(last);
  if (undo.length > 200) undo.shift();
  redo = [];
  last = now;
  host.dirty();
  steps();
}
function restore(json) {
  host.job().scene.items = JSON.parse(json);
  last = json;
  if (!item(selected)) selected = null;
  if (!item(solo)) solo = null;
  host.dirty();
  steps();
  sync();
}
const stepBack = () => { if (undo.length) { redo.push(last); restore(undo.pop()); } };
const stepOn = () => { if (redo.length) { undo.push(last); restore(redo.pop()); } };
function steps() {
  $('#lay-undo').disabled = !undo.length;
  $('#lay-redo').disabled = !redo.length;
}

// ------------------------------------------------------------- moving parts
const thing = () => things.get(selected);
/** Turn the picked part a quarter about a layout axis, on the spot (about the middle of the space it takes up). */
function turn(axis, sign = 1) {
  const t = thing();
  if (!t || t.item.lock) return;
  const c = boxOf(t).getCenter(new THREE.Vector3()), r = new THREE.Matrix4().makeRotationAxis(new THREE.Vector3().setComponent(axis, 1), (sign * Math.PI) / 2);
  const m = new THREE.Matrix4().makeTranslation(c.x, c.y, c.z).multiply(r).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z)).multiply(poseMatrix(t.item));
  const low = boxOf(t).min.z;
  Object.assign(t.item, poseFrom(m));
  t.item.pos[2] = Math.round((t.item.pos[2] + low - boxOf(t).min.z) * 1e3) / 1e3; // what stood on something still stands at that height
  changed();
}
function nudge(dx, dy, dz) {
  const t = thing();
  if (!t || t.item.lock) return;
  t.item.pos = [t.item.pos[0] + dx, t.item.pos[1] + dy, t.item.pos[2] + dz].map((v) => Math.round(v * 1e3) / 1e3);
  changed();
}
/** Type where the lowest corner of the part should be. */
function setCorner(axis, value) {
  const t = thing();
  if (!t || !Number.isFinite(value)) return;
  const d = [0, 0, 0];
  d[axis] = value - boxOf(t).min.getComponent(axis);
  nudge(...d);
}
/** How far the picked part can go in a direction ('-x' … '+z') before it meets another part, or the floor going down. */
function roomTo(dir) {
  const t = thing(), m = poseMatrix(t.item);
  let d = null;
  for (const o of things.values()) {
    if (o === t) continue;
    const g = gaps(t.body, m, o.body, poseMatrix(o.item))[dir];
    if (g !== null && (d === null || g < d)) d = g;
  }
  if (dir === '-z' && d === null) { const z = boxOf(t).min.z; if (z >= -1e-6) d = Math.max(z, 0); } // the floor counts only when no part is underneath
  return d;
}
function slide(dir) {
  const t = thing();
  if (!t || t.item.lock) return;
  const d = roomTo(dir);
  if (d === null) return host.toast(dir === '-z' ? 'It is below the floor already.' : 'There is nothing in that direction to slide against.');
  if (d < 1e-4) return host.toast('It is already touching there.', true);
  const k = (dir[0] === '-' ? -1 : 1) * d, i = 'xyz'.indexOf(dir[1]), v = [0, 0, 0];
  v[i] = k;
  nudge(...v);
}
function changed() {
  printBox();
  commit();
  apply();
  list();
  live();
  queueFit(true);
}

// ---------------------------------------------------------------------- fit
// After every change: which parts sink into each other, and how much room the picked part has on each side.
let clashes = [], room = null, fitTimer = 0, slowFit = false;
function queueFit(now) {
  clearTimeout(fitTimer);
  fitTimer = setTimeout(checkFit, now ? 0 : 90);
}
function checkFit() {
  if (!gl) return;
  const t0 = performance.now(), all = [...things.values()].map((t) => ({ t, m: poseMatrix(t.item), box: boxOf(t) }));
  clashes = [];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const a = all[i], b = all[j];
    if (!a.box.intersectsBox(b.box)) continue;
    const c = collide(a.t.body, a.m, b.t.body, b.m);
    if (c.hit) clashes.push({ a: a.t.item.id, b: b.t.item.id, depth: c.depth, at: c.at });
  }
  room = null;
  const t = thing();
  if (t && !drag && all.length > 1 && !clashes.some((c) => c.a === selected || c.b === selected)) {
    room = {};
    for (const dir of ['-x', '+x', '-y', '+y', '-z', '+z']) room[dir] = roomTo(dir);
  }
  slowFit = performance.now() - t0 > 60; // big parts: check when the drag ends, not during it
  // a red ball where each pair is deepest into each other
  for (const o of [...gl.marks.children]) { gl.marks.remove(o); o.geometry.dispose(); o.material.dispose(); }
  for (const c of clashes) {
    if (!c.at) continue;
    const ball = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.8, Math.min(3, c.depth)), 16, 12), new THREE.MeshBasicMaterial({ color: 0xff4d5e, depthTest: false, transparent: true, opacity: 0.9 }));
    ball.position.fromArray(c.at);
    ball.renderOrder = 6;
    gl.marks.add(ball);
  }
  measurePairs();
  drawMeasures();
  table();
  apply();
  list();
  live();
}
const nameOf = (id) => item(id)?.name || 'a part';
function fitChip() {
  const el = $('#lay-fit'), n = things.size;
  el.hidden = n < 2;
  if (n < 2) return;
  const c = clashes[0], tight = show.meas ? near.filter((x) => x.g && x.g.d < want()).length : 0;
  el.className = c ? 'bad' : tight ? 'warn' : 'ok';
  el.textContent = c ? `⚠ ${nameOf(c.a)} and ${nameOf(c.b)} overlap by ${mm(c.depth)} mm${clashes.length > 1 ? `, and ${clashes.length - 1} more` : ''}` : tight ? `✓ No parts overlap · ${tight} gap${tight > 1 ? 's' : ''} under ${want()} mm` : '✓ No parts overlap';
}
const nextColor = (role) => { const pal = role === 'make' ? MAKE : HAVE, used = items().map((i) => i.color); return pal.find((c) => !used.includes(c)) || pal[items().length % pal.length]; };
const pretty = (file) => file.split('/').pop().replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Part';
function addItem(file, role) {
  const it = { id: uid(), name: pretty(file), file, role, color: nextColor(role), unit: 'mm' };
  items().push(it);
  selected = it.id;
  return it; // the step is recorded once it has loaded and found its place (see sync)
}
/** A 3D file that is already in the job folder. An STL is used where it is; other formats get an STL copy in "components". */
async function addFound(file) {
  if (ext(file) === 'stl') {
    const made = file.startsWith('design/'), it = addItem(file, made ? 'make' : 'have');
    if (made) Object.assign(it, { pos: [0, 0, 0], rot: [0, 0, 0], lock: true }); // designed in layout coordinates: it goes where its own numbers put it
    return sync();
  }
  try {
    host.busy(`Reading ${file}…`);
    const r = await fetch(`api/file?path=${encodeURIComponent(`${host.dir()}/${file}`)}`);
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
    await addFiles([new File([await r.arrayBuffer()], file.split('/').pop())]);
  } catch (e) {
    host.busy(false);
    host.toast(`Could not add ${file}: ${e.message}`);
  }
}
/** Files chosen or dropped: each is copied into the job's "components" folder as an STL, then added to the layout. */
async function addFiles(fileList, partId = null) {
  const files = [...fileList].filter((f) => ext(f.name) === 'stl' || CAD[ext(f.name)]);
  if (!files.length) return host.toast('Add 3D files here: STL or STEP (also IGES and BREP).');
  for (const f of files) {
    host.busy(`Adding ${f.name}…`);
    try {
      let bytes = await f.arrayBuffer();
      if (ext(f.name) !== 'stl') { const d = await readShape(f.name, bytes); bytes = toSTL(d.positions, d.index); }
      const base = f.name.replace(/\.[^.]+$/, '').replace(/[^\w .-]+/g, '_').replace(/^[^\w]+/, '').slice(0, 60) || 'part';
      let name = `components/${base}.stl`;
      for (let n = 2; items().some((i) => i.file === name) || found.includes(name); n++) name = `components/${base}-${n}.stl`;
      const r = await fetch(`api/save?dir=${encodeURIComponent(host.dir())}&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'X-Caliper': '1' }, body: bytes });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
      const it = addItem(name, 'have');
      it.name = pretty(f.name);
      if (partId && ppart(partId)) { it.part = partId; partId = null; } // the first file is the shape of the part it was added for
    } catch (e) {
      host.toast(`Could not add ${f.name}: ${e.message}`);
    }
  }
  host.busy(false);
  await sync();
}

// ------------------------------------------------------------------- lists
function row(it) {
  const t = things.get(it.id), hid = solo ? it.id !== solo : it.hidden, hit = clashes.filter((c) => c.a === it.id || c.b === it.id);
  const size = broken.has(it.id) ? `<span class="bad" title="${esc(broken.get(it.id))}">could not be read</span>`
    : hit.length ? `<span class="bad">overlaps ${esc(hit.map((c) => nameOf(c.a === it.id ? c.b : c.a)).join(', '))}</span>`
      : t ? `${mm(t.size.x)} × ${mm(t.size.y)} × ${mm(t.size.z)} mm` : 'reading…';
  return `<li data-id="${it.id}" class="${it.id === selected ? 'sel' : ''}${hid ? ' hid' : ''}${hit.length ? ' clash' : ''}">
    <span class="sw" style="background:${esc(it.color)}"></span>
    <span class="nm"><b>${esc(it.name)}${it.lock ? ' <i title="Locked in place">locked</i>' : ''}${it.part ? ' <i title="The same part as on the photos: one name and one colour for both">photo</i>' : ''}${it.block ? ' <i title="A plain block of the measured size, standing in for the real shape">block</i>' : ''}</b><small>${size}</small></span>
    <button class="ic${solo === it.id ? ' on' : ''}" data-act="solo" title="Show only this part. Click again to bring the others back">Only</button>
    <button class="ic${it.ghost ? ' on' : ''}" data-act="ghost" title="See-through: look past this part at what is inside or behind it">${ICON.ghost}</button>
    <button class="ic" data-act="eye" title="${it.hidden ? 'Show this part' : 'Hide this part'}">${it.hidden ? ICON.off : ICON.eye}</button>
  </li>`;
}
function list() {
  const all = items(), have = all.filter((i) => i.role !== 'make'), make = all.filter((i) => i.role === 'make');
  const bare = shapeless().map((p) => `<li class="noshape" data-part="${p.id}" title="This part is on the photos but has no 3D shape yet">
    <span class="sw" style="border-color:${esc(p.color || '#8f9bab')}"></span>
    <span class="nm"><b>${esc(p.name || 'Unnamed part')}</b><small>no 3D shape yet</small></span>
    <button class="mini" data-shape="block" title="No 3D file of it? Make a plain block from the sizes you measured">Block…</button><button class="mini" data-shape="file" title="Choose the STL or STEP file of this part">File…</button>
  </li>`).join('');
  $('#lay-bare').innerHTML = bare;
  $('#lay-bare-box').hidden = !bare;
  if (bare && !all.length) $('#lay-bare-box').open = true; // nothing in 3D yet: these are the place to start
  $('#lay-bare-box summary').textContent = `${shapeless().length} part${shapeless().length > 1 ? 's' : ''} from the photos with no 3D shape`;
  $('#lay-make').hidden = $('#lay-make').previousElementSibling.hidden = !make.length; // no empty section: built parts get their heading when there is one
  $('#lay-have').innerHTML = have.map(row).join('') || '<li class="none">Nothing yet. Add the 3D files of the real things the new part has to fit: a board, an antenna, a battery.</li>';
  $('#lay-make').innerHTML = make.map(row).join('') || '<li class="none">Nothing yet. Parts designed in the chat appear here.</li>';
  $('#lay-nhave').textContent = have.length || '';
  $('#lay-nmake').textContent = make.length || '';
  $('#lay-empty').hidden = all.length > 0 || !!bare;
  const d = host.dir();
  $('#lay-where').innerHTML = `<div title="${esc(d)}"><span class="muted">Working in</span> <button class="mini" data-show="" title="Show this folder in the file manager">Show</button><code>${esc(d)}</code></div><div title="${esc(d)}/design"><span class="muted">Parts the chat builds are saved in</span> <button class="mini" data-show="design" title="Show the design folder in the file manager">Show</button><code>${esc(d)}/design</code></div>`;
  $('#lay-all').disabled = !solo && !xray && !all.some((i) => i.hidden || i.ghost);
  const loose = found.filter((f) => !all.some((i) => i.file === f) && !SKIP.test(f.split('/').pop()));
  $('#lay-found-box').hidden = !loose.length;
  $('#lay-found-box summary').textContent = `${loose.length} more 3D file${loose.length > 1 ? 's' : ''} in this folder`;
  $('#lay-found').innerHTML = loose.map((f) => `<li><span class="nm" title="${esc(f)}">${esc(f)}</span><button class="mini" data-file="${esc(f)}">Add</button></li>`).join('');
  const it = item(selected);
  hintNow();
  fitChip();
  steps();
}
/** The line at the top of the view: how to move a part, or why the picked part cannot be seen. */
function hintNow() {
  const it = item(selected), t = thing(), el = $('#lay-hint');
  // a part that is wholly in the half that Cut open takes away is not gone: say so, or it looks like it vanished
  const b = t && cut.on ? boxOf(t) : null, gone = !!b && [0, 1, 2, 3, 4, 5, 6, 7].every((i) => cutHides(new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z)));
  const free = items().some((i) => !i.lock && things.has(i.id));
  el.classList.toggle('warn', gone);
  el.hidden = gone ? false : it ? !!it.lock : !free;
  el.textContent = gone ? `${it.name} is in the part of the view that Cut open takes away. Set Cut open to Off, or move the cut, to see it.` : it ? 'Drag the part to move it · Shift-drag lifts it · more ways in the panel on the left' : 'Click a part to pick it, then drag it into place';
}
/** The panel for the picked part. Rebuilt only when another part is picked, so typing in it is never interrupted. */
function detail() {
  const it = item(selected), el = $('#lay-sel');
  el.hidden = !it;
  if (!it) return;
  const dir = (d, label, title) => `<button data-slide="${d}" title="${title}">${label}</button>`;
  // a locked part shows no move buttons at all: greyed-out ones only raise the question of why they do not work
  const move = it.lock ? `<p class="note">${it.role === 'make' ? 'The chat built this part in this spot, so it stays where it was designed.' : 'Locked: it stays where it is.'} Untick the box to move it by hand.</p>` : `
    <div class="sub" title="Hold Shift to turn the other way">Turn a quarter</div>
    <div class="row three"><button data-turn="0" title="Tip it over, front to back">about X</button><button data-turn="1" title="Tip it over, side to side">about Y</button><button data-turn="2" title="Spin it on the floor">about Z</button></div>
    <div class="sub">Slide until it touches</div>
    <div class="row three">${dir('-x', '← X', 'Slide towards −X until it touches another part')}${dir('-y', '← Y', 'Slide towards −Y until it touches another part')}${dir('-z', '↓ down', 'Drop it onto the part below, or onto the floor')}${dir('+x', 'X →', 'Slide towards +X until it touches another part')}${dir('+y', 'Y →', 'Slide towards +Y until it touches another part')}${dir('+z', '↑ up', 'Lift it until it touches the part above')}</div>
    <div class="sub" title="Where the lowest corner of the space it takes up sits, in mm">Its lowest corner is at</div>
    <div class="row three xyz"><label>X<input type="number" step="1" data-corner="0"></label><label>Y<input type="number" step="1" data-corner="1"></label><label>Z<input type="number" step="1" data-corner="2"></label></div>`;
  const pp = pparts().filter((p) => p.role !== 'make'), mine = ppart(it.part), hand = (mine?.dims || []).filter((d) => d.value.trim());
  const link = pp.length && it.role !== 'make' ? `<label class="pick" title="Is this the 3D shape of a part you boxed on the photos? Then both share one name and colour, and its hand-measured sizes are shown here">On the photos it is <select id="lay-link"><option value="">not on the photos</option>${pp.map((p) => `<option value="${p.id}"${it.part === p.id ? ' selected' : ''}${it.part !== p.id && items().some((i) => i.part === p.id) ? ' disabled' : ''}>${esc(p.name || 'Unnamed part')}</option>`).join('')}</select></label>` : '';
  el.innerHTML = `<h3>Selected part</h3>
    <input id="lay-name" type="text" spellcheck="false" autocomplete="off" value="${esc(it.name)}" aria-label="Name of this part" title="The name you and the chat use for this part">
    ${link}${hand.length ? `<div class="sub" title="Typed by you on the photos, from the real object">Measured by hand</div><ul class="hand" id="lay-hand">${hand.map((d) => { const t = things.get(it.id), c = t && !it.block ? handVsModel(d, t.size) : null; return `<li><b>${esc(d.value)}</b> ${esc(d.label)}${c ? (c.ok ? `<span class="ok" title="The 3D model is ${mm2(c.m)} mm along its ${c.ok}: it agrees with your measurement">✓ model ${c.ok}</span>` : `<span class="off" title="The 3D model does not have this size. Either the model is of a different version of the part, or it is saved in another unit, or the measurement is of something else">≠ ${esc(c.off)}</span>`) : ''}</li>`; }).join('')}</ul>` : ''}
    <div id="lay-live"></div>${versionsBox(it)}${it.role === 'make' ? '<div id="lay-print"></div>' : ''}
    <label class="check" title="A locked part cannot be moved by dragging, sliding or the arrow keys"><input type="checkbox" id="lay-lock"${it.lock ? ' checked' : ''}> Lock in place</label>
    ${move}
    ${(it.marks || []).length ? `<div class="sub" title="Spots you marked on this part. The chat designs around them">Marks</div><ul class="marks">${it.marks.map((m) => `<li data-mark="${m.id}" title="Click to change"><i>${MARK[m.kind][0]}</i><span>${esc(m.name)}</span><small>${esc(markSize(m) || MARK[m.kind][1])}</small><button class="mini" data-unmark="${m.id}" title="Remove this mark">×</button></li>`).join('')}</ul>` : ''}
    ${it.block ? '<button id="lay-resize" class="wide" title="This is a plain block standing in for the real part. Correct its length, width or height here">Change its sizes…</button>' : ''}
    <div class="row"><button id="lay-measure" title="Open this part alone in the measuring view: distances, holes, wall thickness">Measure it…</button><button id="lay-remove" title="Take this part out of the layout (Delete). Its file stays in the job folder">Remove</button></div>
    <details class="more"><summary>More</summary>
      <div class="seg wide" id="lay-role"><button data-role="have" class="${it.role !== 'make' ? 'on' : ''}" title="A real thing that exists and must not change">I have this</button><button data-role="make" class="${it.role === 'make' ? 'on' : ''}" title="A part that is being designed and will be printed">To make</button></div>
      <label class="pick" title="What one unit in the file stands for. Change it if the part shows up far too big or too small">File is in <select id="lay-unit">${Object.keys(UNIT).map((u) => `<option${u === (it.unit || 'mm') ? ' selected' : ''}>${u}</option>`).join('')}</select></label>
    </details>`;
  live();
  printBox();
}
const SIDES = [['-x', '−X'], ['+x', '+X'], ['-y', '−Y'], ['+y', '+Y'], ['-z', 'below'], ['+z', 'above']];
/** The numbers of the picked part that change as it moves. */
function live() {
  hintNow();
  const t = thing(), el = $('#lay-live');
  if (!t || !el) return;
  const b = boxOf(t), hit = clashes.filter((c) => c.a === selected || c.b === selected);
  const turned = (t.item.rot || []).some((r) => Math.abs(r) > 1e-6);
  for (const inp of document.querySelectorAll('#lay-sel [data-corner]')) if (document.activeElement !== inp) inp.value = Math.round(b.min.getComponent(+inp.dataset.corner) * 100) / 100;
  const fit = hit.length ? `<p class="bad">Overlaps ${hit.map((c) => `${esc(nameOf(c.a === selected ? c.b : c.a))} by ${mm(c.depth)} mm`).join(', ')}</p>`
    : room && !show.meas ? `<div class="sub" title="How far it can go each way before it meets another part (or the floor, going down)">Room around it (mm)</div><div class="room">${SIDES.map(([d, l]) => `<span><i>${l}</i><b>${room[d] === null ? 'open' : room[d] < 0.005 ? 'touches' : mm(room[d])}</b></span>`).join('')}</div>` : '';
  el.innerHTML = `<dl><dt>Size</dt><dd>${mm(t.size.x)} × ${mm(t.size.y)} × ${mm(t.size.z)} mm</dd>${turned ? `<dt title="The space it takes up as it is turned now, along X, Y and Z">As turned</dt><dd>${mm(b.max.x - b.min.x)} × ${mm(b.max.y - b.min.y)} × ${mm(b.max.z - b.min.z)} mm</dd>` : ''}</dl>${fit}`;
}
function removeSelected() {
  const it = item(selected);
  if (!it) return;
  items().splice(items().indexOf(it), 1);
  if (solo === it.id) solo = null;
  selected = null;
  host.toast(`${it.name} is out of the layout (undo brings it back). Its file is still in the job folder.`, true);
  sync();
}

$('#lay-side').addEventListener('click', (e) => {
  const b = e.target.closest('button'), li = e.target.closest('li[data-id]');
  if (b?.dataset.file) return addFound(b.dataset.file);
  const bare = e.target.closest('li[data-part]');
  if (bare) {
    if (b?.dataset.shape === 'file') { linkTo = bare.dataset.part; $('#lay-file').click(); }
    else if (b?.dataset.shape === 'block') openBlock({ part: bare.dataset.part });
    return;
  }
  if (li && b?.dataset.act) {
    const it = item(li.dataset.id);
    if (b.dataset.act === 'solo') solo = solo === it.id ? null : it.id;
    else if (b.dataset.act === 'ghost') it.ghost = !it.ghost;
    else if (solo) { solo = null; it.hidden = false; } // the eye of a part while another is shown alone: back to all, with this one on
    else it.hidden = !it.hidden;
    commit();
    queueFit(true); // the measurements say which neighbours are hidden
    apply();
    return list();
  }
  if (li) return select(li.dataset.id);
  const it = item(selected), mk = e.target.closest('li[data-mark]');
  if (it && b?.dataset.unmark) { it.marks = it.marks.filter((m) => m.id !== b.dataset.unmark); commit(); drawMeasures(); return detail(); }
  if (it && mk) return openMark({ item: it, mark: it.marks.find((m) => m.id === mk.dataset.mark) });
  if (!it || !b) return;
  if (b.dataset.role) { it.role = b.dataset.role; it.color = nextColor(it.role); commit(); apply(); list(); detail(); }
  else if (b.dataset.turn) turn(+b.dataset.turn, e.shiftKey ? -1 : 1);
  else if (b.dataset.slide) slide(b.dataset.slide);
  else if (b.id === 'lay-measure') host.measure(`${host.dir()}/${it.file}`);
  else if (b.id === 'lay-remove') removeSelected();
  else if (b.id === 'lay-resize') openBlock({ item: it });
  else if (b.id === 'lay-ver-new') { delete it.show; commit(); sync().then(detail); }
  else if (b.id === 'lay-ver-use') useVersion(it);
});
$('#lay-side').addEventListener('change', (e) => {
  const it = item(selected), el = e.target;
  if (!it) return;
  if (el.id === 'lay-name') {
    it.name = el.value.trim() || it.name;
    const p = ppart(it.part);
    if (p) { p.name = it.name; host.partsChanged(); } // one name for the part, on the photos too
    commit(); list();
  } else if (el.id === 'lay-link') {
    it.part = el.value || undefined;
    it.nolink = !el.value || undefined;
    if (!it.part) it.color = nextColor(it.role);
    linkParts(); commit(); apply(); list(); detail(); host.partsChanged();
  }
  else if (el.id === 'lay-unit') { it.unit = el.value; it.pos = null; broken.delete(it.id); sync(); }
  else if (el.id === 'lay-lock') { it.lock = el.checked; commit(); apply(); list(); detail(); }
  else if (el.dataset.corner) setCorner(+el.dataset.corner, parseFloat(el.value));
  else if (el.id === 'lay-ver') { const n = +el.value; if (n === it.versions.at(-1).n) delete it.show; else it.show = n; commit(); sync().then(detail); }
  else if (el.dataset.bed) {
    const b = [...bed()], v = parseFloat(el.value);
    if (v >= 10) { b[+el.dataset.bed] = v; host.job().scene.bed = b; localStorage.setItem('caliper-bed', JSON.stringify(b)); host.dirty(); } // the same printer next time, in any job
    printBox();
  }
});
$('#lay-add').addEventListener('click', () => { linkTo = null; $('#lay-file').click(); });
$('#lay-where').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-show]');
  if (!b) return;
  const r = await fetch(`api/reveal?dir=${encodeURIComponent(host.dir())}&sub=${b.dataset.show}`, { method: 'POST', headers: { 'X-Caliper': '1' } });
  if (!r.ok) host.toast((await r.json().catch(() => ({}))).error || 'Could not show the folder');
});
$('#lay-meas').addEventListener('click', async (e) => {
  const id = e.target.id, del = e.target.closest('[data-del]'), tr = e.target.closest('tr[data-id]');
  if (id === 'lay-meas-copy') { try { await navigator.clipboard.writeText(measureText()); host.toast('Measurements copied.', true); } catch { host.toast('Could not copy.'); } }
  else if (id === 'lay-meas-x') { show.meas = false; tool = null; calFrom = calTo = null; drawMeasures(); table(); }
  else if (id === 'lay-cal-clear') { cals().length = 0; host.dirty(); drawMeasures(); table(); }
  else if (del) { cals().splice(+del.dataset.del, 1); host.dirty(); drawMeasures(); table(); }
  else if (e.target.closest('[data-near]')) { const n = near[+e.target.closest('[data-near]').dataset.near]; if (n) select((n.a.item.role === 'make' && n.b.item.role !== 'make' ? n.b : n.a).item.id); }
  else if (tr) select(tr.dataset.id === selected ? null : tr.dataset.id);
});
$('#lay-meas').addEventListener('change', (e) => {
  const i = e.target.dataset.cal;
  if (i !== undefined && cals()[i]) { cals()[i].name = e.target.value.trim(); host.dirty(); drawMeasures(); }
  else if (e.target.id === 'lay-want') { const v = parseFloat(e.target.value); host.job().scene.want = Number.isFinite(v) && v >= 0 ? Math.min(v, 10) : 0.3; host.dirty(); queueFit(true); }
});
/** Pointing at a row of a list lights up its part (or its two parts) in the view. */
function hoverTo(ids) {
  if (ids.join() === hover.join()) return;
  hover = ids;
  apply();
}
$('#lay-side').addEventListener('pointerover', (e) => { const id = e.target.closest('li[data-id]')?.dataset.id; hoverTo(id ? [id] : []); });
$('#lay-side').addEventListener('pointerleave', () => hoverTo([]));
// pointing at a row shows only its gaps in the view, and lights up its parts
$('#lay-meas').addEventListener('pointerover', (e) => {
  const row = e.target.closest('[data-pair], [data-near], tr[data-id]');
  const hp = +(row?.dataset.pair ?? -1), hn = +(row?.dataset.near ?? -1);
  if (hp !== hoverPair || hn !== hoverNear) { hoverPair = hp; hoverNear = hn; drawMeasures(); }
  hoverTo(near[hn] ? [near[hn].a.item.id, near[hn].b.item.id] : pairs[hp] ? [pairs[hp].b.item.id] : row?.dataset.id ? [row.dataset.id] : []);
});
$('#lay-meas').addEventListener('pointerleave', () => { if (hoverPair >= 0 || hoverNear >= 0) { hoverPair = hoverNear = -1; drawMeasures(); } hoverTo([]); });
$('#lay-chat').addEventListener('click', () => host.chat());
$('#lay-local').addEventListener('click', (e) => { if (e.target.closest('[data-go=chat]')) host.chat(); });
$('#lay-file').addEventListener('change', (e) => { addFiles(e.target.files, linkTo); linkTo = null; e.target.value = ''; });
$('#lay-all').addEventListener('click', () => { solo = null; setXray(false); for (const it of items()) { it.hidden = false; it.ghost = false; } commit(); queueFit(true); apply(); list(); });
function setXray(on) {
  xray = on;
  $('#lay-xray').classList.toggle('on', xray);
  apply();
  list();
}
$('#lay-bar').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b?.dataset.look) look(b.dataset.look);
  else if (b?.id === 'lay-undo') stepBack();
  else if (b?.id === 'lay-redo') stepOn();
  else if (b?.id === 'lay-snap') { snapOn = !snapOn; b.classList.toggle('on', snapOn); }
  else if (b?.id === 'lay-meas-btn') { show.meas = !show.meas; if (!show.meas) tool = null; calFrom = calTo = null; queueFit(true); }
  else if (b?.id === 'lay-cal-btn') setTool(tool === 'caliper' ? null : 'caliper');
  else if (b?.id === 'lay-mark-btn') setTool(tool === 'mark' ? null : 'mark');
  else if (b?.id === 'lay-xray') setXray(!xray);
  else if (b?.id === 'lay-focus') focus();
});
// files dropped on the layout are added to it (anywhere else on the page they open on their own, as before)
const lay = $('#lay');
// Each panel folds away behind the thin strip at its edge; Focus folds all of them and brings back what was open
let fold = {};
try { fold = JSON.parse(localStorage.getItem('caliper-fold')) || {}; } catch { /* first run */ }
const NAMES = { job: 'job panel', side: 'part list', meas: 'measurements' };
function folds() {
  document.body.classList.toggle('fold-job', !!fold.job);
  lay.classList.toggle('fold-side', !!fold.side);
  lay.classList.toggle('bare', !things.size);
  for (const g of lay.querySelectorAll('.lay-grip')) {
    const shut = g.dataset.fold === 'meas' ? !show.meas : !!fold[g.dataset.fold];
    g.classList.toggle('shut', shut);
    g.title = `${shut ? 'Show' : 'Hide'} the ${NAMES[g.dataset.fold]}`;
  }
  $('#lay-focus').classList.toggle('on', !!fold.job && !!fold.side && !show.meas);
}
function setFold(k, on) {
  if (k === 'meas') { if (show.meas === on) $('#lay-meas-btn').click(); }
  else { fold[k] = on; localStorage.setItem('caliper-fold', JSON.stringify({ job: fold.job, side: fold.side })); }
  folds();
}
function focus() {
  const on = !(fold.job && fold.side && !show.meas);
  if (on) fold.back = { job: !fold.job, side: !fold.side, meas: show.meas };
  const b = fold.back || { job: true, side: true };
  for (const k of ['job', 'side', 'meas']) if (on) setFold(k, true); else if (b[k]) setFold(k, false);
}
lay.addEventListener('click', (e) => { const g = e.target.closest('.lay-grip'); if (g) setFold(g.dataset.fold, !g.classList.contains('shut')); });
lay.addEventListener('dragover', (e) => { e.preventDefault(); lay.classList.add('over'); });
lay.addEventListener('dragleave', (e) => { if (!lay.contains(e.relatedTarget)) lay.classList.remove('over'); });
lay.addEventListener('drop', (e) => {
  e.preventDefault();
  e.stopPropagation();
  lay.classList.remove('over');
  document.querySelector('#viewport').classList.remove('dragover');
  if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
});

// Keys belong to the layout while it is what was clicked last and nothing is being typed.
document.addEventListener('pointerdown', (e) => { active = lay.contains(e.target); }, true);
/** Left, right, up and down as seen on screen, as the nearest layout axis: [dx, dy] for the right arrow and for the up arrow. */
function screenAxes() {
  const pick = (v) => (Math.abs(v.x) >= Math.abs(v.y) ? [Math.sign(v.x) || 1, 0] : [0, Math.sign(v.y) || 1]);
  const r = new THREE.Vector3().setFromMatrixColumn(gl.camera.matrixWorld, 0).setZ(0), u = new THREE.Vector3().setFromMatrixColumn(gl.camera.matrixWorld, 1).setZ(0);
  if (u.lengthSq() < 1e-4) gl.camera.getWorldDirection(u).setZ(0); // seen level from the side, up on screen is up in the layout: use "away" instead
  const right = pick(r);
  let upv = pick(u);
  if (upv[0] && right[0] || upv[1] && right[1]) upv = right[0] ? [0, Math.sign(u.y) || 1] : [Math.sign(u.x) || 1, 0];
  return { right, up: upv };
}
window.addEventListener('keydown', (e) => {
  if (!active || lay.hidden || !gl || !host?.job()) return;
  if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  const mod = e.metaKey || e.ctrlKey, k = e.key, step = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
  if (mod && k.toLowerCase() === 'z') e.shiftKey ? stepOn() : stepBack();
  else if (mod && k.toLowerCase() === 'y') stepOn();
  else if (mod) return;
  else if (k.toLowerCase() === 'x') setXray(!xray);
  else if (k.toLowerCase() === 'f') focus();
  else if (k === 'Escape') { if (calFrom) { calFrom = calTo = null; drawMeasures(); table(); } else if (tool) setTool(null); else select(null); }
  else if (selected && k.startsWith('Arrow')) {
    const { right, up } = screenAxes(), v = k === 'ArrowRight' ? right : k === 'ArrowLeft' ? right.map((x) => -x) : k === 'ArrowUp' ? up : up.map((x) => -x);
    nudge(v[0] * step, v[1] * step, 0);
  } else if (selected && (k === 'PageUp' || k === 'PageDown')) nudge(0, 0, k === 'PageUp' ? step : -step);
  else if (selected && (k === 'Delete' || k === 'Backspace')) removeSelected();
  else return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);

// ------------------------------------------------------------ measurements
// One part at a time, so the view stays readable: pick a part and its size and the room on each of its six sides are
// drawn; the panel lists the same and, on request, the gap to each other part. The caliper is for anything else:
// click two points on the parts and the distance stays in the view and in the list.
const show = { meas: false };
let calPin = null;
let tool = null, calFrom = null, calTo = null; // the caliper: on or off, its first point, and where the pointer is now
let pairs = [], around = null, hoverPair = -1, labels = [], labelsFor = null;
let near = [], hoverNear = -1; // every two parts that sit close: { a, b, overlap } or { a, b, touch, g: their tightest open gap }
const want = () => host.job()?.scene?.want ?? 0.3; // gaps under this many mm are flagged: too tight for a printed part to go in freely
const gm = (d) => (d < 1 ? mm2(d) : mm(d));
const AXC = ['#ff6b6b', '#51cf66', '#5c9dff'];
const SIDE_WORD = { '-x': '−X', '+x': '+X', '-y': '−Y', '+y': '+Y', '-z': 'below', '+z': 'above' };
const cals = () => { const sc = host.job().scene; return (sc.measures ||= []); };
const mm2 = (v) => String(Math.round(v * 100) / 100);
/** An end of a caliper measurement stays on the part it was clicked on: { id, p } with p in the part's own coordinates. */
const pin = (hit, world) => ({ id: hit.id, p: new THREE.Vector3(...world).applyMatrix4(poseMatrix(item(hit.id)).invert()).toArray().map((x) => Math.round(x * 1e3) / 1e3) });
/** Bring every caliper measurement to where its parts are now. */
function calSync() {
  for (const m of cals()) for (const [k, at] of [['a', m.ia], ['b', m.ib]]) {
    const it = at && item(at.id);
    if (it) m[k] = new THREE.Vector3(...at.p).applyMatrix4(poseMatrix(it)).toArray().map((x) => Math.round(x * 1e3) / 1e3);
  }
}
/** The picked part against every other part, hidden ones too (hiding a lid to look inside must not change the numbers): the gap to each, and the nearest thing on each of its six sides. */
function measurePairs() {
  pairs = [];
  near = [];
  around = null;
  hoverPair = hoverNear = -1;
  const t = thing();
  if (!show.meas || drag) return; // while a part is dragged only overlaps are checked: the gaps come back when it is let go
  if (t) pairsOf(t);
  // how every two parts sit together: overlapping, touching, or their tightest gap
  const all = [...things.values()], clashOf = (a, b) => clashes.find((c) => (c.a === a.item.id && c.b === b.item.id) || (c.a === b.item.id && c.b === a.item.id));
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const a = all[i], b = all[j], hit = clashOf(a, b);
    if (hit) { near.push({ a, b, overlap: hit.depth }); continue; }
    let dirs = a === t ? pairs.find((p) => p.b === b)?.dirs : b === t ? pairs.find((p) => p.b === a)?.dirs : null;
    if (!dirs) {
      if (!boxOf(a).expandByScalar(25).intersectsBox(boxOf(b))) continue; // far apart: not worth a line
      dirs = gapLines(a.body, poseMatrix(a.item), b.body, poseMatrix(b.item));
    }
    const got = Object.values(dirs).filter(Boolean);
    if (!got.length) continue;
    const open = got.filter((g) => g.d >= 0.005).sort((p, q) => p.d - q.d)[0];
    near.push({ a, b, touch: got.some((g) => g.d < 0.005), g: open });
  }
  near.sort((p, q) => (q.overlap || 0) - (p.overlap || 0) || (p.g?.d ?? 1e9) - (q.g?.d ?? 1e9));
}
function pairsOf(t) {
  const mA = poseMatrix(t.item);
  around = {};
  for (const o of things.values()) {
    if (o === t) continue;
    const hit = clashes.find((c) => (c.a === t.item.id && c.b === o.item.id) || (c.a === o.item.id && c.b === t.item.id));
    if (hit) { pairs.push({ b: o, overlap: hit.depth }); continue; }
    const dirs = gapLines(t.body, mA, o.body, poseMatrix(o.item));
    pairs.push({ b: o, dirs });
    for (const [k, g] of Object.entries(dirs)) if (g && (!around[k] || g.d < around[k].d)) around[k] = { ...g, to: o.item.name, hid: !o.group.visible };
  }
  const b = boxOf(t), c = b.getCenter(new THREE.Vector3());
  if (!around['-z'] && b.min.z >= -1e-6) around['-z'] = { d: Math.max(b.min.z, 0), a: [c.x, c.y, b.min.z], b: [c.x, c.y, 0], to: 'the floor' };
}
function drawMeasures() {
  if (!gl) return;
  if (!gl.dims) { gl.dims = new THREE.Group(); gl.scene.add(gl.dims); }
  calSync();
  for (const o of [...gl.dims.children]) { gl.dims.remove(o); o.geometry.dispose(); o.material.dispose(); }
  labels = [];
  const seg = (pts, color, opacity = 0.9) => {
    const l = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3)), new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity }));
    l.renderOrder = 8;
    gl.dims.add(l);
  };
  const fat = (pts, color, width = 2.5) => { // lines a few pixels thick, for what should be read first
    if (!pts.length) return;
    const l = new LineSegments2(new LineSegmentsGeometry().setPositions(pts), new LineMaterial({ color, linewidth: width, depthTest: false, transparent: true }));
    l.renderOrder = 9;
    gl.dims.add(l);
  };
  const mid = (a, b) => new THREE.Vector3((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
  // a gap is drawn like a dimension on a drawing: a line with a short bar across each end. Red when it is tighter than wanted
  const cap = Math.min(4, Math.max(0.3, gl.camera.position.distanceTo(gl.controls.target) * 0.006)), okLines = [], tightLines = [];
  const addGap = (g) => {
    if (!g || g.d < 0.005) return;
    const tight = g.d < want(), into = tight ? tightLines : okLines, k = [0, 1, 2].reduce((m, i) => (Math.abs(g.b[i] - g.a[i]) > Math.abs(g.b[m] - g.a[m]) ? i : m), 0), c = (k + 1) % 3;
    into.push(...g.a, ...g.b);
    for (const p of [g.a, g.b]) { const u = [...p], v = [...p]; u[c] -= cap; v[c] += cap; into.push(...u, ...v); }
    labels.push({ at: mid(g.a, g.b), text: `gap ${gm(g.d)}${tight ? ' tight' : ''}`, cls: tight ? 'gap tight' : 'gap' });
  };
  const t = thing();
  if (show.meas && t && t.group.visible) {
    const b = boxOf(t), lo = b.min, hi = b.max, c = (x, y, z) => [x ? hi.x : lo.x, y ? hi.y : lo.y, z ? hi.z : lo.z], pts = [];
    for (const [p, q] of [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]]) pts.push(...c(p & 1, p & 2, p & 4), ...c(q & 1, q & 2, q & 4));
    seg(pts, 0xffb224, 0.35);
    fat([lo.x, lo.y, lo.z, hi.x, lo.y, lo.z], AXC[0]);
    fat([hi.x, lo.y, lo.z, hi.x, hi.y, lo.z], AXC[1]);
    fat([hi.x, lo.y, lo.z, hi.x, lo.y, hi.z], AXC[2]);
    labels.push({ at: new THREE.Vector3((lo.x + hi.x) / 2, lo.y, lo.z), text: `X ${mm(hi.x - lo.x)}`, color: AXC[0], cls: 'size' },
      { at: new THREE.Vector3(hi.x, (lo.y + hi.y) / 2, lo.z), text: `Y ${mm(hi.y - lo.y)}`, color: AXC[1], cls: 'size' },
      { at: new THREE.Vector3(hi.x, lo.y, (lo.z + hi.z) / 2), text: `Z ${mm(hi.z - lo.z)}`, color: AXC[2], cls: 'size' });
    // the room on each side, or (while a row of the list is pointed at) the gaps to that one part
    const lines = hoverPair >= 0 && pairs[hoverPair]?.dirs ? Object.values(pairs[hoverPair].dirs).map((g) => g && { ...g, to: pairs[hoverPair].b.item.name }) : Object.values(around || {});
    lines.forEach(addGap);
  } else if (show.meas && !t) near.forEach((n, i) => { if (n.g && (n.g.d < want() || i === hoverNear)) addGap(n.g); }); // nothing picked: only what needs a look
  fat(okLines, 0x4cc9f0);
  fat(tightLines, 0xff4d5e, 3.5);
  drawMarks(fat, cap);
  if (show.meas || tool === 'caliper') {
    const cp = [];
    cals().forEach((m, i) => { cp.push(...m.a, ...m.b); labels.push({ at: mid(m.a, m.b), text: `${m.name || `#${i + 1}`} ` + mm2(Math.hypot(m.a[0] - m.b[0], m.a[1] - m.b[1], m.a[2] - m.b[2])), cls: 'cal' }); });
    if (calFrom && calTo) { cp.push(...calFrom, ...calTo); labels.push({ at: mid(calFrom, calTo), text: mm2(Math.hypot(calFrom[0] - calTo[0], calFrom[1] - calTo[1], calFrom[2] - calTo[2])), cls: 'cal live' }); }
    fat(cp, 0xffb224);
    if (calFrom) labels.push({ at: new THREE.Vector3(...calFrom), text: '●', cls: 'dot' });
  }
  labelsFor = null;
  draw();
}
// ----------------------------------------------------------------- versions
// Every build of a part by the chat is kept (design/versions/NAME-vN.stl and .scad), so an earlier one can be looked
// at in place, and work can go on from it. item.versions = [{ n, file, at, ask }]; item.show = the version on screen
// when that is not the newest.
const builtName = (it) => (/^design\/[^/]+\.stl$/i.test(it.file) ? it.file.slice(7, -4) : null);
async function versionCall(it, extra = '') {
  const r = await fetch(`api/version?dir=${encodeURIComponent(host.dir())}&name=${encodeURIComponent(builtName(it))}${extra}`, { method: 'POST', headers: { 'X-Caliper': '1' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
/** Keep the part as it is built now as its next version. ask: what was asked for, to tell the versions apart. */
async function keepVersion(it, ask) {
  if (!builtName(it)) return;
  try {
    const j = await versionCall(it);
    if (j.same && it.versions?.some((v) => v.n === j.n)) return;
    (it.versions ||= []).push({ n: j.n, file: j.file || `design/versions/${builtName(it)}-v${j.n}.stl`, at: Date.now(), ask: (ask || '').replace(/\s+/g, ' ').trim().slice(0, 80) || undefined });
    if (it.versions.length > 30) it.versions.splice(0, it.versions.length - 30);
    host.dirty();
  } catch { /* an older server, or the file is gone: the part itself is not affected */ }
}
function versionsBox(it) {
  const vs = it.versions || [];
  if (vs.length < 2) return '';
  const newest = vs.at(-1).n, when = (v) => new Date(v.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const old = it.show && it.show !== newest;
  return `<div class="sub" title="Every build of this part by the chat is kept. Pick one to see it in place of the newest">Versions</div>
    <select id="lay-ver" aria-label="Version shown">${[...vs].reverse().map((v) => `<option value="${v.n}"${(it.show || newest) === v.n ? ' selected' : ''}>v${v.n}${v.n === newest ? ' (newest)' : ''} · ${when(v)}${v.ask ? ` · ${esc(v.ask)}` : ''}</option>`).join('')}</select>
    ${old ? `<p class="note warn">You are looking at version ${it.show}. The chat keeps working on version ${newest}.</p><div class="row"><button id="lay-ver-new" title="Show the newest version again">Back to newest</button><button id="lay-ver-use" title="Make this version the current one: its file and its .scad replace the newest, and the chat goes on from here">Continue from v${it.show}</button></div>` : ''}`;
}
async function useVersion(it) {
  const n = it.show;
  try {
    await versionCall(it, `&restore=${n}`);
    delete it.show;
    it.rev = Date.now();
    await keepVersion(it, `back to version ${n}`);
    await sync();
    detail();
    host.toast(`Version ${n} is the current one again. Tell the chat you went back to it, and ask for a new print copy when you need one.`, true);
  } catch (e) {
    host.toast(`Could not go back to version ${n}: ${e.message}`);
  }
}

// -------------------------------------------------------------- print check
// For a part that will be printed: does it fit the bed, does it lie flat, does anything hang in the air, how thin is it.
const BED = [220, 220, 200];
function bed() {
  const b = host.job()?.scene?.bed;
  if (b) return b;
  try { const l = JSON.parse(localStorage.getItem('caliper-bed')); if (l?.length === 3) return l; } catch { /* none kept */ }
  return BED;
}
const area = (a) => (a >= 100 ? `${mm(a / 100)} cm²` : `${mm(a)} mm²`);
/** The findings for one part, worst first: [{ level: 'ok' | 'warn' | 'bad', text }]. Worked out once per shape, turn and bed. */
function printOf(t) {
  const key = `${t.loaded}|${(t.item.rot || []).join()}|${bed().join()}`;
  if (t.print?.key === key) return t.print.rows;
  const r = printCheck(t.body, poseMatrix({ rot: t.item.rot }), bed()), rows = [], s = r.size.map(mm).join(' × ');
  rows.push(r.fits === 'yes' ? { level: 'ok', text: 'Fits the printer bed' } : r.fits === 'turned' ? { level: 'warn', text: `Too big as it stands (${s} mm), but fits the bed lying another way` } : { level: 'bad', text: `Too big for the bed: it is ${s} mm, the bed ${bed().join(' × ')}. Split it or print it smaller` });
  rows.push(r.base < Math.max(25, r.foot * 0.03) ? { level: 'warn', text: `Only ${area(r.base)} rests on the bed: it may come loose. Lay a flat side down or add a brim` } : { level: 'ok', text: `Lies flat: ${area(r.base)} on the bed` });
  rows.push(r.over > 20 ? { level: 'warn', text: `${area(r.over)} hangs in the air and needs support${r.best ? `. Printed ${r.best.how} it is ${r.best.over > 20 ? `only ${area(r.best.over)}` : 'none'}` : ''}` } : { level: 'ok', text: 'Prints without support' });
  if (r.wall !== null) rows.push(r.wall < 0.8 ? { level: 'warn', text: `Thinnest wall about ${mm2(r.wall)} mm: under 0.8 mm may not print` } : { level: 'ok', text: `Thinnest wall about ${mm(r.wall)} mm` });
  rows.sort((a, b) => 'bad warn ok'.split(' ').indexOf(a.level) - 'bad warn ok'.split(' ').indexOf(b.level));
  t.print = { key, rows };
  return rows;
}
function printBox() {
  const el = $('#lay-print'), t = thing();
  if (!el || !t) return;
  const b = bed();
  el.innerHTML = `<div class="sub" title="How this part would print on a filament printer, standing as it does in the layout. Your slicer has the last word">Print check</div>
    <ul class="pcheck">${printOf(t).map((r) => `<li class="${r.level}"><i>${r.level === 'ok' ? '✓' : '!'}</i><span>${esc(r.text)}</span></li>`).join('')}</ul>
    <details class="more"${el.querySelector('details')?.open ? ' open' : ''}><summary>Printer bed ${b.join(' × ')} mm</summary><div class="row three xyz">${['X', 'Y', 'Z'].map((l, i) => `<label>${l}<input type="number" min="10" step="1" data-bed="${i}" value="${b[i]}"></label>`).join('')}</div></details>`;
}

// ------------------------------------------------------------------- marks
// A named spot on a part: a plug that needs an opening, a screw hole, an area to keep clear. Kept on the part in its
// own coordinates (item.marks = [{ id, name, kind, p, n, size }]), so it moves and turns with the part.
const MARK = { open: ['▭', 'needs an opening'], hole: ['◯', 'screw hole'], keep: ['⊘', 'keep clear'] };
/** Where a mark is in the layout now: its point, the way it faces, and two directions across it (level, then up). */
function markWorld(it, m) {
  const pose = poseMatrix(it), at = new THREE.Vector3(...m.p).applyMatrix4(pose), n = new THREE.Vector3(...m.n).transformDirection(pose);
  const u = Math.abs(n.z) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1).cross(n).normalize(), v = n.clone().cross(u).normalize();
  return { at, n, u, v };
}
const markSize = (m) => (m.size?.[0] ? (m.kind === 'hole' ? `Ø ${mm(m.size[0])}` : `${mm(m.size[0])} × ${mm(m.size[1] || m.size[0])}`) : '');
function drawMarks(fat, cap) {
  const pts = [];
  for (const t of things.values()) {
    if (!t.group.visible) continue;
    for (const m of t.item.marks || []) {
      const { at, n, u, v } = markWorld(t.item, m), tip = at.clone().addScaledVector(n, cap * 5);
      pts.push(...at.toArray(), ...tip.toArray());
      const w = m.size?.[0], h = m.kind === 'hole' ? w : m.size?.[1] || w;
      if (w) { // its outline on the part: a circle for a hole, a rectangle for an opening or a clear area
        const ring = m.kind === 'hole' ? Array.from({ length: 24 }, (_, i) => [Math.cos((i / 24) * 2 * Math.PI) * w / 2, Math.sin((i / 24) * 2 * Math.PI) * w / 2]) : [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
        const c = ring.map(([a, b]) => at.clone().addScaledVector(u, a).addScaledVector(v, b).addScaledVector(n, 0.05));
        c.forEach((q, i) => pts.push(...q.toArray(), ...c[(i + 1) % c.length].toArray()));
      }
      labels.push({ at: tip, text: `${MARK[m.kind][0]} ${m.name}${markSize(m) ? ` ${markSize(m)}` : ''}`, cls: 'mark' });
    }
  }
  fat(pts, 0xb197fc, 2);
}
let markFor = null; // what the open form is for: { item, mark } to change one, or { item, p, n } a new spot
function markClick(hit) {
  const it = hit && item(hit.id);
  if (!it) return;
  const inv = poseMatrix(it).invert(), r3 = (v) => v.toArray().map((x) => Math.round(x * 1e3) / 1e3);
  const n = hit.raw.face.normal.clone(); // the mesh sits in its part untransformed: this is already in the part's own directions
  if (n.dot(ray.ray.direction.clone().transformDirection(inv)) > 0) n.negate(); // the side that was clicked faces the viewer
  openMark({ item: it, p: r3(hit.point.clone().applyMatrix4(inv)), n: r3(n) });
}
function openMark(target) {
  markFor = target;
  const m = target.mark;
  $('#mk-title').textContent = m ? `Mark on ${target.item.name}` : `Mark this spot on ${target.item.name}`;
  $('#mk-name').value = m?.name || '';
  $('#mk-0').value = m?.size?.[0] || '';
  $('#mk-1').value = m?.size?.[1] || '';
  $('#mk-msg').textContent = '';
  markForm(m?.kind || 'open');
  $('#lay-mark').showModal();
  $('#mk-name').focus();
}
function markForm(kind) {
  for (const b of document.querySelectorAll('#mk-kind button')) b.classList.toggle('on', b.dataset.kind === kind);
  $('#mk-l0').textContent = kind === 'hole' ? 'Diameter' : 'Width';
  $('#mk-w1').hidden = kind === 'hole';
  $('#mk-name').placeholder = { open: 'e.g. USB port', hole: 'e.g. mounting hole', keep: 'e.g. antenna' }[kind];
}
function saveMark() {
  const kind = document.querySelector('#mk-kind button.on').dataset.kind, name = $('#mk-name').value.trim(), w = parseFloat($('#mk-0').value), h = parseFloat($('#mk-1').value);
  if (!name) return ($('#mk-msg').textContent = 'Say what is here.');
  const size = w > 0 ? (kind === 'hole' ? [w] : [w, h > 0 ? h : w]) : null, t = markFor;
  $('#lay-mark').close();
  if (t.mark) Object.assign(t.mark, { name, kind, size });
  else { (t.item.marks ||= []).push({ id: uid(), name, kind, size, p: t.p, n: t.n }); tool = null; } // one mark per press of the button: no stray marks from later clicks
  commit(); drawMeasures(); table(); detail();
  if (selected !== t.item.id) select(t.item.id);
}
$('#lay-mark form').addEventListener('submit', (e) => { e.preventDefault(); saveMark(); });
$('#mk-cancel').addEventListener('click', () => $('#lay-mark').close());
$('#mk-kind').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) markForm(b.dataset.kind); });
$('#lay-mark').addEventListener('keydown', (e) => e.stopPropagation());

/** Put the number labels where their points are on screen now. Called after every redraw. */
function placeLabels() {
  const el = $('#lay-labels'), key = labels.map((l) => `${l.cls}${l.text}`).join('|');
  if (key !== labelsFor) {
    el.innerHTML = labels.map((l) => `<span class="${l.cls}"${l.color ? ` style="color:${l.color}"` : ''}>${esc(l.text)}</span>`).join('');
    labelsFor = key;
  }
  const p = new THREE.Vector3();
  [...el.children].forEach((s, i) => {
    p.copy(labels[i].at).project(gl.camera);
    const off = p.z > 1 || Math.abs(p.x) > 1.05 || Math.abs(p.y) > 1.05;
    s.style.display = off ? 'none' : '';
    if (!off) s.style.transform = `translate(-50%, -50%) translate(${((p.x + 1) / 2) * gl.W}px, ${((1 - p.y) / 2) * gl.H}px)`;
  });
}
const calText = (m) => { const d = [0, 1, 2].map((k) => Math.abs(m.b[k] - m.a[k])); return { len: mm2(Math.hypot(...d)), parts: `X ${mm2(d[0])} · Y ${mm2(d[1])} · Z ${mm2(d[2])}` }; };
function measureText() {
  const L = ['Sizes (mm), as placed: X × Y × Z'];
  for (const t of things.values()) { const s = boxOf(t).getSize(new THREE.Vector3()); L.push(`  ${t.item.name}: ${mm(s.x)} × ${mm(s.y)} × ${mm(s.z)}`); }
  if (near.length) {
    L.push('', `How the parts sit together (gaps under ${want()} mm are marked tight)`);
    for (const n of near) L.push(`  ${n.a.item.name} and ${n.b.item.name}: ${n.overlap ? `OVERLAP ${mm(n.overlap)}` : [n.touch && 'touching', n.g && `tightest gap ${gm(n.g.d)}${n.g.d < want() ? ' (tight)' : ''}`].filter(Boolean).join(', ')}`);
  }
  if (thing() && pairs.length) {
    L.push('', `Gaps around ${thing().item.name} (mm)`);
    for (const p of pairs) {
      if (p.overlap) { L.push(`  to ${p.b.item.name}: OVERLAP ${mm(p.overlap)}`); continue; }
      const d = Object.entries(p.dirs).filter(([, g]) => g).map(([k, g]) => `${SIDE_WORD[k]} ${g.d < 0.005 ? 'touching' : mm(g.d)}`);
      if (d.length) L.push(`  to ${p.b.item.name}: ${d.join(', ')}`);
    }
  }
  if (cals().length) { L.push('', 'Measured with the caliper (mm)'); cals().forEach((m, i) => { const c = calText(m); L.push(`  ${m.name || `#${i + 1}`}: ${c.len}  (${c.parts})`); }); }
  return L.join('\n');
}
function table() {
  const el = $('#lay-meas'), t = thing();
  el.hidden = !show.meas || !things.size;
  $('#lay-meas-btn').classList.toggle('on', show.meas);
  folds();
  $('#lay-cal-btn').classList.toggle('on', tool === 'caliper');
  $('#lay-gl').classList.toggle('cal', !!tool);
  $('#lay-mark-btn').classList.toggle('on', tool === 'mark');
  if (el.hidden) return;
  let h = '<div class="mh"><b>Measurements</b><span class="muted">mm</span><span class="spacer"></span><button class="mini" id="lay-meas-copy" title="Copy all of this as text">Copy</button><button class="mini" id="lay-meas-x" title="Close">×</button></div>';
  h += `<table><tr><th>Part</th><th style="color:${AXC[0]}">X</th><th style="color:${AXC[1]}">Y</th><th style="color:${AXC[2]}">Z</th></tr>${[...things.values()].map((o) => { const s = boxOf(o).getSize(new THREE.Vector3()); return `<tr data-id="${o.item.id}" class="${o.item.id === selected ? 'sel' : ''}" title="Pick this part"><td><i style="background:${esc(o.item.color)}"></i>${esc(o.item.name)}</td><td>${mm(s.x)}</td><td>${mm(s.y)}</td><td>${mm(s.z)}</td></tr>`; }).join('')}</table>`;
  const wantBox = `<label class="want" title="A printed part needs some play to go in. Gaps smaller than this are shown in red. 0.2 to 0.4 mm suits most printers">Mark gaps under <input id="lay-want" type="number" min="0" max="10" step="0.05" value="${want()}"> mm as tight</label>`;
  if (!t) {
    h += '<div class="gh">How the parts sit together</div>';
    h += near.length ? near.map((n, i) => `<div class="near" data-near="${i}" title="Point here to see it in the view. Click to pick the part and see all its sides"><span><i style="background:${esc(n.a.item.color)}"></i>${esc(n.a.item.name)}</span><b class="${n.overlap ? 'tight' : n.g ? (n.g.d < want() ? 'tight' : '') : 'rest'}">${n.overlap ? `overlap ${mm(n.overlap)}` : n.g ? `gap ${gm(n.g.d)}${n.g.d < want() ? ' tight' : ''}` : 'touching'}</b><span><i style="background:${esc(n.b.item.color)}"></i>${esc(n.b.item.name)}</span><small>${n.overlap ? 'they cut into each other' : n.touch && n.g ? 'touching, and this is the tightest open gap' : n.g ? 'the tightest gap between them' : 'resting against each other'}</small></div>`).join('')
      : `<p class="muted tip">${things.size > 1 ? 'No two parts are close to each other.' : 'Add another part to see how they sit together.'}</p>`;
    h += `${near.length ? wantBox : ''}<p class="muted tip">Pick a part, here or in the view, to see the room on each of its sides.</p>`;
  }
  else if (around) {
    const bad = pairs.filter((p) => p.overlap);
    h += `<div class="gh">Room around ${esc(t.item.name)}</div>${bad.map((p) => `<div class="pv bad">overlaps ${esc(p.b.item.name)} by ${mm(p.overlap)}</div>`).join('')}
      <div class="sides">${Object.keys(SIDE_WORD).map((k) => { const g = around[k]; return `<span><em>${SIDE_WORD[k]}</em><b${g && g.d >= 0.005 && g.d < want() ? ' class="tight"' : ''}>${g ? (g.d < 0.005 ? 'touching' : gm(g.d)) : 'open'}</b>${g ? `<small>to ${esc(g.to)}${g.hid ? ' (hidden)' : ''}</small>` : ''}</span>`; }).join('')}</div>
      <p class="muted tip">The gap from this part to the nearest part on each side. <b>open</b> means nothing is on that side.</p>${wantBox}`;
    const each = pairs.map((p, i) => ({ p, i, d: p.dirs ? Object.entries(p.dirs).filter(([, g]) => g) : [] })).filter((x) => x.d.length);
    if (each.length > 1) h += `<details class="each"${$('#lay-meas details.each')?.open ? ' open' : ''}><summary>Gap to each part</summary>${each.map(({ p, i, d }) => `<div class="pair" data-pair="${i}" title="Point here to see only these gaps in the view"><div class="pt"><i style="background:${esc(p.b.item.color)}"></i>${esc(p.b.item.name)}</div><div class="pv">${d.map(([k, g]) => `<span${g.d >= 0.005 && g.d < want() ? ' class="tight"' : ''}><em>${SIDE_WORD[k]}</em>${g.d < 0.005 ? 'touching' : gm(g.d)}</span>`).join('')}</div></div>`).join('')}</details>`;
  }
  const list = cals();
  h += `<div class="gh">Caliper${list.length ? `<span class="spacer"></span><button class="mini" id="lay-cal-clear" title="Remove all caliper measurements">Clear</button>` : ''}</div>`;
  h += list.length ? list.map((m, i) => { const c = calText(m); return `<div class="cal"><input type="text" data-cal="${i}" value="${esc(m.name || '')}" placeholder="#${i + 1}: name it" spellcheck="false" autocomplete="off" aria-label="Name of this measurement"><b>${c.len}</b><button class="mini" data-del="${i}" title="Remove this measurement">×</button><small>${c.parts}</small></div>`; }).join('')
    : `<p class="muted tip">${tool ? 'Click two points on the parts. Clicks snap to corners.' : 'Turn on <b>Caliper</b> below, then click two points on the parts to measure between them.'}</p>`;
  h += `<div class="key"><b>In the view</b><span><code class="k size">X 25</code> size of the picked part</span><span><code class="k gap">gap 1.5</code> space to the nearest part on that side</span><span><code class="k gap tight">gap 0.2 tight</code> a gap smaller than you asked for</span><span><code class="k cal">#1 28.7</code> your caliper measurement</span></div>`;
  el.innerHTML = h;
}
/** The point a caliper click means: the nearest corner of the triangle that was hit when it is close on screen, else the spot itself. */
function snapPoint(hit) {
  const g = hit.raw.object.geometry, pos = g.attributes.position, f = hit.raw.face, m = hit.raw.object.matrixWorld, here = hit.point.clone().project(gl.camera);
  let best = hit.point, bd = 12; // pixels
  for (const i of [f.a, f.b, f.c]) {
    const v = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m), s = v.clone().project(gl.camera);
    const d = Math.hypot(((s.x - here.x) * gl.W) / 2, ((s.y - here.y) * gl.H) / 2);
    if (d < bd) { bd = d; best = v; }
  }
  return best.toArray().map((x) => Math.round(x * 1e3) / 1e3);
}
function caliperClick(hit) {
  if (!hit) return;
  const p = snapPoint(hit);
  if (!calFrom) { calFrom = p; calPin = pin(hit, p); }
  else {
    if (Math.hypot(p[0] - calFrom[0], p[1] - calFrom[1], p[2] - calFrom[2]) > 1e-3) { cals().push({ a: calFrom, b: p, ia: calPin, ib: pin(hit, p), name: '' }); host.dirty(); }
    calFrom = calTo = calPin = null;
  }
  drawMeasures();
  table();
}
function setTool(t) {
  tool = t;
  calFrom = calTo = null;
  if (t === 'caliper') show.meas = true;
  if (t === 'mark') host.toast('Click the spot on a part: a plug, a screw hole, an area to keep clear.', true);
  drawMeasures();
  table();
}

// ------------------------------------------------------------ for the chat
// What the chat is told about the layout: a written description with every part's place and the fit as it is now,
// the same places as OpenSCAD variables, and a picture from four sides.
/** A name a part can have in OpenSCAD: "ESP32 board" -> esp32_board. Each part gets its own. */
function scadNames() {
  const used = new Set(), out = new Map();
  for (const it of items()) {
    let base = it.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'part';
    if (/^[0-9]/.test(base)) base = `p_${base}`;
    let n = base;
    for (let i = 2; used.has(n); i++) n = `${base}_${i}`;
    used.add(n);
    out.set(it.id, n);
  }
  return out;
}
const r2 = (v) => Math.round(v * 100) / 100 || 0;
const markName = (names, it, m) => `${names.get(it.id)}_${m.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'mark'}`;
const vec = (v) => `[${r2(v.x)}, ${r2(v.y)}, ${r2(v.z)}]`;
function roomOf(t, dir) {
  const m = poseMatrix(t.item);
  let best = null;
  for (const o of things.values()) {
    if (o === t) continue;
    const g = gaps(t.body, m, o.body, poseMatrix(o.item))[dir];
    if (g !== null && (!best || g < best.d)) best = { d: g, to: o.item.name };
  }
  if (dir === '-z' && !best) { const z = boxOf(t).min.z; if (z >= -1e-6) best = { d: Math.max(z, 0), to: 'the floor' }; }
  return best;
}
/** LAYOUT.md and layout.scad as text. Call after the parts are loaded. */
function describe() {
  const names = scadNames(), all = [...things.values()], have = all.filter((t) => t.item.role !== 'make'), make = all.filter((t) => t.item.role === 'make');
  const L = ['# 3D layout', '', 'I placed 3D models of the real parts in one shared space, the way they should sit in the finished thing. Everything here is in that space: millimetres, Z up, the floor at Z = 0, X from left to right, Y from front to back. `layout.png` shows it from four sides.', ''];
  const table = (list, made) => {
    L.push(`| Name | Name in layout.scad | Space it takes up, X × Y × Z | Lowest corner | Highest corner |${made ? ' File |' : ''}`, `|---|---|---|---|---|${made ? '---|' : ''}`);
    for (const t of list) { const b = boxOf(t), s = b.getSize(new THREE.Vector3()); L.push(`| ${t.item.name}${t.item.block ? ' (stand-in block)' : ''} | \`${names.get(t.item.id)}\` | ${r2(s.x)} × ${r2(s.y)} × ${r2(s.z)} | ${vec(b.min)} | ${vec(b.max)} |${made ? ` \`${t.item.file}\` |` : ''}`); }
    L.push('');
  };
  L.push('## Parts I have', '', have.length ? 'These exist. They must not be changed, and they stay where I put them unless I say otherwise.' : 'None yet.', '');
  if (have.length) table(have, false);
  const blocks = have.filter((t) => t.item.block);
  if (blocks.length) L.push(`${blocks.map((t) => `**${t.item.name}**`).join(', ')} ${blocks.length > 1 ? 'are stand-in blocks' : 'is a stand-in block'}: I have no 3D file, so a plain ${blocks.length > 1 ? 'box or cylinder' : blocks[0].item.block.shape === 'cyl' ? 'cylinder' : 'box'} of the size I measured stands in for the real shape. The outer size is right; plugs, buttons and rounded corners are not shown. Ask me where they are if it matters.`, '');
  const linked = have.filter((t) => ppart(t.item.part));
  if (linked.length) L.push(`${linked.map((t) => `**${t.item.name}**`).join(', ')} ${linked.length > 1 ? 'are' : 'is'} also on my photos under the same name: BRIEF.md has the sizes I measured by hand on ${linked.length > 1 ? 'them' : 'it'}. Where a hand measurement and the 3D model disagree, tell me.`, '');
  for (const t of linked) for (const d of ppart(t.item.part).dims) { const c = !t.item.block && d.value.trim() ? handVsModel(d, t.size) : null; if (c?.off) L.push(`- **Check:** I measured ${d.value} for “${d.label}” on ${t.item.name}, but its 3D model is ${mm(t.size.x)} × ${mm(t.size.y)} × ${mm(t.size.z)} mm. Trust my hand measurement and ask me which is right.`); }
  L.push('', 'The space a part takes up is the box around it. The real shape is usually smaller in places (see the picture): ask me before relying on a detail you cannot see, such as which side a plug goes in.', '');
  L.push('## Parts being designed', '');
  if (make.length) table(make, true); else L.push('None yet.', '');
  for (const t of make) { const bad = printOf(t).filter((r) => r.level !== 'ok'); if (bad.length) L.push(`- Print check of ${t.item.name}, standing as it does in the layout (bed ${bed().join(' × ')} mm): ${bad.map((r) => r.text).join('; ')}.`); }
  for (const t of make) {
    const it = t.item, last = it.versions?.at(-1);
    if (it.show && last && it.show !== last.n) L.push(`- **${it.name}: I am looking at version ${it.show} of it, not the newest (${last.n}).** The sizes and the fit above are of version ${it.show}; its files are \`design/versions/${builtName(it)}-v${it.show}.stl\` and \`.scad\`. Ask me which one to go on from before changing it.`);
    else if (last?.ask?.startsWith('back to version')) L.push(`- ${it.name}: I went ${last.ask}. \`${it.file.replace(/\.stl$/i, '.scad')}\` is that version again: go on from it.`);
  }
  if (make.length) L.push('');
  L.push('## How it fits right now', '');
  if (clashes.length) for (const c of clashes) L.push(`- **${nameOf(c.a)} and ${nameOf(c.b)} overlap by ${r2(c.depth)} mm**${c.at ? ` near [${c.at.map(r2).join(', ')}]` : ''}.`);
  else L.push(all.length > 1 ? '- No parts overlap.' : '- Only one part so far.');
  for (const t of have) {
    if (clashes.some((c) => c.a === t.item.id || c.b === t.item.id)) continue;
    const side = SIDES.map(([d, l]) => { const g = roomOf(t, d); return `${l} ${g ? (g.d < 0.005 ? `touches ${g.to}` : `${r2(g.d)} to ${g.to}`) : 'open'}`; });
    const under = roomOf(t, '-z');
    L.push(`- Room around ${t.item.name}: ${side.join('; ')}.${under && under.d > 0.05 ? ` **It hangs ${r2(under.d)} mm above ${under.to}: it needs something to rest on.**` : ''}`);
  }
  const marked = all.filter((t) => t.item.marks?.length), face = (n) => { const k = [0, 1, 2].sort((a, b) => Math.abs(n.getComponent(b)) - Math.abs(n.getComponent(a)))[0]; return Math.abs(n.getComponent(k)) > 0.9 ? `${n.getComponent(k) > 0 ? '+' : '−'}${'XYZ'[k]}` : `the direction [${r2(n.x)}, ${r2(n.y)}, ${r2(n.z)}]`; };
  if (marked.length) {
    L.push('', '## Spots I marked on the parts', '', 'Design around these. Each has a point in the layout and the way it faces (out of the part).', '');
    for (const t of marked) for (const m of t.item.marks) {
      const { at, n } = markWorld(t.item, m), sz = m.size?.[0];
      const what = m.kind === 'open' ? `needs an opening${sz ? ` at least ${r2(m.size[0])} wide × ${r2(m.size[1])} high (mm, add clearance)` : ' (size not given: ask me)'} through whatever is in front of it, so it stays reachable`
        : m.kind === 'hole' ? `is a screw hole${sz ? `, Ø ${r2(sz)} mm` : ' (diameter not given: ask me)'}: give the new part a matching hole or post on this axis`
          : `must be kept clear${sz ? `: nothing within ${r2(m.size[0])} × ${r2(m.size[1])} mm in front of it` : ''}`;
      L.push(`- **${m.name}** on ${t.item.name}: ${what}. At ${vec(at)}, facing ${face(n)}. In layout.scad: \`${markName(names, t.item, m)}_at\`, \`_dir\`${sz ? ', `_size`' : ''}.`);
    }
  }
  if (cals().length) {
    L.push('', '## What I measured in the layout with the caliper', '');
    cals().forEach((m, i) => { const c = calText(m); L.push(`- ${m.name || `Measurement ${i + 1}`}: ${c.len} mm, from [${m.a.map(r2).join(', ')}] to [${m.b.map(r2).join(', ')}] (along ${c.parts})`); });
  }
  L.push('');
  const S = ['// Written by Caliper3D from the 3D layout before every chat message. Do not edit: changes are overwritten.', '// Millimetres, Z up, floor at Z = 0. For each part: the box it takes up in the layout.', '//   NAME_min, NAME_max, NAME_size   and   NAME_box(grow)   a solid of that box, made bigger by "grow" on every side', ''];
  for (const t of have) {
    const n = names.get(t.item.id), b = boxOf(t), s = b.getSize(new THREE.Vector3());
    S.push(`// ${t.item.name}`, `${n}_min = ${vec(b.min)};`, `${n}_max = ${vec(b.max)};`, `${n}_size = ${vec(s)};`, `module ${n}_box(grow = 0) { translate(${n}_min - [grow, grow, grow]) cube(${n}_size + 2 * [grow, grow, grow]); }`, '');
  }
  for (const t of marked) for (const m of t.item.marks) {
    const { at, n } = markWorld(t.item, m), k = markName(names, t.item, m);
    S.push(`// ${m.name} on ${t.item.name}: ${MARK[m.kind][1]}`, `${k}_at = ${vec(at)};`, `${k}_dir = ${vec(n)};`, ...(m.size?.[0] ? [`${k}_size = [${m.size.map(r2).join(', ')}];`] : []), '');
  }
  if (have.length) {
    const b = new THREE.Box3();
    for (const t of have) b.union(boxOf(t));
    S.push('// everything I have, together', `parts_min = ${vec(b.min)};`, `parts_max = ${vec(b.max)};`, `parts_size = ${vec(b.getSize(new THREE.Vector3()))};`, `module parts_boxes(grow = 0) { ${have.map((t) => `${names.get(t.item.id)}_box(grow);`).join(' ')} }`, '');
  }
  return { md: L.join('\n'), scad: S.join('\n') };
}
/** The layout from four sides in one picture (PNG bytes), with everything shown solid and uncut. */
async function picture() {
  const { renderer, scene, camera, controls } = gl, keep = { pos: camera.position.clone(), target: controls.target.clone(), near: camera.near, far: camera.far, aspect: camera.aspect, W: gl.W, H: gl.H, solo, on: cut.on, xray };
  const w = 800, h = 600, sheet = document.createElement('canvas'), g = sheet.getContext('2d');
  sheet.width = w * 2; sheet.height = h * 2;
  solo = null; cut.on = false; xray = false;
  const hidden = items().filter((i) => i.hidden);
  for (const i of hidden) i.hidden = false;
  apply();
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  const shots = [['iso', 'From the front right, above'], ['top', 'Top: X to the right, Y up'], ['front', 'Front: X to the right, Z up'], ['right', 'Right side: Y to the right, Z up']];
  shots.forEach(([name, label], i) => {
    look(name);
    camera.updateMatrixWorld();
    gl.key.position.copy(camera.position);
    renderer.render(scene, camera);
    const x = (i % 2) * w, y = Math.floor(i / 2) * h;
    g.fillStyle = '#171b22'; g.fillRect(x, y, w, h);
    g.drawImage(renderer.domElement, x, y, w, h);
    g.fillStyle = '#dde3ea'; g.font = '600 20px sans-serif'; g.fillText(label, x + 14, y + 30);
  });
  g.font = '16px sans-serif';
  items().forEach((it, i) => { g.fillStyle = it.color; g.fillRect(14, 46 + i * 24, 14, 14); g.fillStyle = '#dde3ea'; g.fillText(`${it.name}${it.role === 'make' ? ' (being designed)' : ''}`, 36, 59 + i * 24); });
  for (const i of hidden) i.hidden = true;
  solo = keep.solo; cut.on = keep.on; xray = keep.xray;
  renderer.setSize(keep.W, keep.H, false);
  camera.aspect = keep.aspect; camera.near = keep.near; camera.far = keep.far;
  camera.position.copy(keep.pos); controls.target.copy(keep.target);
  camera.updateProjectionMatrix();
  controls.update();
  apply();
  const blob = await new Promise((res) => sheet.toBlob(res, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}
/** What goes to the chat and into the package about the layout: [] when the layout is empty. */
export async function packLayout() {
  if (!host?.job() || !items().length) return [];
  setup();
  await sync();
  if (!things.size) return [];
  checkFit();
  calSync();
  const { md, scad } = describe(), enc = new TextEncoder();
  return [{ name: 'LAYOUT.md', data: enc.encode(md) }, { name: 'layout.scad', data: enc.encode(scad) }, { name: 'layout.png', data: await picture() }];
}
/**
 * The chat built or rebuilt these files of the design folder: bring each STL into the layout as a part to make.
 * It was designed in layout coordinates, so it goes exactly where its own numbers put it, and is locked there.
 */
export async function adopt(files, ask = '') {
  if (!host?.job()) return [];
  const got = [], built = [];
  for (const f of files) {
    if (!/\.stl$/i.test(f) || SKIP.test(f)) continue;
    const file = `design/${f}`;
    let it = items().find((i) => i.file === file);
    if (it) { it.rev = Date.now(); delete it.show; } // same part, new shape: read the file again, and show the newest
    else {
      it = { id: uid(), name: pretty(file), file, role: 'make', color: nextColor('make'), unit: 'mm', pos: [0, 0, 0], rot: [0, 0, 0], lock: true, rev: Date.now() };
      items().push(it);
    }
    got.push(it.name);
    built.push(it);
  }
  for (const it of built) await keepVersion(it, ask);
  if (got.length && gl) await sync();
  else if (got.length) host.dirty();
  return got;
}

// --------------------------------------------------------------------- api
export function init(h) {
  host = h;
  initCut({ gl: () => gl, things, allBox: () => allBox(), refresh: () => { apply(); hintNow(); }, refit: () => { resize(); look('same'); } });
}
/** The job was closed or another one opened: forget every part. */
export function reset() {
  for (const id of [...things.keys()]) drop(id);
  selected = solo = null;
  found = [];
  show.meas = false; tool = null; calFrom = calTo = null; pairs = []; around = null; near = []; hover = []; xray = false; $('#lay-xray').classList.remove('on');
  broken.clear();
  undo = []; redo = []; clashes = []; room = null; active = false;
  resetCut();
  last = host?.job() ? JSON.stringify(items()) : '[]';
}
/** Called whenever the layout comes into view. */
export async function render() {
  if (!host?.job()) return;
  setup();
  resize();
  if (!undo.length && !redo.length) last = JSON.stringify(items()); // what the job held when it was opened is not a step
  linkParts();
  list();
  await sync();
  found = await host.refresh().catch(() => found);
  list();
  // parts built before versions were kept: what they are now is their first version
  for (const it of items()) if (it.role === 'make' && builtName(it) && !it.versions?.length) keepVersion(it, '');
}
/** Show a part of the photos in the layout: its 3D shape picked, or its row where a shape can be added. */
export async function focusPart(partId) {
  await render();
  const it = items().find((i) => i.part === partId);
  if (it) select(it.id);
  else { $('#lay-bare-box').open = true; const li = document.querySelector(`#lay-bare li[data-part="${partId}"]`); li?.scrollIntoView({ block: 'nearest' }); li?.classList.add('flash'); setTimeout(() => li?.classList.remove('flash'), 1600); }
}
export const api = { things, items, select, look, addFiles, turn, slide, nudge, setCorner, undo: stepBack, redo: stepOn, get clashes() { return clashes; }, get room() { return room; }, get selected() { return selected; }, get gl() { return gl; } };
