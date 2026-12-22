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
const MAX_POINTS = 20000, MAX_PAIRS = 4000, BACK = 0.01;
const DEG = Math.PI / 180;

export function poseMatrix(pose = {}) {
  const [x, y, z] = pose.pos || [0, 0, 0], [rx, ry, rz] = pose.rot || [0, 0, 0];
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx * DEG, ry * DEG, rz * DEG, 'ZYX')), new THREE.Vector3(1, 1, 1));
}

/** The pose that gives a matrix: the reverse of poseMatrix, for a part that was turned or moved as a whole. */
export function poseFrom(m) {
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), e = new THREE.Euler().setFromRotationMatrix(m, 'ZYX');
  m.decompose(p, q, new THREE.Vector3());
  const r = (v, k) => Math.round(v * k) / k || 0; // || 0: no "-0" in saved files
  return { pos: [r(p.x, 1e3), r(p.y, 1e3), r(p.z, 1e3)], rot: [r(e.x / DEG, 1e4), r(e.y / DEG, 1e4), r(e.z / DEG, 1e4)] };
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
  return { geometry, bvh: geometry.boundsTree, corners: null, probes: null };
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

// Is a point inside the material of a part? Follow a ray out of it and count the walls it leaves through against the
// walls it enters through: from inside, it leaves once more than it enters. Counting both ways (not just "odd or even")
// keeps this right for files made of several solids pushed together, where faces lie on each other inside the part.
// Three rays vote, so one that happens to graze an edge cannot decide it.
const RAYS = [new THREE.Vector3(0.571, 0.482, 0.665).normalize(), new THREE.Vector3(-0.324, 0.811, -0.487).normalize(), new THREE.Vector3(0.213, -0.642, 0.737).normalize()];
const ray = new THREE.Ray();
function inside(bvh, p) {
  let votes = 0;
  for (const d of RAYS) {
    ray.origin.copy(p);
    ray.direction.copy(d);
    const hits = bvh.raycast(ray, THREE.DoubleSide).map((h) => [h.distance, Math.sign(h.face.normal.dot(d))]).filter((h) => h[1]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    let out = 0, last = [-1, 0];
    for (const h of hits) {
      if (h[0] - last[0] < 1e-6 && h[1] === last[1]) continue; // an edge shared by two triangles of one wall counts once
      out += h[1];
      last = h;
    }
    if (out > 0) votes++;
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
    const t2 = {};
    if (r) B.bvh.closestPointToGeometry(A.geometry, aToB, t, t2);
    return r ? { gap: r.distance, at: t.point.clone().applyMatrix4(mB).toArray(), from: t2.point ? t2.point.clone().applyMatrix4(mA).toArray() : null } : { gap: Infinity, at: null, from: null };
  }
  let gap = Infinity, at = null, from = null;
  const p = new THREE.Vector3(), hit = {};
  const scan = (src, to, m, back) => {
    for (const c of cornersOf(src)) {
      const r = to.bvh.closestPointToPoint(p.copy(c).applyMatrix4(m), hit, 0, gap);
      if (r && r.distance < gap) { gap = r.distance; at = r.point.clone().applyMatrix4(back).toArray(); from = p.clone().applyMatrix4(back).toArray(); }
    }
  };
  scan(A, B, aToB, mB);
  scan(B, A, aToB.clone().invert(), mA);
  return { gap, at, from, approx: true }; // at and from: the two ends of the shortest line between the parts
}

/**
 * Points to look from when measuring room around a part: the corners of every triangle and points about every
 * millimetre along its edges, each with the direction its triangle faces. Thinned out evenly on very large parts.
 */
function probesOf(body) {
  if (body.probes) return body.probes;
  const pos = body.geometry.attributes.position, idx = body.geometry.index, nt = (idx ? idx.count : pos.count) / 3;
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()], n = new THREE.Vector3(), e = new THREE.Vector3(), pts = [], nrm = [];
  for (let t = 0; t < nt; t++) {
    for (let k = 0; k < 3; k++) v[k].fromBufferAttribute(pos, idx ? idx.getX(3 * t + k) : 3 * t + k);
    n.subVectors(v[1], v[0]).cross(e.subVectors(v[2], v[0]));
    if (n.lengthSq() < 1e-16) continue;
    n.normalize();
    for (let k = 0; k < 3; k++) {
      const a = v[k], b = v[(k + 1) % 3], steps = Math.min(Math.ceil(a.distanceTo(b)), 200) || 1;
      for (let i = 0; i < steps; i++) { pts.push(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps, a.z + ((b.z - a.z) * i) / steps); nrm.push(n.x, n.y, n.z); }
    }
  }
  const count = pts.length / 3;
  return (body.probes = { pts, nrm, count, step: Math.ceil(count / (MAX_POINTS * 3)) });
}
/** The shortest way from A to B going straight along `world` (a layout axis direction), looking from A's side only. */
function ahead(A, mA, B, mB, world) {
  const aToB = mB.clone().invert().multiply(mA), dA = world.clone().transformDirection(mA.clone().invert()), dB = world.clone().transformDirection(mB.clone().invert());
  const { pts, nrm, count, step } = probesOf(A);
  let min = null, where = null;
  ray.direction.copy(dB);
  for (let i = 0; i < count; i += step) {
    // only from faces that look this way: a ray from the far side of A would start inside A
    if (nrm[3 * i] * dA.x + nrm[3 * i + 1] * dA.y + nrm[3 * i + 2] * dA.z < 0.1) continue;
    // start a hair behind the surface: a part resting exactly on another must read 0, not miss it by rounding
    ray.origin.set(pts[3 * i], pts[3 * i + 1], pts[3 * i + 2]).applyMatrix4(aToB).addScaledVector(dB, -BACK);
    // only walls met from their outside count: grazing along a face the part rests on is not something in the way
    const h = B.bvh.raycastFirst(ray, THREE.FrontSide);
    if (h && (min === null || h.distance - BACK < min)) { min = Math.max(0, h.distance - BACK); where = ray.origin.clone().addScaledVector(dB, BACK); }
  }
  return min === null ? null : { d: min, from: where.applyMatrix4(mB) };
}
/**
 * Room around part A before it meets part B, going straight along each layout axis:
 * { '-x', '+x', '-y', '+y', '-z', '+z' } in mm, or null where nothing of B is in that direction.
 * For a board in a box this is the gap to each wall, to the floor and to the lid.
 * Measured from the corners and edges of both parts, so a post under the middle of a flat face counts too.
 */
