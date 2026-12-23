import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import { showBrief, download } from './brief.js';
import { isImageName, openImage, setMode, is2D, api as imageApi } from './image2d.js';
import { mount, mounted } from './webfs.js';
import { offer as offerJob, open as openJob, api as jobApi } from './job.js';
import { buildTopology, pickFace, relateFaces, circleFrom3, closestOnSegment, cornerPos, triNormal } from './analysis.js';

// CAD convention: Z is up.
THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
THREE.Mesh.prototype.raycast = acceleratedRaycast;
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const V = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const A = (v) => [v.x, v.y, v.z];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CAD_EXT = { step: 'step', stp: 'step', iges: 'iges', igs: 'iges', brep: 'brep' };

const canvas = $('#gl'), overlay = $('#overlay'), viewport = $('#viewport');

// ------------------------------------------------------------------ settings
const UNIT = { mm: 1, cm: 10, m: 1000, in: 25.4 };
const settings = { model: 'mm', show: 'mm', prec: 2, snap: true };
const scale = () => UNIT[settings.model] / UNIT[settings.show];
const fN = (v) => (v * scale()).toFixed(settings.prec);
const fL = (v) => `${fN(v)} ${settings.show}`;
const fA = (v) => `${(v * scale() ** 2).toFixed(settings.prec)} ${settings.show}²`;
const fVol = (v) => `${(v * scale() ** 3).toFixed(settings.prec)} ${settings.show}³`;
const fDeg = (a) => `${a.toFixed(2)}°`;

// --------------------------------------------------------------------- scene
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.localClippingEnabled = true;

const scene = new THREE.Scene();
const persp = new THREE.PerspectiveCamera(32, 1, 0.1, 5000);
const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -5000, 5000);
persp.position.set(140, -180, 120);
let camera = persp;
let orthoHalfH = 100;
let W = 1, H = 1;

const hemi = new THREE.HemisphereLight(0xffffff, 0x5a6272, 1.9);
hemi.position.set(0, 0, 1);
const key = new THREE.DirectionalLight(0xffffff, 2.4);
scene.add(hemi, key, key.target);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = false;
controls.zoomToCursor = true;
controls.rotateSpeed = 0.9;
controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
controls.addEventListener('change', invalidate);

const clipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
const clipPlanes = []; // shared by every material; holds clipPlane while the section cut is on
const clip = { on: false, axis: 0, flip: false, t: 0.5 };

let dirty = false;
function invalidate() {
  if (dirty) return;
  dirty = true;
  requestAnimationFrame(render);
}
const _r = new THREE.Vector3(), _u = new THREE.Vector3(), _p = new THREE.Vector3();
function render() {
  dirty = false;
  const d = camera.position.distanceTo(controls.target) || 1;
  _r.setFromMatrixColumn(camera.matrixWorld, 0);
  _u.setFromMatrixColumn(camera.matrixWorld, 1);
  key.position.copy(camera.position).addScaledVector(_r, -0.35 * d).addScaledVector(_u, 0.45 * d);
  key.target.position.copy(controls.target);
  updateRuler();
  renderer.render(scene, camera);
  drawOverlay();
}

function updateOrtho() {
  const a = W / H;
  ortho.top = orthoHalfH;
  ortho.bottom = -orthoHalfH;
  ortho.left = -orthoHalfH * a;
  ortho.right = orthoHalfH * a;
  ortho.updateProjectionMatrix();
}
function resize() {
  W = Math.max(1, viewport.clientWidth);
  H = Math.max(1, viewport.clientHeight);
  renderer.setSize(W, H, false);
  persp.aspect = W / H;
  persp.updateProjectionMatrix();
  updateOrtho();
  overlay.setAttribute('viewBox', `0 0 ${W} ${H}`);
  invalidate();
}
new ResizeObserver(resize).observe(viewport);

// --------------------------------------------------------------------- model
let model = null;

function disposeObject(o) {
  scene.remove(o);
  o.geometry?.dispose();
  o.material?.dispose();
}
function clearModel() {
  suspendSave = true; // do not overwrite the saved work of the part being closed
  clearMeasurements();
  setPending([]);
  setHoverFace(null);
  if (!model) return;
  model.geometry.disposeBoundsTree();
  for (const o of [model.mesh, model.back, model.edges, model.grid]) disposeObject(o);
  model = null;
}

function niceStep(x) {
  const p = 10 ** Math.floor(Math.log10(x));
  const f = x / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}

function setModel({ positions, normals, index, colors, name, kind, bytes, parts }) {
  clearModel();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  if (index) geometry.setIndex(new THREE.BufferAttribute(index, 1));
  if (normals) geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  else geometry.computeVertexNormals();
  if (colors) geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.computeBoundsTree({ indirect: true }); // indirect: keeps triangle order, so face indices match the topology

  const topo = buildTopology(positions, index);
  const box = geometry.boundingBox.clone();
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const diag = size.length() || 1;

  const offset = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    color: colors ? 0xffffff : 0x9db0c6, vertexColors: !!colors, roughness: 0.62, metalness: 0.05,
    side: THREE.FrontSide, clippingPlanes: clipPlanes, ...offset,
  }));
  // Inside of the shell, visible through a section cut (or where a mesh is open / inside-out).
  const back = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    color: 0x9a5140, roughness: 0.9, side: THREE.BackSide, clippingPlanes: clipPlanes, ...offset,
  }));
  const eg = new THREE.BufferGeometry();
  eg.setAttribute('position', new THREE.BufferAttribute(topo.edgeLines, 3));
  const edges = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x0b0d11, transparent: true, opacity: 0.75, clippingPlanes: clipPlanes }));

  const span = Math.max(size.x, size.y, size.z * 0.5) || 1;
  const step = niceStep(span / 8);
  const half = Math.ceil((span * 0.85) / step) * step;
  const grid = new THREE.GridHelper(half * 2, Math.round((half * 2) / step), 0x5b6676, 0x39414d);
  grid.rotation.x = Math.PI / 2;
  grid.position.set(Math.round(center.x / step) * step, Math.round(center.y / step) * step, box.min.z - diag * 2e-4);
  grid.material.transparent = true;
  grid.material.opacity = 0.55;
  grid.material.depthWrite = false;

  // Picking uses its own double-sided material so inner walls are reachable through a cut.
  const pickMesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));

  scene.add(mesh, back, edges, grid);
  model = { name, kind, bytes, parts, geometry, mesh, back, edges, grid, pickMesh, topo, box, center, size, diag, radius: geometry.boundingSphere.radius || 1, gridStep: step };

  persp.near = diag * 0.002;
  persp.far = diag * 60;
  ortho.near = -diag * 60;
  ortho.far = diag * 60;
  if (CAD_EXT[kind.toLowerCase()]) {
    settings.model = 'mm'; // the CAD importer already converts to millimetres
    $('#unit-model').value = 'mm';
  }
  $('#unit-model').disabled = !!CAD_EXT[kind.toLowerCase()];
  $('#empty').hidden = true;
  document.body.classList.add('has-model'); // the brief, section cut and units only mean something with a part open
  clip.on = false; // a new part always opens whole
  $('#clip-on').checked = false;
  applyDisplay();
  applyClip();
  setView('iso');
  renderInfo();
  document.title = `${name} · Caliper3D`;
}

function renderInfo() {
  const sec = $('#info-section');
  sec.hidden = !model;
  if (!model) return;
  const s = model.topo.stats, z = model.size;
  const closed = s.openEdges === 0;
  const rows = [
    ['File', esc(model.name)],
    ['Format', `${model.kind}${model.parts > 1 ? ` · ${model.parts} bodies` : ''}`],
    ['Size X', fL(z.x)],
    ['Size Y', fL(z.y)],
    ['Size Z', fL(z.z)],
    ['Surface', fA(s.area)],
    ['Volume', closed ? fVol(s.volume) : `≈ ${fVol(s.volume)}`],
    ['Triangles', s.triangles.toLocaleString()],
    ['Watertight', closed ? 'yes' : `no · ${s.openEdges.toLocaleString()} open edges`, closed ? '' : 'warn'],
  ];
  $('#info').innerHTML = rows.map(([k, v, c]) => `<dt>${k}</dt><dd class="${c || ''}">${v}</dd>`).join('');
  $('#st-grid').textContent = `floor grid ${fL(model.gridStep)}`;
}

// ---------------------------------------------------------------------- view
const VIEWS = {
  iso: [1, -1.15, 0.8], front: [0, -1, 0], back: [0, 1, 0], right: [1, 0, 0], left: [-1, 0, 0],
  top: [0, -1e-4, 1], bottom: [0, 1e-4, -1],
};
function setView(name) {
  if (!model) return;
  const dir = name ? V(VIEWS[name]).normalize() : camera.position.clone().sub(controls.target).normalize();
  const r = model.radius * 1.08;
  const fov = THREE.MathUtils.degToRad(persp.fov) / 2;
  const fovMin = Math.min(fov, Math.atan(Math.tan(fov) * (W / H)));
  controls.target.copy(model.center);
  persp.position.copy(model.center).addScaledVector(dir, r / Math.sin(fovMin));
  ortho.position.copy(model.center).addScaledVector(dir, model.diag * 4);
  orthoHalfH = W >= H ? r : r / (W / H);
  ortho.zoom = 1;
  updateOrtho();
  controls.update();
  camera.updateMatrixWorld();
  invalidate();
}
function setOrtho(on) {
  const to = on ? ortho : persp;
  if (camera === to) return;
  const dir = camera.position.clone().sub(controls.target);
  const d = dir.length();
  dir.normalize();
  const t = Math.tan(THREE.MathUtils.degToRad(persp.fov) / 2);
  if (on) {
    orthoHalfH = d * t;
    ortho.zoom = 1;
    ortho.position.copy(controls.target).addScaledVector(dir, Math.max(d, (model?.diag || 100) * 4));
    updateOrtho();
  } else {
    persp.position.copy(controls.target).addScaledVector(dir, orthoHalfH / ortho.zoom / t);
  }
  to.quaternion.copy(camera.quaternion);
  camera = to;
  controls.object = to;
  controls.update();
  camera.updateMatrixWorld();
  $('#t-ortho').classList.toggle('on', on);
  invalidate();
}

