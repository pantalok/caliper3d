// Simple closed test parts with known sizes, as flat lists of triangle corner positions.

/** A solid block from corner lo to corner hi. */
export function block(lo, hi) {
  const [x0, y0, z0] = lo, [x1, y1, z1] = hi, t = [];
  const quad = (a, b, c, d) => t.push(...a, ...b, ...c, ...a, ...c, ...d); // corners anticlockwise seen from outside
  quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]); // bottom
  quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]); // top
  quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]); // front
  quad([x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]); // back
  quad([x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]); // left
  quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]); // right
  return new Float32Array(t);
}

/** An open-topped box: outside from lo to hi, walls and floor `wall` thick. */
export function tray(lo, hi, wall) {
  const [x0, y0, z0] = lo, [x1, y1, z1] = hi, a0 = x0 + wall, b0 = y0 + wall, c0 = z0 + wall, a1 = x1 - wall, b1 = y1 - wall, t = [];
  const quad = (a, b, c, d) => t.push(...a, ...b, ...c, ...a, ...c, ...d);
  // outside: bottom and four walls
  quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]);
  quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
  quad([x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]);
  quad([x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]);
  quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]);
  // inside: floor and four walls, facing into the hollow
  quad([a0, b0, c0], [a1, b0, c0], [a1, b1, c0], [a0, b1, c0]);
  quad([a0, b0, c0], [a0, b0, z1], [a1, b0, z1], [a1, b0, c0]);
  quad([a1, b1, c0], [a1, b1, z1], [a0, b1, z1], [a0, b1, c0]);
  quad([a0, b1, c0], [a0, b1, z1], [a0, b0, z1], [a0, b0, c0]);
  quad([a1, b0, c0], [a1, b0, z1], [a1, b1, z1], [a1, b1, c0]);
  // rim on top
  quad([x0, y0, z1], [x1, y0, z1], [a1, b0, z1], [a0, b0, z1]);
  quad([x1, y0, z1], [x1, y1, z1], [a1, b1, z1], [a1, b0, z1]);
  quad([x1, y1, z1], [x0, y1, z1], [a0, b1, z1], [a1, b1, z1]);
  quad([x0, y1, z1], [x0, y0, z1], [a0, b0, z1], [a0, b1, z1]);
  return new Float32Array(t);
}