export function gaps(A, mA, B, mB, lines = false) {
  const out = {};
  for (let axis = 0; axis < 3; axis++) for (const s of [-1, 1]) {
    const world = new THREE.Vector3().setComponent(axis, s);
    const a = ahead(A, mA, B, mB, world), b = ahead(B, mB, A, mA, world.clone().negate());
    const best = !a ? b : !b ? a : a.d <= b.d ? a : b, key = (s < 0 ? '-' : '+') + 'xyz'[axis];
    if (!best) out[key] = null;
    else if (!lines) out[key] = best.d;
    else {
      // the line this room was measured along, from the surface of A to the surface of B
      const p = best.from, q = p.clone().addScaledVector(world, best === a ? best.d : -best.d);
      out[key] = { d: best.d, a: (best === a ? p : q).toArray(), b: (best === a ? q : p).toArray() };
    }
  }
  return out;
}
/** The same as gaps(), with where each one was measured: { d, a: point on A, b: point on B } per direction, or null. */
export const gapLines = (A, mA, B, mB) => gaps(A, mA, B, mB, true);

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

// ---------------------------------------------------------------- printing
const SIDES_DOWN = [[0, 0, -1, 'as it stands'], [0, 0, 1, 'turned over, top side down'], [-1, 0, 0, 'with its −X side down'], [1, 0, 0, 'with its +X side down'], [0, -1, 0, 'with its −Y side down'], [0, 1, 0, 'with its +Y side down']];
/**
 * How a part would print on a filament printer, standing as it is placed (matrix m) on a bed of bed = [x, y, z] mm:
 *   size   [x, y, z] of the space it takes up
 *   fits   'yes', 'turned' (only lying another way) or 'no'
 *   base   area resting on the bed, mm²          foot   area of the rectangle around it on the bed, mm²
 *   over   area facing down at more than 45° that is not on the bed: it prints in the air and needs support, mm²
 *   best   { how, over, base } the way of lying down that needs the least support, when that is not as it stands
 *   wall   about the thinnest wall, mm (from a sample of the surface), or null
 */