const display = { edges: true, wire: false, xray: false };
function applyDisplay() {
  if (!model) return;
  const m = model.mesh.material;
  m.wireframe = display.wire;
  m.transparent = display.xray;
  m.opacity = display.xray ? 0.32 : 1;
  m.depthWrite = !display.xray;
  m.needsUpdate = true;
  model.back.visible = !display.wire && !display.xray;
  model.edges.visible = display.edges && !display.wire;
  invalidate();
}

function applyClip() {
  clipPlanes.length = 0;
  if (clip.on) clipPlanes.push(clipPlane);
  if (model) {
    const lo = model.box.min.getComponent(clip.axis), hi = model.box.max.getComponent(clip.axis);
    const pad = (hi - lo) * 0.001;
    const pos = lo - pad + (hi - lo + 2 * pad) * clip.t;
    const s = clip.flip ? 1 : -1;
    clipPlane.normal.set(0, 0, 0).setComponent(clip.axis, s);
    clipPlane.constant = -s * pos;
    for (const o of [model.mesh, model.back, model.edges]) o.material.needsUpdate = true;
    for (const m of measurements) for (const f of m.meshes || []) f.material.needsUpdate = true;
    $('#clip-read').textContent = clip.on ? `showing ${'XYZ'[clip.axis]} ${clip.flip ? '≥' : '≤'} ${fL(pos)}` : '';
  }
  invalidate();
}

// ------------------------------------------------------------------- picking
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const POINT_TOOLS = new Set(['distance', 'angle', 'circle', 'origin']);
// Positions are reported relative to this point (the file's own zero until you pick one).
const origin = new THREE.Vector3();
const rel = (p) => { const r = p.clone().sub(origin); return `${fN(r.x)}, ${fN(r.y)}, ${fN(r.z)}`; };

function project(v) {
  _p.copy(v).project(camera);
  return { x: ((_p.x + 1) / 2) * W, y: ((1 - _p.y) / 2) * H, ok: _p.z > -1 && _p.z < 1 };
}
function screenDist(v, x, y) {
  const s = project(v);
  return s.ok ? Math.hypot(s.x - x, s.y - y) : Infinity;
}

function castAt(x, y) {
  ndc.set((x / W) * 2 - 1, -(y / H) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  raycaster.firstHitOnly = !clip.on;
  for (const h of raycaster.intersectObject(model.pickMesh, false)) {
    if (!clip.on || clipPlane.distanceToPoint(h.point) >= 0) return h;
  }
  return null;
}

/** What is under screen position (x, y): { point, kind: 'face'|'corner'|'edge', tri } or null. */
function pickAt(x, y, snap = settings.snap && POINT_TOOLS.has(tool), corners = true) {
  if (!model) return null;
  let hit = castAt(x, y);
  const viewDir = raycaster.ray.direction.clone();
  // Just off the silhouette: still allow snapping to an outline corner or edge.
  let nearMiss = false;
  if (!hit && snap) {
    for (let i = 0; i < 8 && !hit; i++) hit = castAt(x + 8 * Math.cos((i * Math.PI) / 4), y + 8 * Math.sin((i * Math.PI) / 4));
    nearMiss = true;
  }
  if (!hit) return null;
  const res = { point: hit.point.clone(), kind: nearMiss ? 'miss' : 'face', tri: hit.faceIndex, viewDir };
  if (!snap) return res;

  const topo = model.topo, t = hit.faceIndex;
  const cand = [t];
  for (let e = 0; e < 3; e++) if (topo.nbr[3 * t + e] >= 0) cand.push((topo.nbr[3 * t + e] / 3) | 0);
  let best = 13;
  for (const u of corners ? cand : []) {
    for (let k = 0; k < 3; k++) {
      if (!topo.featVert[topo.tw[3 * u + k]]) continue;
      const p = V(cornerPos(topo, 3 * u + k));
      const d = screenDist(p, x, y);
      if (d < best) {
        best = d;
        res.point = p;
        res.kind = 'corner';
      }
    }
  }
  if (res.kind === 'corner') return res;
  best = nearMiss ? 13 : 9;
  const hp = A(hit.point);
  for (const u of cand) {
    for (let k = 0; k < 3; k++) {
      if (!topo.feat[3 * u + k]) continue;
      const ea = cornerPos(topo, 3 * u + k), eb = cornerPos(topo, 3 * u + ((k + 1) % 3));
      const p = V(closestOnSegment(hp, ea, eb));
      const d = screenDist(p, x, y);
      if (d < best) {
        best = d;
        res.point = p;
        res.kind = 'edge';
        res.edgeDir = V(eb).sub(V(ea)).normalize();
      }
    }
  }
  return res.kind === 'miss' ? null : res;
}

function faceMesh(face, color, opacity) {
  const { topo } = model;
  const arr = new Float32Array(face.tris.length * 9);
  let o = 0;
  for (const t of face.tris) {
    for (let k = 0; k < 3; k++) {
      const i = 3 * (topo.index ? topo.index[3 * t + k] : 3 * t + k);
      arr[o++] = topo.pos[i];
      arr[o++] = topo.pos[i + 1];
      arr[o++] = topo.pos[i + 2];
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
    color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, clippingPlanes: clipPlanes,
  }));
  mesh.renderOrder = 2;
  scene.add(mesh);
  return mesh;
}

// -------------------------------------------------------------- measurements
const AMBER = 0xffb224, LIVE = 0x4cc9f0;
const measurements = [];
let seq = 0;
let selected = null;
let tool = null;
let pending = []; // picked points (Vector3) or faces, depending on the tool
let pendingMeshes = [];
let hover = null;
let hoverFace = null; // { face, set, mesh }
let mouse = null;

// Distance tool alignment: free, locked to a world axis, or relative to a reference edge.
const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
const ALIGN_NOTE = { x: 'along X only', y: 'along Y only', z: 'along Z only', par: 'measured along the reference edge', perp: 'square to the reference edge' };
const align = { mode: 'free', dir: null };
const edgeRef = () => tool === 'distance' && (align.mode === 'par' || align.mode === 'perp');
/** Apply the alignment to a raw pair of picks: the segment to measure, plus a helper line. */
function constrain(a, p) {
  const dir = AXES[align.mode] || (edgeRef() ? align.dir : null);
  if (!dir) return { a, b: p };
  const foot = a.clone().addScaledVector(dir, p.clone().sub(a).dot(dir));
  if (align.mode === 'perp') return { a: foot, b: p, guide: [a, foot], mode: align.mode };
  return { a, b: foot, guide: [p, foot], mode: align.mode };
}

const HINTS = {
  distance: ['Distance: click the first point', 'Distance: click the second point'],
  angle: ['Angle: click a point on the first arm', 'Angle: click the corner', 'Angle: click a point on the second arm'],
  circle: ['Circle: click a point on the rim (1 of 3)', 'Circle: click a second point on the rim (2 of 3)', 'Circle: click a third point on the rim (3 of 3)'],
  face: ['Face / Hole: click a flat face, hole or cylinder'],
  gap: ['Face to face: click the first face or hole', 'Face to face: click the second face or hole'],
  thick: ['Thickness: click a wall'],
  origin: ['Origin: click the corner or point that all positions should be measured from'],
  opening: ['Opening: looking straight at one side, drag a box around the port or connector'],
};

function setPending(p) {
  for (const m of pendingMeshes) disposeObject(m);
  pendingMeshes = [];
  pending = p;
  updateHint();
}
function setHoverFace(hf) {
  if (hoverFace) disposeObject(hoverFace.mesh);
  hoverFace = hf;
}
function updateHint() {
  if (is2D()) return;
  let h = tool ? (model ? HINTS[tool][pending.length] : 'Open a model first') : '';
  if (model && edgeRef()) {
    h = pending.length === 0 ? 'Distance: click the reference edge'
      : align.mode === 'perp' ? 'Now click a point or the other edge: the gap is measured square to the first edge'
      : 'Now click a point: the distance is measured along the first edge';
  } else if (model && tool === 'distance' && AXES[align.mode]) h += ` (${ALIGN_NOTE[align.mode]})`;
  $('#hint').textContent = h;
  $('#align').hidden = tool !== 'distance';
}
function setTool(t) {
  tool = t === tool ? null : t;
  setPending([]);
  setHoverFace(null);
  for (const b of $$('button[data-tool]')) b.classList.toggle('active', b.dataset.tool === tool);
  controls.mouseButtons.LEFT = tool === 'opening' ? -1 : THREE.MOUSE.ROTATE;
  boxDrag = null;
  if (tool === 'opening' && model) {
    const v = viewAxis(0.5);
    setOrtho(true);
    setView(v ? v.view : 'front');
  }
  canvas.classList.toggle('picking', !!tool);
  if (mouse) refreshHover();
  invalidate();
}

// ---- openings: a rectangle marked on one side of the part (a port, a connector, a slot)
let boxDrag = null;
const SIDES = [['left', 'right'], ['back', 'front'], ['bottom', 'top']]; // [looking along +axis, looking along -axis]
/** Which main axis the camera looks along, if it is close enough to straight-on. */
function viewAxis(min = 0.9995) {
  camera.getWorldDirection(_p);
  const d = [_p.x, _p.y, _p.z];
  const ax = Math.abs(d[0]) > Math.abs(d[1]) ? (Math.abs(d[0]) > Math.abs(d[2]) ? 0 : 2) : Math.abs(d[1]) > Math.abs(d[2]) ? 1 : 2;
  if (Math.abs(d[ax]) < min) return null;
  return { ax, view: SIDES[ax][d[ax] > 0 ? 0 : 1], at: d[ax] > 0 ? model.box.min.getComponent(ax) : model.box.max.getComponent(ax) };
}
const screenToWorld = (x, y) => new THREE.Vector3((x / W) * 2 - 1, -(y / H) * 2 + 1, 0).unproject(camera);
function openingFromDrag(d) {
  const v = camera.isOrthographicCamera ? viewAxis() : null;
  if (!v) return null;
  const p = screenToWorld(d.x0, d.y0), q = screenToWorld(d.x1, d.y1);
  const a = p.clone().min(q), b = p.clone().max(q);
  a.setComponent(v.ax, v.at);
  b.setComponent(v.ax, v.at);
  return { type: 'opening', ax: v.ax, side: v.view, a, b };
}
function openingCorners(m) {
  const u = (m.ax + 1) % 3;
  const c = [m.a.clone(), m.a.clone(), m.b.clone(), m.b.clone()];
  c[1].setComponent(u, m.b.getComponent(u));
  c[3].setComponent(u, m.a.getComponent(u));
  return c;
}
function openingText(m) {
  const u = (m.ax + 1) % 3, v = (m.ax + 2) % 3, [h, w] = m.ax === 2 ? [u, v] : m.ax === 1 ? [v, u] : [u, v];
  const size = m.b.clone().sub(m.a), lo = m.a.clone().sub(origin), hi = m.b.clone().sub(origin);
  const range = (i) => `${'XYZ'[i]} ${fN(lo.getComponent(i))} to ${fN(hi.getComponent(i))}`;
  return { size: `${fN(size.getComponent(h))} × ${fL(size.getComponent(w))}`, axes: `${'XYZ'[h]} × ${'XYZ'[w]}`, ranges: `${range(h)}, ${range(w)}` };
}

