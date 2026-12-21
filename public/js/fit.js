// How parts fit together: do two parts collide, how much room is between them, and what a flat cut through them looks like.
// No drawing here, so the same code checks a layout in the browser and a freshly built part in Node.
//
// A "body" is one part's triangles with a search tree. A "pose" says where the part sits in the layout:
// { pos: [x, y, z] in mm, rot: [rx, ry, rz] in degrees }, meaning the same as OpenSCAD's
// translate(pos) rotate(rot): turn about X, then Y, then Z, then move.
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';

/** Parts that sink into each other by less than this (mm) are resting on each other, not colliding. */
export const TOUCH = 0.02;
const MAX_POINTS = 20000, MAX_PAIRS = 4000;
const DEG = Math.PI / 180;

export function poseMatrix(pose = {}) {
  const [x, y, z] = pose.pos || [0, 0, 0], [rx, ry, rz] = pose.rot || [0, 0, 0];
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx * DEG, ry * DEG, rz * DEG, 'ZYX')), new THREE.Vector3(1, 1, 1));
}

/** A body from a geometry that may already have its search tree (the viewer's), or from raw triangle positions. */
export function makeBody(src, index = null) {
  let geometry = src;
  if (!src.isBufferGeometry) {
    geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(src instanceof Float32Array ? src : new Float32Array(src), 3));
    if (index) geometry.setIndex(new THREE.BufferAttribute(index, 1));
  }
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  geometry.boundsTree ??= new MeshBVH(geometry, { indirect: true });
  return { geometry, bvh: geometry.boundsTree, corners: null };
}