export function printCheck(body, m, bed = [220, 220, 200]) {
  const pos = body.geometry.attributes.position, idx = body.geometry.index, nt = (idx ? idx.count : pos.count) / 3;
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()], n = new THREE.Vector3(), e = new THREE.Vector3(), c = new THREE.Vector3();
  const tris = new Float64Array(nt * 13), box = new THREE.Box3(), ext = SIDES_DOWN.map(() => -Infinity);
  for (let t = 0; t < nt; t++) {
    for (let k = 0; k < 3; k++) { v[k].fromBufferAttribute(pos, idx ? idx.getX(3 * t + k) : 3 * t + k).applyMatrix4(m); box.expandByPoint(v[k]); }
    n.subVectors(v[1], v[0]).cross(e.subVectors(v[2], v[0]));
    const area = n.length() / 2;
    if (area > 1e-12) n.normalize();
    tris.set([v[0].x, v[0].y, v[0].z, v[1].x, v[1].y, v[1].z, v[2].x, v[2].y, v[2].z, n.x, n.y, n.z, area], t * 13);
    SIDES_DOWN.forEach((d, i) => { for (const p of v) ext[i] = Math.max(ext[i], p.x * d[0] + p.y * d[1] + p.z * d[2]); });
  }
  const lie = SIDES_DOWN.map((d, i) => {
    let base = 0, over = 0;
    for (let o = 0; o < tris.length; o += 13) {
      const f = tris[o + 9] * d[0] + tris[o + 10] * d[1] + tris[o + 11] * d[2];
      if (f < 0.7072) continue; // faces sideways or up, or slopes gently enough to print on the layer below
      let low = true;
      for (let k = 0; k < 9; k += 3) if (tris[o + k] * d[0] + tris[o + k + 1] * d[1] + tris[o + k + 2] * d[2] < ext[i] - 0.05) low = false;
      if (low && f > 0.99) base += tris[o + 12]; else over += tris[o + 12];
    }
    return { how: d[3], base, over };
  });
  const size = box.getSize(new THREE.Vector3()).toArray(), up = (a) => [...a].sort((p, q) => p - q), sb = up(bed), ss = up(size);
  const flat = (a, b) => (a <= bed[0] && b <= bed[1]) || (a <= bed[1] && b <= bed[0]);
  const fits = size[2] <= bed[2] && flat(size[0], size[1]) ? 'yes' : ss.every((s, i) => s <= sb[i]) ? 'turned' : 'no';
  const now = lie[0], alt = [...lie].sort((a, b) => a.over - b.over || b.base - a.base)[0];
  const best = alt !== now && now.over - alt.over > 50 && alt.over < now.over * 0.7 ? alt : null;
  // wall: from points on the surface straight into the part, how far to the other side
  const inv = m.clone().invert(), walls = [], step = Math.max(1, Math.ceil(nt / 3000));
  for (let t = 0; t < nt; t += step) {
    const o = t * 13;
    if (tris[o + 12] < 1e-9) continue;
    c.set((tris[o] + tris[o + 3] + tris[o + 6]) / 3, (tris[o + 1] + tris[o + 4] + tris[o + 7]) / 3, (tris[o + 2] + tris[o + 5] + tris[o + 8]) / 3);
    n.set(-tris[o + 9], -tris[o + 10], -tris[o + 11]);
    ray.origin.copy(c).addScaledVector(n, 1e-3).applyMatrix4(inv);
    ray.direction.copy(n).transformDirection(inv);
    const h = body.bvh.raycastFirst(ray, THREE.DoubleSide);
    if (h && h.distance > 0.02) walls.push(h.distance);
  }
  walls.sort((a, b) => a - b);
  return { size, fits, base: now.base, foot: size[0] * size[1], over: now.over, best, wall: walls.length ? walls[Math.floor(walls.length * 0.02)] : null };
}