function faceTitle(f) {
  if (f.type === 'plane') return f.facet ? 'Flat facet' : 'Flat face';
  if (f.sweep >= 359) return f.convex ? 'Cylinder' : 'Hole';
  return f.convex ? 'Rounded edge' : 'Fillet / arc';
}
const faceSize = (f) => (f.size ? `${fN(f.size.length)} × ${fL(f.size.width)}` : '');
const faceValue = (f) => (f.type === 'plane' ? faceSize(f) || fA(f.area) : f.sweep >= 359 ? `⌀ ${fL(2 * f.radius)}` : `R ${fL(f.radius)}`);

/** Text for a measurement: { kind, val, sub }. */
function describe(m) {
  switch (m.type) {
    case 'distance': {
      const d = m.b.clone().sub(m.a);
      return { kind: 'Distance', val: fL(d.length()), sub: `ΔX ${fN(Math.abs(d.x))}   ΔY ${fN(Math.abs(d.y))}   ΔZ ${fN(Math.abs(d.z))}${m.mode ? `\n${ALIGN_NOTE[m.mode]}` : ''}` };
    }
    case 'angle': {
      const u = m.a.clone().sub(m.b), v = m.c.clone().sub(m.b);
      return { kind: 'Angle', val: fDeg(THREE.MathUtils.radToDeg(u.angleTo(v))), sub: `arm 1  ${fL(u.length())}\narm 2  ${fL(v.length())}\nend to end  ${fL(m.a.distanceTo(m.c))}` };
    }
    case 'circle':
      return { kind: 'Circle', val: `⌀ ${fL(2 * m.radius)}`, sub: `R ${fL(m.radius)}\ncentre ${rel(m.center)}` };
    case 'face': {
      const f = m.face;
      if (f.type === 'plane') return { kind: faceTitle(f), val: faceSize(f) || fA(f.area), sub: `${f.size ? `length ${fL(f.size.length)}\nwidth  ${fL(f.size.width)}\narea   ${fA(f.area)}\n` : ''}normal ${f.normal.map((x) => x.toFixed(3)).join(', ')}` };
      const full = f.sweep >= 359;
      return {
        kind: faceTitle(f), val: faceValue(f),
        sub: (full ? `R ${fL(f.radius)}   ${f.convex ? 'length' : 'depth'} ${fL(f.length)}` : `arc ${f.sweep.toFixed(0)}°   length ${fL(f.length)}`) + `\ncentre ${rel(V(f.center))}`,
      };
    }
    case 'gap': {
      const r = m.rel;
      const names = `${faceTitle(m.faces[0]).toLowerCase()} → ${faceTitle(m.faces[1]).toLowerCase()}`;
      let sub = `${r.note}\n${names}`;
      if (r.extra?.surfaceGap !== undefined) sub += `\nhole edge to face ${fL(r.extra.surfaceGap)}`;
      if (r.extra?.edgeGap !== undefined) sub += `\nedge to edge ${fL(r.extra.edgeGap)}`;
      if (r.kind === 'angle' && r.distance !== undefined) sub += `\naxes pass ${fL(r.distance)} apart`;
      return { kind: 'Face to face', val: r.kind === 'distance' ? fL(r.distance) : fDeg(r.angle), sub };
    }
    case 'opening': {
      const t = openingText(m);
      return { kind: `Opening · ${m.side} side`, val: t.size, sub: `size is ${t.axes}\n${t.ranges.replace(', ', '\n')}` };
    }
    case 'thick':
      return { kind: 'Thickness', val: fL(m.a.distanceTo(m.b)), sub: 'straight through the wall' };
  }
}

function addMeasurement(m) {
  m.id = ++seq;
  measurements.push(m);
  selected = m.id;
  renderList();
  saveSession();
  invalidate();
}
function removeMeasurement(id) {
  const i = measurements.findIndex((m) => m.id === id);
  if (i < 0) return;
  for (const f of measurements[i].meshes || []) disposeObject(f);
  measurements.splice(i, 1);
  if (selected === id) selected = null;
  renderList();
  saveSession();
  invalidate();
}
function clearMeasurements() {
  for (const m of measurements) for (const f of m.meshes || []) disposeObject(f);
  measurements.length = 0;
  selected = null;
  renderList();
  saveSession();
  invalidate();
}
function renderList() {
  $('#mlist-empty').hidden = measurements.length > 0;
  $('#mlist').innerHTML = measurements.map((m, i) => {
    const d = describe(m);
    return `<li data-id="${m.id}" class="${m.id === selected ? 'sel' : ''}"><div class="kind">${i + 1} · ${esc(d.kind)}</div><div class="val">${esc(d.val)}</div><div class="sub">${esc(d.sub)}</div><input class="nm" type="text" value="${esc(m.name || '')}" placeholder="name it, e.g. USB opening" aria-label="Name"><button class="del" title="Remove" aria-label="Remove measurement">×</button></li>`;
  }).join('');
}

function onPick() {
  if (!tool || !model) return;
  if (!hover) return;
  const topo = model.topo;
  if (tool === 'origin') {
    origin.copy(hover.point);
    setTool('origin'); // one click, then the tool switches itself off
    renderList();
    saveSession();
    return toast('Origin set: positions are now measured from this point', true);
  }
  if (POINT_TOOLS.has(tool)) {
    const pts = [...pending, hover.point.clone()];
    if (tool === 'distance' && pts.length === 1 && edgeRef()) {
      if (hover.kind !== 'edge') return toast('Click on a sharp edge to set the reference direction');
      align.dir = hover.edgeDir.clone();
      setPending(pts);
    } else if (tool === 'distance' && pts.length === 2) {
      const c = constrain(pts[0], pts[1]);
      if (c.a.distanceTo(c.b) > 0) addMeasurement({ type: 'distance', a: c.a, b: c.b, guide: c.guide, mode: c.mode });
      else toast('Those two points are level in that direction: the distance is zero');
      setPending([]);
    } else if (tool === 'angle' && pts.length === 3) {
      addMeasurement({ type: 'angle', a: pts[0], b: pts[1], c: pts[2] });
      setPending([]);
    } else if (tool === 'circle' && pts.length === 3) {
      const c = circleFrom3(A(pts[0]), A(pts[1]), A(pts[2]));
      if (c) addMeasurement({ type: 'circle', pts, center: V(c.center), normal: V(c.normal), radius: c.radius });
      else toast('Those three points are in a straight line');
      setPending([]);
    } else setPending(pts);
  } else if (tool === 'face' || tool === 'gap') {
    const face = pickFace(topo, hover.tri);
    if (!face) return;
    if (tool === 'face') {
      addMeasurement({ type: 'face', face, meshes: [faceMesh(face, AMBER, 0.3)] });
    } else if (pending.length === 0) {
      setPending([face]);
      pendingMeshes = [faceMesh(face, LIVE, 0.55)];
    } else {
      const first = pending[0];
      if (first.tris[0] === face.tris[0] && first.tris.length === face.tris.length) return toast('Pick a different face for the second click');
      const rel = relateFaces(first, face);
      addMeasurement({ type: 'gap', faces: [first, face], rel, meshes: [faceMesh(first, AMBER, 0.3), faceMesh(face, AMBER, 0.3)] });
      setPending([]);
    }
    setHoverFace(null);
  } else if (tool === 'thick') {
    const n = V(triNormal(topo, hover.tri));
    if (n.dot(hover.viewDir) > 0) n.negate(); // we are looking at the inside of this wall
    const rc = new THREE.Raycaster(hover.point.clone().addScaledVector(n, -model.diag * 1e-5), n.clone().negate());
    const hit = rc.intersectObject(model.pickMesh, false).find((h) => h.faceIndex !== hover.tri && h.distance > model.diag * 1e-6);
    if (hit) addMeasurement({ type: 'thick', a: hover.point.clone(), b: hit.point.clone() });
    else toast('No opposite wall behind this point');
  }
  invalidate();
}

function refreshHover() {
  // the first click of an edge-referenced distance must land on an edge
  hover = !mouse || !model ? null : edgeRef() && !pending.length ? pickAt(mouse.x, mouse.y, true, false) : pickAt(mouse.x, mouse.y);
  if (tool === 'face' || tool === 'gap') {
    if (!hover) setHoverFace(null);
    else if (!hoverFace || !hoverFace.set.has(hover.tri)) {
      const face = pickFace(model.topo, hover.tri);
      setHoverFace(face ? { face, set: new Set(face.tris), mesh: faceMesh(face, LIVE, 0.3) } : null);
    }
  }
  const p = hover?.point;
  $('#st-pos').textContent = p ? `X ${fN(p.x - origin.x)}  Y ${fN(p.y - origin.y)}  Z ${fN(p.z - origin.z)} ${settings.show}` : '';
  $('#st-snap').textContent = hover && tool && POINT_TOOLS.has(tool) ? { corner: '■ corner', edge: '◆ edge', face: '● surface' }[hover.kind] : '';
  invalidate();
}