/** Points to test on a part: every corner once and the middle of every triangle, thinned out evenly on very large parts. */
function cornersOf(body) {
  if (body.corners) return body.corners;
  const pos = body.geometry.attributes.position, idx = body.geometry.index, seen = new Set(), out = [];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), key = `${Math.round(x * 1e3)},${Math.round(y * 1e3)},${Math.round(z * 1e3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(new THREE.Vector3(x, y, z));
  }
  const v = new THREE.Vector3();
  for (let t = 0, nt = (idx ? idx.count : pos.count) / 3; t < nt; t++) {
    const c = new THREE.Vector3();
    for (let k = 0; k < 3; k++) c.add(v.fromBufferAttribute(pos, idx ? idx.getX(3 * t + k) : 3 * t + k));
    out.push(c.divideScalar(3));
  }
  const step = Math.ceil(out.length / MAX_POINTS);
  return (body.corners = step > 1 ? out.filter((_, i) => i % step === 0) : out);
}

// Is a point inside the material of a part? Count the walls a ray crosses on its way out: an odd number means inside.
// Three rays vote, so one that happens to graze an edge cannot decide it.
const RAYS = [new THREE.Vector3(0.571, 0.482, 0.665).normalize(), new THREE.Vector3(-0.324, 0.811, -0.487).normalize(), new THREE.Vector3(0.213, -0.642, 0.737).normalize()];
const ray = new THREE.Ray();
function inside(bvh, p) {
  let votes = 0;
  for (const d of RAYS) {
    ray.origin.copy(p);
    ray.direction.copy(d);
    const hits = bvh.raycast(ray, THREE.DoubleSide).map((h) => h.distance).sort((a, b) => a - b);
    let n = 0, last = -1;
    for (const h of hits) if (h - last > 1e-6) { n++; last = h; } // an edge shared by two triangles counts once
    votes += n & 1;
  }
  return votes >= 2;
}

/** How far part A reaches into the material of part B, looked at from A's side. */
function reach(A, B, aToB, best) {
  const box = B.geometry.boundingBox, p = new THREE.Vector3(), hit = {};
  const probe = (q) => {
    if (!box.containsPoint(q) || !inside(B.bvh, q)) return false;
    const d = B.bvh.closestPointToPoint(q, hit).distance;
    if (d > best.depth) { best.depth = d; best.at = q.clone(); }
    return true;
  };
  for (const c of cornersOf(A)) probe(p.copy(c).applyMatrix4(aToB));
  // Two bars crossed like a plus sign overlap without either having a corner inside the other. So also look next to
  // every line where the two surfaces cut through each other: just beside that line, A's surface is inside B.
  const line = new THREE.Line3(), mid = new THREE.Vector3(), dir = new THREE.Vector3(), side = new THREE.Vector3(), nA = new THREE.Vector3(), nB = new THREE.Vector3();
  let pairs = 0;
  B.bvh.bvhcast(A.bvh, aToB, {
    intersectsTriangles(tb, ta) {
      ta.getNormal(nA);
      tb.getNormal(nB);
      if (Math.abs(nA.dot(nB)) > 0.9999 || !tb.intersectsTriangle(ta, line, true)) return false; // faces lying flat on each other are contact
      line.delta(dir);
      if (dir.lengthSq() < 1e-12) return false;
      side.crossVectors(nA, dir.normalize());
      line.getCenter(mid);
      // walk away from the line across A's triangle, in growing steps, for as long as it stays inside B
      for (const s of [1, -1]) for (let d = 0.05; d < 100; d *= 2) {
        p.copy(mid).addScaledVector(side, s * d);
        if (!ta.containsPoint(p) || !probe(p)) break;
      }
      return ++pairs >= MAX_PAIRS;
    },
  });
}

/**
 * Do two parts collide? depth is how far one reaches into the other (mm); `at` is where, in layout coordinates.
 * Parts that only touch or rest on each other do not count.
 */
export function collide(A, mA, B, mB, tol = TOUCH) {
  const invA = mA.clone().invert(), invB = mB.clone().invert();
  const inB = { depth: 0, at: null }, inA = { depth: 0, at: null };
  reach(A, B, invB.clone().multiply(mA), inB);
  reach(B, A, invA.clone().multiply(mB), inA);
  const deep = inB.depth >= inA.depth ? inB : inA, at = deep.at && deep.at.applyMatrix4(deep === inB ? mB : mA);
  return { hit: deep.depth > tol, depth: deep.depth, at: at ? at.toArray() : null };
}

const triCount = (body) => (body.geometry.index ? body.geometry.index.count : body.geometry.attributes.position.count) / 3;
/**
 * The smallest distance between the surfaces of two parts (0 when they touch), and where it is.
 * Exact on ordinary parts. On very detailed ones it is measured from the corners and triangle middles of each part
 * to the other's surface (approx: true), which can read slightly large where two edges pass each other.
 */
export function clearance(A, mA, B, mB, exactUpTo = 20000) {
  const aToB = mB.clone().invert().multiply(mA);
  if (triCount(A) + triCount(B) <= exactUpTo) {
    const t = {}, r = B.bvh.closestPointToGeometry(A.geometry, aToB, t);
    return r ? { gap: r.distance, at: t.point.clone().applyMatrix4(mB).toArray() } : { gap: Infinity, at: null };
  }
  let gap = Infinity, at = null;
  const p = new THREE.Vector3(), hit = {};
  const scan = (from, to, m, back) => {
    for (const c of cornersOf(from)) {
      const r = to.bvh.closestPointToPoint(p.copy(c).applyMatrix4(m), hit, 0, gap);
      if (r && r.distance < gap) { gap = r.distance; at = r.point.clone().applyMatrix4(back).toArray(); }
    }
  };
  scan(A, B, aToB, mB);
  scan(B, A, aToB.clone().invert(), mA);
  return { gap, at, approx: true };
}

/**
 * Room around part A before it meets part B, looking straight along each layout axis:
 * { '-x', '+x', '-y', '+y', '-z', '+z' } in mm, or null where nothing of B is in that direction.
 * For a board in a box this is the gap to each wall, to the floor and to the lid.
 */
export function gaps(A, mA, B, mB) {
  const aToB = mB.clone().invert().multiply(mA), rotA = new THREE.Matrix3().setFromMatrix4(mA.clone().invert()), rotB = new THREE.Matrix3().setFromMatrix4(mB.clone().invert());
  const pos = A.geometry.attributes.position, idx = A.geometry.index, nt = (idx ? idx.count : pos.count) / 3;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), out = {};
  for (let axis = 0; axis < 3; axis++) for (const s of [-1, 1]) {
    const world = new THREE.Vector3().setComponent(axis, s), dA = world.clone().applyMatrix3(rotA), dB = world.clone().applyMatrix3(rotB);
    // only corners of faces that look this way: a ray from the far side of A would start inside A
    const seen = new Set(), from = [];
    for (let t = 0; t < nt; t++) {
      const i = [0, 1, 2].map((k) => (idx ? idx.getX(3 * t + k) : 3 * t + k));
      a.fromBufferAttribute(pos, i[0]); b.fromBufferAttribute(pos, i[1]); c.fromBufferAttribute(pos, i[2]);
      n.subVectors(b, a).cross(c.clone().sub(a)).normalize();
      if (n.dot(dA) < 0.1) continue;
      for (const v of [a, b, c]) {
        const key = `${Math.round(v.x * 1e3)},${Math.round(v.y * 1e3)},${Math.round(v.z * 1e3)}`;
        if (!seen.has(key)) { seen.add(key); from.push(v.clone()); }
      }
    }
    const step = Math.ceil(from.length / MAX_POINTS);
    let min = null;
    ray.direction.copy(dB);
    for (let i = 0; i < from.length; i += step) {
      ray.origin.copy(from[i]).applyMatrix4(aToB);
      const h = B.bvh.raycastFirst(ray, THREE.DoubleSide);
      if (h && (min === null || h.distance < min)) min = h.distance;
    }
    out[(s < 0 ? '-' : '+') + 'xyz'[axis]] = min;
  }
  return out;
}

/** Which two layout axes a cut shows, by the axis it is made across: across Z shows X and Y, and so on. */
export const SLICE_AXES = [[1, 2], [0, 2], [0, 1]];

/**
 * A flat cut through a part at `value` (mm) along a layout axis (0 = X, 1 = Y, 2 = Z).
 * Gives the cut outline as short 2D lines [u1, v1, u2, v2, ...] in the two remaining axes (see SLICE_AXES).
 */
export function slice(body, m, axis, value) {
  const plane = new THREE.Plane(new THREE.Vector3().setComponent(axis, 1), -value).applyMatrix4(m.clone().invert());
  const [iu, iv] = SLICE_AXES[axis], out = [], pts = [new THREE.Vector3(), new THREE.Vector3()], e = new THREE.Vector3();
  const side = (v) => plane.distanceToPoint(v) || 1e-9; // a corner exactly on the cut counts as just above it, so outlines stay closed
  body.bvh.shapecast({
    intersectsBounds: (box) => plane.intersectsBox(box),
    intersectsTriangle(tri) {
      const v = [tri.a, tri.b, tri.c], d = v.map(side);
      let k = 0;
      for (let i = 0; i < 3 && k < 2; i++) {
        const j = (i + 1) % 3;
        if (d[i] > 0 === d[j] > 0) continue;
        pts[k++].copy(v[i]).addScaledVector(e.subVectors(v[j], v[i]), d[i] / (d[i] - d[j])).applyMatrix4(m);
      }
      if (k === 2) out.push(pts[0].getComponent(iu), pts[0].getComponent(iv), pts[1].getComponent(iu), pts[1].getComponent(iv));
    },
  });
  return out;
}

/** Join the short lines of a cut into outlines, each a list of [u, v] points. Closed ones have closed = true. */
export function outlines(segs, eps = 1e-3) {
  const key = (u, v) => `${Math.round(u / eps)},${Math.round(v / eps)}`, ends = new Map(), n = segs.length / 4, used = new Uint8Array(n);
  const add = (k, i) => { if (!ends.has(k)) ends.set(k, []); ends.get(k).push(i); };
  const keys = [];
  for (let i = 0; i < n; i++) {
    const a = key(segs[4 * i], segs[4 * i + 1]), b = key(segs[4 * i + 2], segs[4 * i + 3]);
    keys.push([a, b]);
    if (a === b) { used[i] = 1; continue; } // too short to matter
    add(a, i); add(b, i);
  }
  const loops = [];
  for (let s = 0; s < n; s++) {
    if (used[s]) continue;
    used[s] = 1;
    const pts = [[segs[4 * s], segs[4 * s + 1]], [segs[4 * s + 2], segs[4 * s + 3]]], start = keys[s][0];
    let at = keys[s][1], closed = false;
    while (!closed) {
      const next = (ends.get(at) || []).find((i) => !used[i]);
      if (next === undefined) break;
      used[next] = 1;
      const fwd = keys[next][0] === at;
      at = keys[next][fwd ? 1 : 0];
      if (at === start) closed = true;
      else pts.push(fwd ? [segs[4 * next + 2], segs[4 * next + 3]] : [segs[4 * next], segs[4 * next + 1]]);
    }
    pts.closed = closed;
    loops.push(pts);
  }
  return loops;
}

const ringArea = (p) => { let s = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += p[j][0] * p[i][1] - p[i][0] * p[j][1]; return s / 2; };
function within(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
/** Area of material in a cut (mm²): outlines inside other outlines are holes, and so on inwards. */
export function cutArea(loops) {
  const closed = loops.filter((l) => l.closed && l.length > 2);
  let area = 0;
  for (const l of closed) {
    const depth = closed.filter((o) => o !== l && within(l[0], o)).length;
    area += (depth & 1 ? -1 : 1) * Math.abs(ringArea(l));
  }
  return area;
}
