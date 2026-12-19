// Writes samples/plate-with-hole.stl: a 60 x 40 x 10 plate with a 12 mm through hole.
// Known dimensions make it handy for checking the measuring tools.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function plateWithHole({ hx = 30, hy = 20, h = 10, r = 6, n = 72 } = {}) {
  const tris = [];
  const tri = (a, b, c) => tris.push([a, b, c]);
  const corners = [[hx, hy], [-hx, hy], [-hx, -hy], [hx, -hy]].map(([x, y]) => ({ x, y, ang: (Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI) }));
  for (let i = 0; i < n; i++) {
    const t0 = (2 * Math.PI * i) / n, t1 = (2 * Math.PI * (i + 1)) / n;
    const ring = (t) => [r * Math.cos(t), r * Math.sin(t)];
    const rect = (t) => {
      const c = Math.cos(t), s = Math.sin(t);
      const k = Math.min(hx / Math.abs(c || 1e-12), hy / Math.abs(s || 1e-12));
      return [k * c, k * s];
    };
    const c0 = ring(t0), c1 = ring(t1);
    const outer = [rect(t0)];
    for (const c of corners) if (c.ang > t0 + 1e-9 && c.ang < t1 - 1e-9) outer.push([c.x, c.y]);
    outer.push(rect(t1));
    const top = (p) => [p[0], p[1], h], bot = (p) => [p[0], p[1], 0];
    for (let k = 0; k + 1 < outer.length; k++) {
      const p = outer[k], q = outer[k + 1];
      tri(top(c0), top(p), top(q)); // top face
      tri(bot(c0), bot(q), bot(p)); // bottom face
      tri(bot(p), bot(q), top(q)); // outer wall
      tri(bot(p), top(q), top(p));
    }
    const last = outer[outer.length - 1];
    tri(top(c0), top(last), top(c1));
    tri(bot(c0), bot(c1), bot(last));
    tri(bot(c0), top(c1), bot(c1)); // hole wall, facing the axis
    tri(bot(c0), top(c0), top(c1));
  }
  return tris;
}

export function toBinarySTL(tris) {
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.write('caliper-3d sample', 0, 'ascii');
  buf.writeUInt32LE(tris.length, 80);
  let o = 84;
  for (const [a, b, c] of tris) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n) || 1;
    for (const x of [n[0] / l, n[1] / l, n[2] / l, ...a, ...b, ...c]) {
      buf.writeFloatLE(x, o);
      o += 4;
    }
    o += 2;
  }
  return buf;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'samples', 'plate-with-hole.stl');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tris = plateWithHole();
  fs.writeFileSync(out, toBinarySTL(tris));
  console.log(`${out}  (${tris.length} triangles)`);
}