// ------------------------------------------------------------------- overlay
let S = [];
const P2 = (p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
function sLine(a, b, cls = '') {
  const p = project(a), q = project(b);
  if (!p.ok || !q.ok) return;
  if (!cls.includes('thin')) S.push(`<line class="halo" x1="${p.x.toFixed(1)}" y1="${p.y.toFixed(1)}" x2="${q.x.toFixed(1)}" y2="${q.y.toFixed(1)}"/>`);
  S.push(`<line class="ln ${cls}" x1="${p.x.toFixed(1)}" y1="${p.y.toFixed(1)}" x2="${q.x.toFixed(1)}" y2="${q.y.toFixed(1)}"/>`);
}
function sPoly(pts, cls = '', closed = false) {
  const s = pts.map(project);
  if (s.some((p) => !p.ok)) return;
  const d = `M${s.map(P2).join('L')}${closed ? 'Z' : ''}`;
  S.push(`<path class="halo" d="${d}"/><path class="ln ${cls}" d="${d}"/>`);
}
function sDot(a, r = 3.5) {
  const p = project(a);
  if (p.ok) S.push(`<circle class="dot" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${r}"/>`);
}
function sText(a, text, cls = '', dx = 0, dy = -9) {
  const p = project(a);
  if (p.ok) S.push(`<text class="${cls}" x="${(p.x + dx).toFixed(1)}" y="${(p.y + dy).toFixed(1)}" text-anchor="middle">${esc(text)}</text>`);
}
const mid = (a, b) => a.clone().add(b).multiplyScalar(0.5);

function drawAngle(a, b, c, label) {
  sLine(b, a);
  sLine(b, c);
  sLine(a, c, 'dash thin');
  sText(mid(a, b), fL(a.distanceTo(b)), 'small');
  sText(mid(b, c), fL(b.distanceTo(c)), 'small');
  sText(mid(a, c), fL(a.distanceTo(c)), 'small');
  const u = a.clone().sub(b), v = c.clone().sub(b);
  const R = 0.3 * Math.min(u.length(), v.length());
  u.normalize();
  v.normalize();
  const th = u.angleTo(v);
  if (th > 1e-4 && th < Math.PI - 1e-4) {
    const pts = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      pts.push(u.clone().multiplyScalar(Math.sin((1 - t) * th)).addScaledVector(v, Math.sin(t * th)).normalize().multiplyScalar(R).add(b));
    }
    sPoly(pts, 'thin');
    sText(pts[12], label, '', 0, -6);
  } else sText(b, label);
  sDot(a);
  sDot(b);
  sDot(c);
}
function drawCircle(center, normal, radius, pts, label) {
  const e1 = pts[0].clone().sub(center).normalize();
  const e2 = normal.clone().cross(e1);
  const ring = [];
  for (let i = 0; i < 72; i++) {
    const t = (i / 72) * Math.PI * 2;
    ring.push(center.clone().addScaledVector(e1, radius * Math.cos(t)).addScaledVector(e2, radius * Math.sin(t)));
  }
  sPoly(ring, '', true);
  sLine(center.clone().addScaledVector(e1, -radius), pts[0], 'dash thin');
  for (const p of pts) sDot(p);
  sDot(center, 2.5);
  sText(center, label);
}
function drawDistance(a, b, label, legs, guide) {
  if (guide && guide[0].distanceTo(guide[1]) > 0) {
    sLine(guide[0], guide[1], 'dash thin');
    sDot(guide[0], 2.5);
  }
  if (legs) {
    const c1 = new THREE.Vector3(b.x, a.y, a.z), c2 = new THREE.Vector3(b.x, b.y, a.z);
    const d = b.clone().sub(a);
    const eps = a.distanceTo(b) * 1e-6;
    if (Math.abs(d.x) > eps) { sLine(a, c1, 'dash thin ax-x'); sText(mid(a, c1), `ΔX ${fN(Math.abs(d.x))}`, 'small ax-x', 0, 12); }
    if (Math.abs(d.y) > eps) { sLine(c1, c2, 'dash thin ax-y'); sText(mid(c1, c2), `ΔY ${fN(Math.abs(d.y))}`, 'small ax-y', 0, 12); }
    if (Math.abs(d.z) > eps) { sLine(c2, b, 'dash thin ax-z'); sText(mid(c2, b), `ΔZ ${fN(Math.abs(d.z))}`, 'small ax-z', 0, 12); }
  }
  sLine(a, b);
  sDot(a);
  sDot(b);
  sText(mid(a, b), label);
}
function drawFaceMark(f, label, sized = true) {
  const c = V(f.center);
  if (sized && f.type === 'plane' && f.size) {
    const q = f.size.corners.map(V);
    sPoly(q, 'dash thin', true);
    sText(mid(q[0], q[1]), fL(q[0].distanceTo(q[1])), 'small');
    sText(mid(q[1], q[2]), fL(q[1].distanceTo(q[2])), 'small');
    if (label) label = `${label.includes(': ') ? label.split(': ')[0] + ': ' : ''}${fA(f.area)}`;
  }
  if (f.type === 'cylinder') {
    const ax = V(f.axis).multiplyScalar(f.length / 2 + f.radius * 0.6);
    sLine(c.clone().sub(ax), c.clone().add(ax), 'dash thin');
  }
  if (label) {
    sDot(c, 2.5);
    sText(c, label);
  }
}
function drawMeasurement(m) {
  const d = describe(m);
  if (m.name) d.val = `${m.name}: ${d.val}`;
  switch (m.type) {
    case 'distance': return drawDistance(m.a, m.b, d.val, m.id === selected && !m.mode, m.guide);
    case 'angle': return drawAngle(m.a, m.b, m.c, d.val);
    case 'circle': return drawCircle(m.center, m.normal, m.radius, m.pts, d.val);
    case 'face': return drawFaceMark(m.face, d.val);
    case 'thick': return drawDistance(m.a, m.b, d.val, false);
    case 'opening': {
      // looking straight at a different side, this outline would only be clutter
      const v = camera.isOrthographicCamera ? viewAxis() : null;
      if (v && v.view !== m.side) return;
      const c = openingCorners(m);
      sPoly(c, '', true);
      return sText(mid(c[0], c[2]), d.val);
    }
    case 'gap': {
      for (const f of m.faces) drawFaceMark(f, null, false);
      const a = V(m.rel.p1), b = V(m.rel.p2);
      if (m.rel.kind === 'distance' && a.distanceTo(b) > 0) drawDistance(a, b, d.val, false);
      else {
        sLine(a, b, 'dash thin');
        sText(mid(a, b), d.val);
      }
    }
  }
}

// Ruler grid: graph paper over the part, on whichever main plane faces the camera,
// numbered from the part's own corner so sizes can be read straight off it.
const ruler = { on: false, step: 0, lines: null, key: '', labels: [] };
function updateRuler() {
  if (!ruler.on || !model) {
    if (ruler.lines) ruler.lines.visible = false;
    ruler.labels = [];
    return;
  }
  camera.getWorldDirection(_p);
  const d = [_p.x, _p.y, _p.z];
  const ax = Math.abs(d[0]) > Math.abs(d[1]) ? (Math.abs(d[0]) > Math.abs(d[2]) ? 0 : 2) : Math.abs(d[1]) > Math.abs(d[2]) ? 1 : 2;
  const u = (ax + 1) % 3, v = (ax + 2) % 3;
  const lo = model.box.min.toArray(), hi = model.box.max.toArray();
  const at = d[ax] > 0 ? lo[ax] : hi[ax]; // the side of the part nearest the camera
  let step = ruler.step > 0 ? ruler.step / scale() : niceStep(Math.max(hi[u] - lo[u], hi[v] - lo[v]) / 10);
  while (Math.max(hi[u] - lo[u], hi[v] - lo[v]) / step > 400) step *= 10;
  const key = [model.name, model.topo.nt, ax, at, step].join('|');
  if (key !== ruler.key) {
    ruler.key = key;
    if (ruler.lines) disposeObject(ruler.lines);
    const nu = Math.ceil((hi[u] - lo[u]) / step - 1e-6) + 1, nv = Math.ceil((hi[v] - lo[v]) / step - 1e-6) + 1;
    const u0 = lo[u] - step, u1 = lo[u] + nu * step, v0 = lo[v] - step, v1 = lo[v] + nv * step;
    const pt = (a, b) => { const p = [0, 0, 0]; p[ax] = at; p[u] = a; p[v] = b; return p; };
    const seg = [];
    ruler.ticks = { u: [], v: [] };
    for (let i = -1; i <= nu; i++) {
      seg.push(...pt(lo[u] + i * step, v0), ...pt(lo[u] + i * step, v1));
      if (i >= 0) ruler.ticks.u.push({ p: V(pt(lo[u] + i * step, v0)), value: i * step });
    }
    for (let i = -1; i <= nv; i++) {
      seg.push(...pt(u0, lo[v] + i * step), ...pt(u1, lo[v] + i * step));
      if (i >= 0) ruler.ticks.v.push({ p: V(pt(u0, lo[v] + i * step)), value: i * step });
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(seg), 3));
    ruler.lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: LIVE, transparent: true, opacity: 0.42, depthTest: false, depthWrite: false }));
    ruler.lines.renderOrder = 3;
    scene.add(ruler.lines);
    ruler.axes = 'XYZ'[u] + 'XYZ'[v];
    ruler.stepModel = step;
  }
  ruler.lines.visible = true;
}
function drawRuler() {
  if (!ruler.on || !model || !ruler.ticks) return;
  const num = (x) => String(+(x * scale()).toFixed(4));
  for (const [list, dx, dy] of [[ruler.ticks.u, 0, 14], [ruler.ticks.v, -16, 4]]) {
    if (list.length < 2) continue;
    const a = project(list[0].p), b = project(list[1].p);
    const every = Math.max(1, Math.ceil(30 / (Math.hypot(a.x - b.x, a.y - b.y) || 1)));
    list.forEach((t, i) => { if (i % every === 0) sText(t.p, num(t.value), 'small grid', dx, dy); });
  }
  $('#st-grid').textContent = `ruler grid ${fL(ruler.stepModel)} (${ruler.axes} plane)`;
}

