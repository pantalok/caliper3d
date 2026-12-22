// Checks the fit maths (collision, gaps, cuts) against parts whose answers are known.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildTopology } from '../public/js/analysis.js';
import { makeBody, poseMatrix, poseFrom, collide, clearance, gaps, gapLines, slice, outlines, cutArea, printCheck } from '../public/js/fit.js';
import { plateWithHole } from '../scripts/make-sample.mjs';
import { block, tray } from './shapes.mjs';

const near = (a, b, tol, msg) => assert.ok(typeof a === 'number' && Math.abs(a - b) <= tol, `${msg}: got ${a}, expected ${b}`);
const I = poseMatrix();
const at = (x, y, z, rot) => poseMatrix({ pos: [x, y, z], rot });

// the test parts themselves are closed and the right size
for (const [name, pos, vol] of [['block', block([0, 0, 0], [10, 20, 30]), 6000], ['tray', tray([0, 0, 0], [60, 40, 20], 2), 60 * 40 * 20 - 56 * 36 * 18]]) {
  const s = buildTopology(pos).stats;
  assert.equal(s.openEdges, 0, `${name} is closed`);
  near(s.volume, vol, 0.01, `${name} volume`);
}

// pose: the same as OpenSCAD's translate(pos) rotate(rot), turning about X, then Y, then Z
{
  const p = new THREE.Vector3(1, 0, 0).applyMatrix4(poseMatrix({ pos: [10, 20, 30], rot: [0, 90, 90] }));
  near(p.x, 10, 1e-9, 'pose x'); near(p.y, 20, 1e-9, 'pose y'); near(p.z, 29, 1e-9, 'pose z');
}

// a pose read back from its matrix places every point the same, also after a quarter turn about a point
for (const pose of [{ pos: [10, 20, 30], rot: [0, 90, 90] }, { pos: [-3.5, 0, 7], rot: [90, 0, 0] }, { pos: [1, 2, 3], rot: [30, -45, 120] }, { pos: [0, 0, 0], rot: [180, 90, -90] }]) {
  const turn = new THREE.Matrix4().makeTranslation(5, 6, 7).multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2)).multiply(new THREE.Matrix4().makeTranslation(-5, -6, -7));
  for (const m of [poseMatrix(pose), turn.clone().multiply(poseMatrix(pose))]) {
    const back = poseMatrix(poseFrom(m));
    for (const v of [[1, 0, 0], [0, 1, 0], [3, -2, 5]]) {
      const a = new THREE.Vector3(...v).applyMatrix4(m), b = new THREE.Vector3(...v).applyMatrix4(back);
      near(a.distanceTo(b), 0, 2e-3, `pose round trip ${JSON.stringify(pose)}`);
    }
  }
}

const cube = makeBody(block([0, 0, 0], [10, 10, 10]));

// apart: 3 mm between them
{
  const m = at(13, 0, 0);
  assert.equal(collide(cube, I, cube, m).hit, false, 'apart: no collision');
  near(clearance(cube, I, cube, m).gap, 3, 1e-6, 'apart: gap');
  const g = gaps(cube, I, cube, m);
  near(g['+x'], 3, 1e-6, 'apart: room towards +X');
  assert.equal(g['-x'], null, 'apart: nothing towards -X');
  assert.equal(g['+z'], null, 'apart: nothing above');
}

// one resting on the other, and side by side with faces touching: contact, not a collision
for (const [name, m] of [['stacked', at(0, 0, 10)], ['side by side', at(10, 0, 0)], ['stacked and shifted', at(4, 3, 10)]]) {
  const c = collide(cube, I, cube, m);
  assert.equal(c.hit, false, `${name}: touching is not a collision (depth ${c.depth})`);
  near(clearance(cube, I, cube, m).gap, 0, 1e-6, `${name}: gap`);
}

// overlapping by 1.5 mm
{
  const c = collide(cube, I, cube, at(8.5, 0, 0));
  assert.equal(c.hit, true, 'overlap: collision');
  near(c.depth, 1.5, 0.01, 'overlap: depth');
  const corner = collide(cube, I, cube, at(8.5, 6, 7)); // only a corner region shared
  assert.equal(corner.hit, true, 'corner overlap: collision');
  near(corner.depth, 1.5, 0.01, 'corner overlap: depth');
}

// two bars crossed like a plus sign: neither has a corner inside the other
{
  const a = makeBody(block([-10, -1, -1], [10, 1, 1])), b = makeBody(block([-1, -10, -0.5], [1, 10, 0.5]));
  assert.equal(collide(a, I, b, I).hit, true, 'crossed bars: collision');
  assert.equal(collide(a, I, b, at(0, 0, 1.5)).hit, false, 'bars stacked crosswise: no collision');
  assert.equal(collide(a, I, b, at(0, 0, 0), ).hit, collide(b, I, a, I).hit, 'crossed bars: same either way round');
}

