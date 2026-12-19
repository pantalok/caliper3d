// Checks the measurement maths against a part with known dimensions.
import assert from 'node:assert/strict';
import { buildTopology, pickFace, relateFaces, circleFrom3, triNormal, cornerPos } from '../public/js/analysis.js';
import { plateWithHole } from '../scripts/make-sample.mjs';

const N = 64, R = 6;
const tris = plateWithHole({ n: N, r: R });
const pos = new Float32Array(tris.flat(2));
const topo = buildTopology(pos);
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: got ${a}, expected ${b}`);

const holeArea = 0.5 * N * R * R * Math.sin((2 * Math.PI) / N); // area of the 64-gon
assert.equal(topo.stats.openEdges, 0, 'watertight');
near(topo.stats.volume, (60 * 40 - holeArea) * 10, 0.05, 'volume');

const find = (pred) => {
  for (let t = 0; t < topo.nt; t++) if (pred(triNormal(topo, t), cornerPos(topo, 3 * t))) return t;
  throw new Error('no triangle');
};
const top = pickFace(topo, find((n) => n[2] > 0.99));
const bottom = pickFace(topo, find((n) => n[2] < -0.99));
const right = pickFace(topo, find((n, p) => n[0] > 0.99 && p[0] > 29));
const left = pickFace(topo, find((n, p) => n[0] < -0.99 && p[0] < -29));
const front = pickFace(topo, find((n, p) => n[1] < -0.99 && p[1] < -19));
const hole = pickFace(topo, find((n, p) => Math.abs(n[2]) < 0.01 && Math.hypot(p[0], p[1]) < R + 0.1));

assert.equal(top.type, 'plane');
near(top.area, 60 * 40 - holeArea, 0.01, 'top area');
assert.equal(right.type, 'plane');
near(right.area, 400, 0.01, 'side area');

near(top.size.length, 60, 1e-4, 'top length');
near(top.size.width, 40, 1e-4, 'top width');
near(right.size.length, 40, 1e-4, 'side length');
near(right.size.width, 10, 1e-4, 'side width');

assert.equal(hole.type, 'cylinder');
near(hole.radius, R, 1e-3, 'hole radius');
near(hole.length, 10, 1e-4, 'hole depth');
near(hole.sweep, 360, 0.6, 'hole sweep');
assert.equal(hole.convex, false, 'hole is concave');
near(Math.abs(hole.axis[2]), 1, 1e-6, 'hole axis');
near(Math.hypot(hole.center[0], hole.center[1]), 0, 1e-3, 'hole centre');
assert.equal(hole.tris.length, 2 * N);

let r = relateFaces(top, bottom);
assert.equal(r.kind, 'distance');
near(r.distance, 10, 1e-4, 'thickness');
r = relateFaces(left, right);
near(r.distance, 60, 1e-4, 'length');
r = relateFaces(top, right);
assert.equal(r.kind, 'angle');
near(r.angle, 90, 1e-3, 'top/side angle');
r = relateFaces(right, hole);
near(r.distance, 30, 1e-3, 'hole axis to side');
near(r.extra.surfaceGap, 24, 2e-3, 'hole edge to side');
r = relateFaces(top, hole);
assert.equal(r.note, 'axis perpendicular to face');
r = relateFaces(front, hole);
near(r.distance, 20, 1e-3, 'hole axis to front');

const c = circleFrom3([6, 0, 0], [0, 6, 0], [-6, 0, 0]);
near(c.radius, 6, 1e-9, 'circle radius');
near(Math.hypot(...c.center), 0, 1e-9, 'circle centre');
assert.equal(circleFrom3([0, 0, 0], [1, 0, 0], [2, 0, 0]), null);

// Indexed input (as produced by the STEP importer) must behave the same.
const idx = new Uint32Array(pos.length / 3).map((_, i) => i);
const topo2 = buildTopology(pos, idx);
assert.equal(pickFace(topo2, hole.tris[0]).type, 'cylinder');

console.log('analysis: all checks passed');