// Size box: the part's overall X, Y, Z dimensions.
const dims = { on: false };
function drawDims() {
  if (!dims.on || !model) return;
  const lo = model.box.min, hi = model.box.max;
  const c = (i) => new THREE.Vector3(i & 1 ? hi.x : lo.x, i & 2 ? hi.y : lo.y, i & 4 ? hi.z : lo.z);
  for (const [i, j] of [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]]) sLine(c(i), c(j), 'thin box');
  // label the three box edges that meet at the corner nearest the camera
  let near = 0, best = Infinity;
  for (let i = 0; i < 8; i++) {
    const dd = camera.isOrthographicCamera ? c(i).sub(controls.target).dot(camera.getWorldDirection(_r)) : c(i).distanceTo(camera.position);
    if (dd < best) { best = dd; near = i; }
  }
  for (const [bit, cls, name, len] of [[1, 'ax-x', 'X', hi.x - lo.x], [2, 'ax-y', 'Y', hi.y - lo.y], [4, 'ax-z', 'Z', hi.z - lo.z]]) {
    const a = c(near), b = c(near ^ bit);
    sLine(a, b, cls);
    sText(mid(a, b), `${name} ${fL(len)}`, 'dim', 0, -8);
  }
}

function drawGizmo() {
  const cx = 46, cy = H - 46, L = 30;
  const q = camera.quaternion.clone().invert();
  const axes = [['X', 'ax-x', new THREE.Vector3(1, 0, 0)], ['Y', 'ax-y', new THREE.Vector3(0, 1, 0)], ['Z', 'ax-z', new THREE.Vector3(0, 0, 1)]]
    .map(([n, c, v]) => ({ n, c, v: v.applyQuaternion(q) }))
    .sort((a, b) => a.v.z - b.v.z);
  for (const { n, c, v } of axes) {
    const x = cx + v.x * L, y = cy - v.y * L;
    S.push(`<line class="ln ${c}" stroke-width="2.2" x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/>`);
    S.push(`<text class="small ${c}" x="${(cx + v.x * (L + 9)).toFixed(1)}" y="${(cy - v.y * (L + 9) + 4).toFixed(1)}" text-anchor="middle">${n}</text>`);
  }
}

function drawOverlay() {
  S = [];
  if (model) {
    if (origin.lengthSq() > 0) {
      const L = model.diag * 0.06;
      for (const [k, c] of [['x', 'ax-x'], ['y', 'ax-y'], ['z', 'ax-z']]) sLine(origin, origin.clone().addScaledVector(AXES[k], L), c);
      sDot(origin, 4);
      sText(origin, 'origin', 'dim', 0, 18);
    }
    drawGizmo();
    drawRuler();
    drawDims();
    for (const m of measurements) {
      if (m.id === selected) continue;
      S.push('<g>');
      drawMeasurement(m);
      S.push('</g>');
    }
    const sel = measurements.find((m) => m.id === selected);
    if (sel) {
      S.push('<g class="sel">');
      drawMeasurement(sel);
      S.push('</g>');
    }
    if (tool) {
      S.push('<g class="live">');
      const hp = hover?.point;
      if (POINT_TOOLS.has(tool)) {
        const pts = hp ? [...pending, hp] : pending;
        if (tool === 'distance' && pts.length === 2) {
          const c = constrain(pts[0], pts[1]);
          drawDistance(c.a, c.b, fL(c.a.distanceTo(c.b)), !c.mode, c.guide);
        }
        else if (tool === 'angle' && pts.length === 3) drawAngle(pts[0], pts[1], pts[2], fDeg(THREE.MathUtils.radToDeg(pts[0].clone().sub(pts[1]).angleTo(pts[2].clone().sub(pts[1])))));
        else if (tool === 'angle' && pts.length === 2) sLine(pts[0], pts[1]);
        else if (tool === 'circle' && pts.length === 3) {
          const c = circleFrom3(A(pts[0]), A(pts[1]), A(pts[2]));
          if (c) drawCircle(V(c.center), V(c.normal), c.radius, pts, `⌀ ${fL(2 * c.radius)}`);
        }
        for (const p of pending) sDot(p);
      } else if (hoverFace && hover) {
        drawFaceMark(hoverFace.face, null);
        sText(hover.point, `${faceTitle(hoverFace.face)}  ${faceValue(hoverFace.face)}`, '', 0, -16);
      }
      if (boxDrag) {
        const x = Math.min(boxDrag.x0, boxDrag.x1), y = Math.min(boxDrag.y0, boxDrag.y1), w = Math.abs(boxDrag.x1 - boxDrag.x0), h = Math.abs(boxDrag.y1 - boxDrag.y0);
        S.push(`<rect class="halo" x="${x}" y="${y}" width="${w}" height="${h}"/><rect class="ln dash" x="${x}" y="${y}" width="${w}" height="${h}"/>`);
        const o = openingFromDrag(boxDrag);
        if (o) S.push(`<text x="${x + w / 2}" y="${y - 8}" text-anchor="middle">${esc(openingText(o).size)}</text>`);
      }
      if (hp && tool !== 'face' && tool !== 'gap' && tool !== 'opening') {
        const p = project(hp);
        const x = p.x.toFixed(1), y = p.y.toFixed(1);
        const shape = hover.kind === 'corner' ? `<rect x="${(p.x - 6).toFixed(1)}" y="${(p.y - 6).toFixed(1)}" width="12" height="12"`
          : hover.kind === 'edge' ? `<path d="M${x},${(p.y - 8).toFixed(1)}l8,8l-8,8l-8,-8z"`
          : `<circle cx="${x}" cy="${y}" r="5"`;
        S.push(`${shape} class="snap-halo"/>${shape} class="snap"/>`);
      }
      S.push('</g>');
    }
  }
  overlay.innerHTML = S.join('');
}

// ------------------------------------------------------------------- loading
let toastTimer = 0;
function toast(msg, ok = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = ok ? 'ok' : '';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4500);
}
function busy(text) {
  $('#busy').hidden = !text;
  if (text) $('#busy-text').textContent = text;
}

let cadWorker = null;
let cadSeq = 0;
function cadImport(kind, buffer) {
  cadWorker ??= new Worker(new URL('./cad-worker.js', import.meta.url));
  const id = ++cadSeq;
  return new Promise((resolve, reject) => {
    const onMsg = (e) => {
      if (e.data.id !== id) return;
      cadWorker.removeEventListener('message', onMsg);
      e.data.error ? reject(new Error(e.data.error)) : resolve(e.data);
    };
    cadWorker.addEventListener('message', onMsg);
    cadWorker.addEventListener('error', (e) => reject(new Error(e.message || 'CAD import failed')), { once: true });
    cadWorker.postMessage({ id, kind, buffer }, [buffer]);
  });
}

let loadSeq = 0;
async function loadBuffer(name, buffer) {
  const my = ++loadSeq;
  const ext = name.toLowerCase().split('.').pop();
  const bytes = buffer.byteLength;
  if (isImageName(name)) {
    try {
      await openImage(name, buffer);
      return true;
    } catch (e) {
      toast(e?.heic ? `Could not open ${name}: ${e.message}` : `Could not open ${name}: this picture format is not readable`);
      return false;
    } finally {
      busy(false);
    }
  }
  try {
    busy(`Reading ${name}…`);
    await sleep(20);
    let data;
    if (ext === 'stl') {
      const g = new STLLoader().parse(buffer);
      data = { positions: g.attributes.position.array, normals: g.attributes.normal?.array ?? null, index: g.index?.array ?? null };
    } else if (CAD_EXT[ext]) {
      busy(`Building surfaces from ${name}…`);
      data = await cadImport(CAD_EXT[ext], buffer);
    } else throw new Error(`.${ext} files are not supported. Use STL, STEP, IGES, BREP, or a picture (PNG, JPG).`);
    if (my !== loadSeq) return false;
    if (!data.positions || data.positions.length < 9) throw new Error('This file contains no geometry');
    busy('Analysing geometry…');
    await sleep(20);
    setMode('3d');
    setModel({ ...data, name, kind: ext.toUpperCase(), bytes });
    restoreSession();
    showBriefIfUsed();
    updateHint();
    return true;
  } catch (e) {
    console.error(e);
    if (my === loadSeq) toast(`Could not open ${name}: ${e.message}`);
    return false;
  } finally {
    if (my === loadSeq) busy(false);
  }
}

let currentPath = null;
async function loadPath(p, inJob = false) {
  const name = p.split(/[\\/]/).pop();
  busy(`Reading ${name}…`);
  try {
    const r = await fetch(`api/file?path=${encodeURIComponent(p)}`);
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
    const ok = await loadBuffer(name, await r.arrayBuffer());
    if (ok) {
      currentPath = p;
      if (!inJob) history.replaceState(null, '', `?file=${encodeURIComponent(p)}`); // a model opened from a job keeps the job's address
      markCurrent();
    }
    return ok;
  } catch (e) {
    busy(false);
    toast(`Could not open ${name}: ${e.message}`);
    return false;
  }
}