// room below a part is found also where no corner of it looks at the other part
{
  const slab = makeBody(block([0, 0, 0], [40, 40, 3])), post = makeBody(block([18, 18, 0], [22, 22, 6]));
  near(gaps(slab, at(0, 0, 10), post, I)['-z'], 4, 1e-5, 'slab above a post under its middle');
  near(gaps(post, I, slab, at(0, 0, 10))['+z'], 4, 1e-5, 'post under a slab');
  near(gaps(slab, at(0.3, 0.7, 6), post, I)['-z'], 0, 1e-5, 'slab resting on the post reads no room below');
  near(gaps(makeBody(block([0, 0, 0], [25, 25, 8])), at(-8, -17, 4.8), makeBody(block([0, 0, 1.6], [18, 18, 4.8])), at(-5, -9, 0))['-z'], 0, 1e-5, 'resting, with sizes that do not round evenly');
  assert.equal(gaps(slab, at(0.3, 0.7, 6), post, I)['-x'], null, 'slab resting on the post: nothing beside it');
  const a = makeBody(block([-10, -1, -1], [10, 1, 1])), b = makeBody(block([-1, -10, -0.5], [1, 10, 0.5]));
  near(gaps(a, at(0, 0, 5), b, I)['-z'], 3.5, 1e-5, 'bar above a bar lying crosswise');
}

// A part drawn as several solids pushed together (faces lying on each other inside it), as downloaded models often are:
// a board with a plug that sticks out over its edge, resting in a tray whose floor is exactly under it.
{
  const join = (...parts) => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
  const board = makeBody(join(block([0, 0, 0], [51, 28, 1.6]), block([-1, 10, 1.6], [6, 18, 4.2]), block([20, 5, 1.6], [38, 23, 4.8])));
  const box = makeBody(tray([-3.5, -2.5, -2], [53.5, 30.5, 6], 2));
  const c = collide(board, I, box, I);
  assert.equal(c.hit, false, `made of several solids, resting on a floor: no collision (depth ${c.depth} at ${c.at})`);
  assert.equal(collide(board, at(0, 0, -0.5), box, I).hit, true, 'made of several solids, sunk into the floor: collision');
  near(gaps(board, I, box, I)['-x'], 0.5, 1e-5, 'made of several solids: room beside the plug');
}

// a small part buried in solid material
{
  const big = makeBody(block([0, 0, 0], [30, 30, 30])), small = makeBody(block([0, 0, 0], [4, 4, 4]));
  const c = collide(small, at(10, 10, 10), big, I);
  assert.equal(c.hit, true, 'buried: collision');
  near(c.depth, 14, 0.01, 'buried: depth'); // its far corner at 14, 14, 14 is 14 mm from the nearest face
}

// a board in a box: the case this is for. Box 60 x 40 x 20 outside, 2 mm walls, so the hollow is 56 x 36.
{
  const box = makeBody(tray([0, 0, 0], [60, 40, 20], 2)), board = makeBody(block([0, 0, 0], [51, 28, 1.6]));
  const m = at(4, 5, 5); // 2 + 2 from the left wall, 3 from the right, 3 and 5 front and back, 3 above the floor
  assert.equal(collide(board, m, box, I).hit, false, 'board in box: no collision');
  const g = gaps(board, m, box, I);
  near(g['-x'], 2, 1e-5, 'room left'); near(g['+x'], 3, 1e-5, 'room right');
  near(g['-y'], 3, 1e-5, 'room front'); near(g['+y'], 5, 1e-5, 'room back');
  near(g['-z'], 3, 1e-5, 'room below');
  assert.equal(g['+z'], null, 'open above');
  near(clearance(board, m, box, I).gap, 2, 1e-5, 'board in box: smallest gap');

  const gl = gapLines(board, m, box, I)['+x']; // where the room to the right was measured: from the board's edge to the wall
  near(gl.d, 3, 1e-5, 'gap line: length'); near(gl.a[0], 55, 1e-4, 'gap line: starts on the board'); near(gl.b[0], 58, 1e-4, 'gap line: ends on the wall');
  const cl = clearance(board, m, box, I);
  near(Math.hypot(cl.at[0] - cl.from[0], cl.at[1] - cl.from[1], cl.at[2] - cl.from[2]), 2, 1e-4, 'smallest gap: its two ends are that far apart');
  const rest = at(4, 5, 2); // resting on the floor
  assert.equal(collide(board, rest, box, I).hit, false, 'board on the floor: no collision');
  near(gaps(board, rest, box, I)['-z'], 0, 1e-5, 'board on the floor: no room below');

  const low = collide(board, at(4, 5, 1), box, I); // 1 mm into the floor
  assert.equal(low.hit, true, 'board sunk into the floor: collision');
  near(low.depth, 1, 0.01, 'board sunk into the floor: depth');

  // turned a quarter about Z it is 28 wide and 51 deep: too deep for the 36 mm hollow
  const turned = at(40, 5, 5, [0, 0, 90]); // covers X 12..40, Y 5..56
  assert.equal(collide(board, turned, box, I).hit, true, 'board turned: hits the back wall');

  // and the box moved and turned with the board keeps the same answers
  const move = at(100, -30, 7, [0, 0, 90]), g2 = gaps(board, move.clone().multiply(m), box, move);
  near(g2['-y'], 2, 1e-4, 'moved together: room left is now towards -Y');
  near(g2['+x'], 3, 1e-4, 'moved together: room front is now towards +X');
}

// cuts
{
  const N = 64, R = 6, plate = makeBody(new Float32Array(plateWithHole({ n: N, r: R }).flat(2)));
  const hole = 0.5 * N * R * R * Math.sin((2 * Math.PI) / N);
  const top = outlines(slice(plate, I, 2, 5));
  assert.equal(top.length, 2, 'plate cut flat: outside and hole');
  assert.ok(top.every((l) => l.closed), 'plate cut flat: outlines are closed');
  near(cutArea(top), 60 * 40 - hole, 0.01, 'plate cut flat: area');
  near(cutArea(outlines(slice(plate, I, 0, 20))), 40 * 10, 0.01, 'plate cut across X beside the hole: area');
  const through = outlines(slice(plate, I, 0, 0)); // through the middle of the hole: two separate pieces
  assert.equal(through.length, 2, 'plate cut through the hole: two pieces');
  near(cutArea(through), (40 - 2 * R) * 10, 0.01, 'plate cut through the hole: area');
  assert.equal(slice(plate, I, 2, 11).length, 0, 'cut above the plate: nothing');
  near(cutArea(outlines(slice(plate, at(0, 0, 100), 2, 105))), 60 * 40 - hole, 0.01, 'moved plate: cut moves with it');

  const box = makeBody(tray([0, 0, 0], [60, 40, 20], 2));
  const u = outlines(slice(box, I, 1, 20)); // side view: a U
  assert.equal(u.length, 1, 'box cut from the front: one U-shaped outline');
  near(cutArea(u), 60 * 20 - 56 * 18, 0.01, 'box cut from the front: area');
  near(cutArea(outlines(slice(box, I, 2, 10))), 60 * 40 - 56 * 36, 0.01, 'box cut flat: a ring of wall');
  near(cutArea(outlines(slice(box, I, 2, 1))), 60 * 40, 0.01, 'box cut through the floor: solid');
}

// printing
{
  const b = printCheck(makeBody(block([0, 0, 0], [20, 30, 10])), I);
  assert.equal(b.fits, 'yes', 'block: fits the bed');
  near(b.base, 600, 0.01, 'block: rests on its whole underside');
  near(b.over, 0, 0.01, 'block: nothing in the air');
  near(b.wall, 10, 0.01, 'block: thinnest way through');
  assert.equal(b.best, null, 'block: no better way to lie');
  const box = makeBody(tray([0, 0, 0], [60, 40, 20], 2));
  const t = printCheck(box, I);
  near(t.base, 2400, 0.01, 'tray: rests on its floor');
  near(t.over, 0, 0.01, 'tray: open side up prints without support');
  near(t.wall, 2, 0.01, 'tray: wall thickness');
  const u = printCheck(box, at(0, 0, 20, [180, 0, 0])); // open side down: the floor hangs in the air
  near(u.base, 60 * 40 - 56 * 36, 0.01, 'tray upside down: rests on its rim');
  near(u.over, 56 * 36, 0.01, 'tray upside down: the floor needs support');
  assert.equal(u.best?.how, 'turned over, top side down', 'tray upside down: turning it over is better');
  assert.equal(printCheck(makeBody(block([0, 0, 0], [250, 30, 10])), I).fits, 'no', 'long bar: too long for the bed');
  assert.equal(printCheck(makeBody(block([0, 0, 0], [30, 30, 210])), I).fits, 'turned', 'tall post: fits lying down');
}

console.log('fit: all checks passed');