// -------------------------------------------------------------- file browser
let cwd = null;
const fmtSize = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} kB`);
function markCurrent() {
  for (const li of $$('#files li.file')) li.classList.toggle('current', li.dataset.path === currentPath);
}
async function browse(dir) {
  let j;
  try {
    const r = await fetch(`api/list?dir=${encodeURIComponent(dir || '')}`);
    j = await r.json();
    if (!r.ok) throw new Error(j.error);
  } catch (e) {
    toast(e.message || 'Could not list that folder');
    return false;
  }
  cwd = j;
  try {
    localStorage.setItem('caliper.dir', j.dir);
  } catch {}
  const sep = j.dir.includes('\\') ? '\\' : '/';
  const parts = j.dir.split(sep).filter(Boolean);
  let acc = sep === '/' ? '' : null;
  // a folder picked in the online version is the top: there is nothing above it to go to
  $('#crumbs').innerHTML = (sep === '/' && !mounted() ? `<a data-dir="/">/</a>` : '') + parts.map((s) => {
    acc = acc === null ? s : `${acc}${sep}${s}`;
    return `<a data-dir="${esc(acc)}">${esc(s)}</a>`;
  }).join(` ${sep === '/' ? '/' : '\\'} `);
  const join = (n) => (j.dir.endsWith(sep) ? j.dir + n : j.dir + sep + n);
  const rows = [];
  if (j.parent) rows.push(`<li class="dir" data-dir="${esc(j.parent)}"><span class="nm">..</span></li>`);
  for (const e of j.entries) {
    rows.push(e.type === 'dir'
      ? `<li class="dir" data-dir="${esc(join(e.name))}"><span class="nm">${esc(e.name)}</span></li>`
      : `<li class="file" data-path="${esc(join(e.name))}" title="${esc(e.name)}"><span class="nm">${esc(e.name)}</span><span class="sz">${fmtSize(e.size)}</span></li>`);
  }
  if (!j.entries.some((e) => e.type === 'file')) rows.push('<li class="note">No models or pictures in this folder.</li>');
  $('#files').innerHTML = rows.join('');
  markCurrent();
  offerJob(j.dir);
  return true;
}

// ------------------------------------------------------------------ UI wiring
$('#tools').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tool]');
  if (b) setTool(b.dataset.tool);
});
for (const b of $$('button[data-view]')) b.addEventListener('click', () => setView(b.dataset.view));
$('#more-views').addEventListener('change', (e) => {
  if (e.target.value) setView(e.target.value);
  e.target.value = '';
});
$('#fit').addEventListener('click', () => setView(null));
const toggles = {
  '#t-ortho': () => setOrtho(camera !== ortho),
  '#t-edges': () => { display.edges = !display.edges; $('#t-edges').classList.toggle('on', display.edges); applyDisplay(); },
  '#t-wire': () => { display.wire = !display.wire; $('#t-wire').classList.toggle('on', display.wire); applyDisplay(); },
  '#t-xray': () => { display.xray = !display.xray; $('#t-xray').classList.toggle('on', display.xray); applyDisplay(); },
  '#t-snap': () => { settings.snap = !settings.snap; $('#t-snap').classList.toggle('on', settings.snap); },
  '#t-rgrid': () => { ruler.on = !ruler.on; $('#t-rgrid').classList.toggle('on', ruler.on); if (!ruler.on) renderInfo(); invalidate(); },
  '#t-dims': () => { dims.on = !dims.on; $('#t-dims').classList.toggle('on', dims.on); invalidate(); },
};
$('#grid-step').addEventListener('change', (e) => {
  ruler.step = Number(e.target.value);
  if (!ruler.on) toggles['#t-rgrid']();
  invalidate();
});
$('#align').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-align]');
  if (!b) return;
  align.mode = b.dataset.align;
  align.dir = null;
  for (const x of $$('#align button')) x.classList.toggle('on', x === b);
  setPending([]);
  if (mouse) refreshHover();
  invalidate();
});
window.addEventListener('caliper-mode', () => { updateHint(); invalidate(); });
for (const [sel, fn] of Object.entries(toggles)) $(sel).addEventListener('click', fn);

// Files chosen, dropped or read from a chosen folder: one opens straight away, several become a list to click through.
// They stay in this browser tab; nothing is uploaded.
const OPENABLE = /\.(stl|step|stp|iges|igs|brep|png|jpe?g|webp|gif|bmp|heic|heif)$/i;
let picked = [], pickedAt = -1;
function showPicked() {
  const box = $('#picked-box');
  box.hidden = picked.length < 2;
  $('#picked-n').textContent = picked.length;
  $('#picked').innerHTML = picked.map((f, i) => `<li class="file${i === pickedAt ? ' current' : ''}" data-i="${i}" title="${esc(f.webkitRelativePath || f.name)}"><span class="nm">${esc(f.name)}</span><span class="sz">${fmtSize(f.size)}</span></li>`).join('');
}
async function openPicked(i) {
  const f = picked[i];
  if (!f) return;
  if (await loadBuffer(f.name, await f.arrayBuffer())) {
    pickedAt = i;
    currentPath = null;
    history.replaceState(null, '', location.pathname);
    markCurrent();
    showPicked();
  }
}
async function takeFiles(list) {
  const all = [...list], files = all.filter((f) => OPENABLE.test(f.name) && !f.name.startsWith('.'));
  if (!files.length) { if (all.length) toast(all.length === 1 ? `${all[0].name} is not a model or picture this app opens` : 'No models or pictures among those files'); return; }
  files.sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name, undefined, { numeric: true }));
  picked = files;
  pickedAt = -1;
  showPicked();
  await openPicked(0);
}
/** Everything dropped: files, and the files inside dropped folders. */
async function droppedFiles(dt) {
  const entries = [...(dt.items || [])].map((it) => it.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.some((en) => en.isDirectory)) return [...(dt.files || [])];
  const out = [];
  const walk = async (en) => {
    if (en.isFile) out.push(await new Promise((ok, no) => en.file(ok, no)));
    else if (en.isDirectory) {
      const rd = en.createReader();
      for (;;) {
        const part = await new Promise((ok, no) => rd.readEntries(ok, no));
        if (!part.length) break;
        for (const c of part) await walk(c);
      }
    }
  };
  for (const en of entries) await walk(en).catch(() => {});
  return out;
}
$('#open-btn').addEventListener('click', () => $('#file-input').click());
// Online, Chrome and Edge can be given a folder to read and save into: it then works like a folder of the local app,
// jobs included. Other browsers get the files of the folder as a list to look through.
$('#folder-btn').addEventListener('click', async () => {
  if (!window.showDirectoryPicker) return $('#folder-input').click();
  let handle;
  try { handle = await window.showDirectoryPicker({ mode: 'readwrite' }); } catch (e) { if (e?.name !== 'AbortError') $('#folder-input').click(); return; }
  picked = []; pickedAt = -1; showPicked();
  document.body.classList.add('webfs');
  if (!(await browse(mount(handle)))) document.body.classList.remove('webfs');
});
for (const id of ['#file-input', '#folder-input']) $(id).addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  await takeFiles(files);
});
$('#picked').addEventListener('click', (e) => { const li = e.target.closest('li[data-i]'); if (li) openPicked(+li.dataset.i); });
$('#picked-clear').addEventListener('click', () => { picked = []; pickedAt = -1; showPicked(); });
$('#path-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const v = $('#path-input').value.trim().replace(/^["']|["']$/g, '');
  if (!v) return;
  let ok;
  if (/\.(stl|step|stp|iges|igs|brep|png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(v)) {
    ok = await loadPath(v);
    if (ok) browse(v.replace(/[\\/][^\\/]*$/, '') || '/');
  } else ok = await browse(v);
  if (ok) {
    $('#path-input').value = '';
    $('#path-input').blur(); // give the keyboard shortcuts back to the viewer
  }
});
$('#crumbs').addEventListener('click', (e) => {
  const a = e.target.closest('a[data-dir]');
  if (a) browse(a.dataset.dir);
});
$('#files').addEventListener('click', (e) => {
  const li = e.target.closest('li');
  if (!li) return;
  if (li.dataset.dir) browse(li.dataset.dir);
  else if (li.dataset.path) loadPath(li.dataset.path);
});

$('#mlist').addEventListener('input', (e) => {
  const li = e.target.closest('li');
  const m = li && measurements.find((x) => x.id === Number(li.dataset.id));
  if (!m || !e.target.classList.contains('nm')) return;
  m.name = e.target.value;
  saveSession();
  invalidate(); // not renderList: that would drop the cursor out of the box
});
$('#mlist').addEventListener('click', (e) => {
  const li = e.target.closest('li');
  if (!li || e.target.classList.contains('nm')) return;
  const id = Number(li.dataset.id);
  if (e.target.closest('.del')) return removeMeasurement(id);
  selected = selected === id ? null : id;
  renderList();
  invalidate();
});
$('#clear-all').addEventListener('click', clearMeasurements);
$('#copy-all').addEventListener('click', async () => {
  if (!measurements.length) return toast('Nothing to copy yet');
  const text = measurements.map((m, i) => {
    const d = describe(m);
    return `${i + 1}\t${m.name || ''}\t${d.kind}\t${d.val}\t${d.sub.replace(/\s*\n\s*/g, '; ').replace(/ {2,}/g, ' ')}`;
  }).join('\n');
  try {
    await navigator.clipboard.writeText(text);
    toast('Measurements copied', true);
  } catch {
    toast('The browser blocked clipboard access');
  }
});

$('#clip-on').addEventListener('change', (e) => { clip.on = e.target.checked; applyClip(); });
$('#clip-flip').addEventListener('change', (e) => { clip.flip = e.target.checked; applyClip(); });
$('#clip-pos').addEventListener('input', (e) => {
  clip.t = e.target.value / 1000;
  if (!clip.on) { clip.on = true; $('#clip-on').checked = true; }
  applyClip();
});
$('#clip-axis').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  clip.axis = Number(b.dataset.axis);
  for (const x of $$('#clip-axis button')) x.classList.toggle('on', x === b);
  applyClip();
});

function unitsChanged() {
  settings.model = $('#unit-model').value;
  settings.show = $('#unit-show').value;
  settings.prec = Number($('#unit-prec').value);
  renderInfo();
  renderList();
  applyClip();
  saveSession();
}
for (const id of ['#unit-model', '#unit-show', '#unit-prec']) $(id).addEventListener('change', unitsChanged);

// pointer: a press that does not move is a pick, anything else is camera navigation
let down = null;
canvas.addEventListener('pointerdown', (e) => {
  const r0 = canvas.getBoundingClientRect();
  down = { x: e.clientX, y: e.clientY, button: e.button, local: { x: e.clientX - r0.left, y: e.clientY - r0.top } };
});
canvas.addEventListener('pointermove', (e) => {
  const r = canvas.getBoundingClientRect();
  mouse = { x: e.clientX - r.left, y: e.clientY - r.top };
  if (e.buttons === 0) refreshHover();
  else if (tool === 'opening' && down && down.button === 0 && model) {
    const d0 = down.local;
    boxDrag = { x0: d0.x, y0: d0.y, x1: mouse.x, y1: mouse.y };
    invalidate();
  }
});
canvas.addEventListener('pointerup', (e) => {
  if (!down) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
  const button = down.button;
  down = null;
  if (tool === 'opening') {
    const d = boxDrag;
    boxDrag = null;
    if (!d || Math.abs(d.x1 - d.x0) < 5 || Math.abs(d.y1 - d.y0) < 5) {
      if (button === 0) toast('Drag a box around the opening');
    } else {
      const o = openingFromDrag(d);
      if (o) addMeasurement(o);
      else toast('Look straight at a side first: use Front, Right or Top (the tool sets this up when you start it)');
    }
    return invalidate();
  }
  if (moved > 4 || button !== 0) return;
  const r = canvas.getBoundingClientRect();
  mouse = { x: e.clientX - r.left, y: e.clientY - r.top };
  refreshHover();
  onPick();
});
canvas.addEventListener('pointerleave', () => {
  mouse = null;
  hover = null;
  setHoverFace(null);
  $('#st-pos').textContent = '';
  $('#st-snap').textContent = '';
  invalidate();
});
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
controls.addEventListener('end', () => mouse && refreshHover());

window.addEventListener('keydown', (e) => {
  if (is2D() || document.querySelector('dialog[open]') || e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.target.isContentEditable) return;
  const k = e.key.toLowerCase();
  const tools = { d: 'distance', a: 'angle', c: 'circle', f: 'face', g: 'gap', t: 'thick', n: 'origin', m: 'opening' };
  const views = { 0: 'iso', 1: 'front', 3: 'right', 7: 'top' };
  if (tools[k]) setTool(tools[k]);
  else if (views[k]) setView(views[k]);
  else if (k === 'z') setView(null);
  else if (k === 'o') toggles['#t-ortho']();
  else if (k === 'e') toggles['#t-edges']();
  else if (k === 'w') toggles['#t-wire']();
  else if (k === 'x') toggles['#t-xray']();
  else if (k === 's') toggles['#t-snap']();
  else if (k === 'r') toggles['#t-rgrid']();
  else if (k === 'b') toggles['#t-dims']();
  else if (k === 'escape') {
    if (pending.length) setPending([]);
    else if (tool) setTool(tool);
    else if (selected) { selected = null; renderList(); }
    invalidate();
  } else if ((k === 'delete' || k === 'backspace') && selected) removeMeasurement(selected);
  else return;
  e.preventDefault();
});

// drag and drop
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; viewport.classList.add('dragover'); });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; viewport.classList.remove('dragover'); } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  viewport.classList.remove('dragover');
  if (e.dataTransfer) await takeFiles(await droppedFiles(e.dataTransfer));
});

// ------------------------------------------------- hand-off: holes, brief, saved work
const isHole = (m) => m.type === 'face' && m.face.type === 'cylinder' && !m.face.convex && m.face.sweep >= 359;

/** Scan the whole part and add every round hole as a measurement. */
async function findHoles() {
  if (!model) return toast('Open a model first');
  const topo = model.topo;
  busy('Looking for holes…');
  await sleep(30);
  const seen = new Uint8Array(topo.nt);
  for (const m of measurements) if (m.type === 'face') for (const t of m.face.tris) seen[t] = 2;
  const found = [];
  let last = performance.now();
  for (let t = 0; t < topo.nt; t++) {
    if (seen[t]) continue;
    const f = pickFace(topo, t);
    seen[t] = 1;
    if (!f) continue;
    for (const k of f.tris) seen[k] = 1;
    if (f.type === 'cylinder' && !f.convex && f.sweep >= 359) found.push(f);
    if (performance.now() - last > 120) {
      busy(`Looking for holes… ${Math.round((t / topo.nt) * 100)} %`);
      await sleep(0);
      last = performance.now();
    }
  }
  busy(false);
  // Group by diameter and direction: a board has a handful of mounting holes and many tiny ones.
  const groups = new Map();
  for (const f of found) {
    const dir = axisName(f.axis);
    const key = `${(2 * f.radius).toFixed(2)}|${dir}`;
    if (!groups.has(key)) groups.set(key, { d: 2 * f.radius, dir, faces: [] });
    groups.get(key).faces.push(f);
  }
  holeGroups = [...groups.values()].sort((a, b) => b.d - a.d);
  for (const g of holeGroups) g.faces.sort((a, b) => a.center[0] - b.center[0] || a.center[1] - b.center[1]);
  renderHoleGroups();
  if (!found.length) toast('No round holes found. Coarse or non-round holes need the Circle tool.');
}
let holeGroups = [];
function renderHoleGroups() {
  const out = $('#holes-out');
  if (!holeGroups.length) return (out.innerHTML = '');
  const shown = holeGroups.slice(0, 40);
  out.innerHTML = `<p class="muted">Add only the sizes you need (mounting holes are usually the few larger ones).</p>` + shown.map((g, i) =>
    `<div class="hg"><span><b>⌀ ${fL(g.d)}</b> × ${g.faces.length} <span class="muted">${g.dir}</span></span><button data-hg="${i}" ${g.added ? 'disabled' : ''}>${g.added ? 'Added' : 'Add'}</button></div>`).join('') +
    (holeGroups.length > shown.length ? `<p class="muted">${holeGroups.length - shown.length} more sizes not shown.</p>` : '');
}
$('#holes-out').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-hg]');
  if (!b) return;
  const g = holeGroups[Number(b.dataset.hg)];
  g.added = true;
  g.faces.slice(0, 100).forEach((f, i) => measurements.push({ id: ++seq, type: 'face', face: f, name: `${g.faces.length > 1 ? `hole ${i + 1} of ${Math.min(100, g.faces.length)}` : 'hole'}`, meshes: [faceMesh(f, AMBER, 0.3)] }));
  renderHoleGroups();
  renderList();
  saveSession();
  invalidate();
});

function axisName(a) {
  for (const [i, n] of ['X', 'Y', 'Z'].entries()) if (Math.abs(a[i]) > 0.999) return `along ${n}`;
  return `direction ${a.map((x) => x.toFixed(3)).join(', ')}`;
}
function brief3d() {
  const s = model.topo.stats, z = model.size, lo = model.box.min.clone().sub(origin), hi = model.box.max.clone().sub(origin);
  const custom = origin.lengthSq() > 0;
  const L = [`# Part brief: ${model.name}`, '',
    `All lengths are in ${settings.show}. Positions are X, Y, Z ${custom ? 'measured from an origin I picked on the part' : "in the file's own coordinates"}; Z is up.`, '',
    '## Overall size',
    `- X ${fL(z.x)}, Y ${fL(z.y)}, Z ${fL(z.z)}`,
    `- The part spans X ${fN(lo.x)} to ${fN(hi.x)}, Y ${fN(lo.y)} to ${fN(hi.y)}, Z ${fN(lo.z)} to ${fN(hi.z)}`,
    `- Surface ${fA(s.area)}, volume ${s.openEdges ? 'about ' : ''}${fVol(s.volume)}`, ''];
  const holes = measurements.filter(isHole), openings = measurements.filter((m) => m.type === 'opening');
  const rest = measurements.filter((m) => !isHole(m) && m.type !== 'opening');
  L.push('## How to read positions', '- Sides: front is the −Y side, back +Y, left −X, right +X, bottom −Z, top +Z.', '');
  if (openings.length) {
    L.push('## Openings needed (ports and connectors)', '', '| # | Name | Side of the part | Size | Size is | Extent (from the origin) |', '|---|---|---|---|---|---|');
    openings.forEach((m, i) => {
      const t = openingText(m);
      L.push(`| ${i + 1} | ${m.name || ''} | ${m.side} | ${t.size} | ${t.axes} | ${t.ranges} |`);
    });
    L.push('', 'Each opening is the outline of the connector as seen from that side; add clearance around it.', '');
  }
  if (holes.length) {
    L.push('## Holes', '', '| # | Name | Diameter | Depth | Centre (X, Y, Z) | Axis |', '|---|---|---|---|---|---|');
    holes.forEach((m, i) => L.push(`| ${i + 1} | ${m.name || ''} | ${fL(2 * m.face.radius)} | ${fL(m.face.length)} | ${rel(V(m.face.center))} | ${axisName(m.face.axis)} |`));
    L.push('');
  }
  if (rest.length) {
    L.push('## Measurements', '', '| # | Name | What | Value | Details | Where (X, Y, Z) |', '|---|---|---|---|---|---|');
    rest.forEach((m, i) => {
      const d = describe(m);
      let where = '';
      if (m.type === 'distance' || m.type === 'thick') where = `from ${rel(m.a)} to ${rel(m.b)}`;
      else if (m.type === 'angle') where = `corner at ${rel(m.b)}`;
      else if (m.type === 'circle') where = `centre ${rel(m.center)}`;
      else if (m.type === 'face') where = `centre ${rel(V(m.face.center))}${m.face.type === 'plane' ? `, facing ${m.face.normal.map((x) => x.toFixed(2)).join(', ')}` : `, axis ${axisName(m.face.axis)}`}`;
      else if (m.type === 'gap') where = `between ${rel(V(m.faces[0].center))} and ${rel(V(m.faces[1].center))}`;
      L.push(`| ${i + 1} | ${m.name || ''} | ${d.kind} | ${d.val} | ${d.sub.replace(/\s*\n\s*/g, '; ').replace(/ {2,}/g, ' ').replace(/\|/g, '/')} | ${where} |`);
    });
    L.push('');
  }
  const notes = $('#notes3d').value.trim();
  if (notes) L.push('## Requirements and notes', notes, '');
  L.push('## Attachments', '- The 6-view picture saved from this tool (“Save 6 views”), and the model file itself if the AI can read it.');
  return L.join('\n');
}

/** The current view, with every dimension drawn on it, as a PNG. */
async function saveViewPNG() {
  if (!model) return toast('Open a model first');
  const c = await snapshot();
  c.toBlob((b) => download(b, `${model.name.replace(/\.[^.]+$/, '')}-view.png`), 'image/png');
}

/** Top, front, right, back, left, bottom and an angled view on one sheet, each with the size box. */
async function saveViewSheet() {
  if (!model) return toast('Open a model first');
  busy('Drawing the views…');
  const st = { cam: camera, pp: persp.position.clone(), op: ortho.position.clone(), t: controls.target.clone(), h: orthoHalfH, z: ortho.zoom, dims: dims.on, tool, sel: selected };
  if (tool) setTool(tool);
  selected = null;
  dims.on = true;
  const views = [['top', 'TOP (looking down)'], ['front', 'FRONT (−Y side)'], ['right', 'RIGHT (+X side)'], ['bottom', 'BOTTOM (looking up)'], ['back', 'BACK (+Y side)'], ['left', 'LEFT (−X side)']];
  const tw = Math.min(canvas.width, 1100), th = Math.round((tw * canvas.height) / canvas.width);
  const sheet = document.createElement('canvas');
  sheet.width = tw * 3;
  sheet.height = th * 2;
  const x = sheet.getContext('2d');
  setOrtho(true);
  for (const [i, [name, title]] of views.entries()) {
    setView(name);
    const tile = await snapshot();
    const ox = (i % 3) * tw, oy = Math.floor(i / 3) * th;
    x.drawImage(tile, ox, oy, tw, th);
    x.strokeStyle = '#2b323d';
    x.strokeRect(ox + 0.5, oy + 0.5, tw - 1, th - 1);
    x.font = `600 ${Math.round(tw / 45)}px -apple-system, "Segoe UI", sans-serif`;
    x.fillStyle = '#ffb224';
    x.fillText(title, ox + 16, oy + 12 + tw / 45);
  }
  // put the view back as it was
  persp.position.copy(st.pp);
  ortho.position.copy(st.op);
  controls.target.copy(st.t);
  orthoHalfH = st.h;
  ortho.zoom = st.z;
  updateOrtho();
  camera = st.cam;
  controls.object = st.cam;
  $('#t-ortho').classList.toggle('on', st.cam === ortho);
  controls.update();
  camera.updateMatrixWorld();
  dims.on = st.dims;
  selected = st.sel;
  if (st.tool) setTool(st.tool);
  renderList();
  invalidate();
  busy(false);
  sheet.toBlob((b) => download(b, `${model.name.replace(/\.[^.]+$/, '')}-6-views.png`), 'image/png');
}

async function snapshot() {
  render();
  const c = document.createElement('canvas');
  c.width = canvas.width;
  c.height = canvas.height;
  const x = c.getContext('2d');
  x.fillStyle = '#171b22';
  x.fillRect(0, 0, c.width, c.height);
  x.drawImage(canvas, 0, 0);
  try {
    const css = await (await fetch('style.css')).text();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" id="overlay" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><style><![CDATA[${css}]]></style>${S.join('')}</svg>`;
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    const img = new Image();
    img.src = url;
    await img.decode();
    x.drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url);
  } catch (e) {
    console.error(e);
    toast('Saved the view, but the dimension labels could not be drawn onto it');
  }
  return c;
}

// Saved work: measurements, names, notes and origin are kept per file in this browser.
let suspendSave = false;
const sessionKey = () => `caliper.s3.${model.name}.${model.bytes}.${model.topo.nt}`;
const arr = (v) => v.toArray();
function saveSession() {
  if (!model || suspendSave) return;
  const items = measurements.map((m) => {
    const o = { type: m.type, name: m.name || '' };
    if (m.type === 'distance') Object.assign(o, { a: arr(m.a), b: arr(m.b), mode: m.mode, guide: m.guide && m.guide.map(arr) });
    else if (m.type === 'angle') Object.assign(o, { a: arr(m.a), b: arr(m.b), c: arr(m.c) });
    else if (m.type === 'circle') Object.assign(o, { pts: m.pts.map(arr) });
    else if (m.type === 'face') o.seed = m.face.tris[0];
    else if (m.type === 'gap') o.seeds = m.faces.map((f) => f.tris[0]);
    else if (m.type === 'thick') Object.assign(o, { a: arr(m.a), b: arr(m.b) });
    else if (m.type === 'opening') Object.assign(o, { a: arr(m.a), b: arr(m.b), ax: m.ax, side: m.side });
    return o;
  });
  try {
    localStorage.setItem(sessionKey(), JSON.stringify({ items, notes: $('#notes3d').value, origin: arr(origin), units: { model: settings.model, show: settings.show, prec: settings.prec } }));
  } catch {}
}
function restoreSession() {
  origin.set(0, 0, 0);
  holeGroups = [];
  renderHoleGroups();
  $('#notes3d').value = '';
  let d = null;
  try {
    d = JSON.parse(localStorage.getItem(sessionKey()));
  } catch {}
  if (d) {
    const topo = model.topo;
    const face = (seed) => (Number.isInteger(seed) && seed >= 0 && seed < topo.nt ? pickFace(topo, seed) : null);
    for (const o of d.items || []) {
      let m = null;
      if (o.type === 'distance') m = { type: o.type, a: V(o.a), b: V(o.b), mode: o.mode || undefined, guide: o.guide ? o.guide.map(V) : undefined };
      else if (o.type === 'angle') m = { type: o.type, a: V(o.a), b: V(o.b), c: V(o.c) };
      else if (o.type === 'thick') m = { type: o.type, a: V(o.a), b: V(o.b) };
      else if (o.type === 'opening') m = { type: o.type, a: V(o.a), b: V(o.b), ax: o.ax, side: o.side };
      else if (o.type === 'circle') {
        const c = circleFrom3(o.pts[0], o.pts[1], o.pts[2]);
        if (c) m = { type: o.type, pts: o.pts.map(V), center: V(c.center), normal: V(c.normal), radius: c.radius };
      } else if (o.type === 'face') {
        const f = face(o.seed);
        if (f) m = { type: o.type, face: f, meshes: [faceMesh(f, AMBER, 0.3)] };
      } else if (o.type === 'gap') {
        const f = o.seeds.map(face);
        if (f[0] && f[1]) m = { type: o.type, faces: f, rel: relateFaces(f[0], f[1]), meshes: f.map((x) => faceMesh(x, AMBER, 0.3)) };
      }
      if (!m) continue;
      m.id = ++seq;
      m.name = o.name || '';
      measurements.push(m);
    }
    if (d.origin) origin.fromArray(d.origin);
    $('#notes3d').value = d.notes || '';
    if (d.units && !$('#unit-model').disabled) settings.model = d.units.model;
    if (d.units) Object.assign(settings, { show: d.units.show, prec: d.units.prec });
    $('#unit-model').value = settings.model;
    $('#unit-show').value = settings.show;
    $('#unit-prec').value = String(settings.prec);
    renderInfo();
    if (measurements.length) toast('Picked up where you left off on this part', true);
  }
  suspendSave = false;
  renderList();
  invalidate();
}

$('#find-holes').addEventListener('click', findHoles);
$('#origin-min').addEventListener('click', () => {
  if (!model) return toast('Open a model first');
  origin.copy(model.box.min);
  renderList();
  saveSession();
  invalidate();
  toast('Origin set to the lowest left-front corner of the part', true);
});
$('#steps').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tool]');
  if (b) setTool(b.dataset.tool);
});
$('#view-sheet').addEventListener('click', saveViewSheet);
$('#origin-reset').addEventListener('click', () => { origin.set(0, 0, 0); renderList(); saveSession(); invalidate(); });
$('#view-png').addEventListener('click', saveViewPNG);
$('#notes3d').addEventListener('input', saveSession);
$('#brief3d').addEventListener('click', () => {
  if (!model) return toast('Open a model first');
  showBrief(brief3d(), `${model.name.replace(/\.[^.]+$/, '')}-brief.md`, saveViewSheet);
});

// The extras of the right-hand panel stay folded until wanted; which ones are open is kept.
let folds = {};
try { folds = JSON.parse(localStorage.getItem('caliper-right')) || {}; } catch { /* first run */ }
for (const sec of $$('#right section.fold')) {
  sec.classList.toggle('shut', !folds[sec.dataset.fold]);
  sec.querySelector('h2').addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    folds[sec.dataset.fold] = sec.classList.toggle('shut') === false;
    try { localStorage.setItem('caliper-right', JSON.stringify(folds)); } catch { /* not kept */ }
  });
}
/** Work already done for the brief (holes found, notes written) is shown, not hidden behind a fold. */
function showBriefIfUsed() { if (holeGroups.length || $('#notes3d').value.trim()) $('#steps').classList.remove('shut'); }

// ---------------------------------------------------------------------- boot
resize();
$('#sample-btn').addEventListener('click', async () => {
  try {
    const r = await fetch('samples/plate-with-hole.stl');
    if (!r.ok) throw new Error('not found');
    if (await loadBuffer('plate-with-hole.stl', await r.arrayBuffer())) {
      currentPath = null;
      markCurrent();
    }
  } catch {
    toast('The sample part could not be loaded');
  }
});

const ready = (async () => {
  // Hosted as plain web pages there is no local server, so no folder list or path box.
  let local = false, cfg = {};
  try {
    const r = await fetch('api/config');
    local = r.ok && (r.headers.get('content-type') || '').includes('json');
    if (local) cfg = await r.json();
  } catch {}
  document.body.classList.toggle('hosted', !local);
  document.body.classList.toggle('no-fs', !window.showDirectoryPicker); // a job online needs a browser that can be given a folder
  if (!local) return;
  const file = new URLSearchParams(location.search).get('file');
  const jobDir = new URLSearchParams(location.search).get('job');
  let dir = '';
  if (jobDir) dir = jobDir;
  else if (file) dir = file.replace(/[\\/][^\\/]*$/, '') || '/';
  else {
    try {
      // A folder named when the server was started wins the first time; after that, the last folder browsed.
      const fresh = cfg.given && localStorage.getItem('caliper.started') !== String(cfg.started);
      dir = fresh ? cfg.startDir : localStorage.getItem('caliper.dir') || '';
      localStorage.setItem('caliper.started', String(cfg.started));
    } catch {}
  }
  if (!(await browse(dir)) && dir) await browse('');
  if (jobDir) await openJob(jobDir);
  else if (file) await loadPath(file);
})();

// Handle for the console and automated checks.
// A model made in the job's Chat opens here, in the 3D view of the same page; the job stays open behind it.
document.addEventListener('caliper-open-model', (e) => loadPath(e.detail.path, true));
$('#job-back').addEventListener('click', () => setMode('2d'));
window.caliper = {
  ready, loadPath, setTool, setView, setOrtho, pickAt, measurements, settings,
  job: jobApi, describe, pickFace, findHoles, saveViewSheet, get holeGroups() { return holeGroups; }, brief3d, origin, project: (p) => project(V(p)), image: imageApi, align,
  get model() { return model; },
  get camera() { return camera; },
  controls,
};
