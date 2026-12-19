// Geometry analysis for measurement. Pure math, no rendering dependencies,
// so it runs in the browser and in Node tests alike.
//
// A "topology" is built once per model from the triangle soup: welded
// vertices, per-triangle normals, edge adjacency and sharp ("feature") edges.
// Face picking (flat faces, cylinders/holes) works on top of that.

const DEG = Math.PI / 180;
export const FEATURE_ANGLE = 35 * DEG; // edges sharper than this are drawn and snapped to
const PLANAR_COS = Math.cos(0.5 * DEG);
const CURVED_COS = Math.cos(50 * DEG);

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => {
  const l = len(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};

export function buildTopology(pos, index = null) {
  const nt = ((index ? index.length : pos.length / 3) / 3) | 0;
  const nv = (pos.length / 3) | 0;

  let minx = Infinity, miny = Infinity, minz = Infinity, maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < minx) minx = x;
    if (x > maxx) maxx = x;
    if (y < miny) miny = y;
    if (y > maxy) maxy = y;
    if (z < minz) minz = z;
    if (z > maxz) maxz = z;
  }
  if (nv === 0) minx = miny = minz = maxx = maxy = maxz = 0;
  const ext = Math.max(maxx - minx, maxy - miny, maxz - minz) || 1;
  const diag = Math.hypot(maxx - minx, maxy - miny, maxz - minz) || 1;

  // Weld coincident vertices on a 2^17 grid (3 x 17 bits fits a double exactly).
  const s = 131071 / ext;
  const weld = new Uint32Array(nv);
  const grid = new Map();
  let nw = 0;
  for (let i = 0; i < nv; i++) {
    const key = (Math.round((pos[3 * i] - minx) * s) * 131072 + Math.round((pos[3 * i + 1] - miny) * s)) * 131072 + Math.round((pos[3 * i + 2] - minz) * s);
    let w = grid.get(key);
    if (w === undefined) {
      w = nw++;
      grid.set(key, w);
    }
    weld[i] = w;
  }
  grid.clear();

  const tw = new Uint32Array(nt * 3); // welded vertex id per triangle corner
  for (let h = 0; h < nt * 3; h++) tw[h] = weld[index ? index[h] : h];

  const triN = new Float32Array(nt * 3);
  const triArea = new Float32Array(nt);
  let area = 0;
  let volume = 0;
  for (let t = 0; t < nt; t++) {
    const a = 3 * (index ? index[3 * t] : 3 * t), b = 3 * (index ? index[3 * t + 1] : 3 * t + 1), c = 3 * (index ? index[3 * t + 2] : 3 * t + 2);
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
    const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];
    const cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    triArea[t] = l / 2;
    area += l / 2;
    if (l > 0) {
      triN[3 * t] = nx / l;
      triN[3 * t + 1] = ny / l;
      triN[3 * t + 2] = nz / l;
    }
    volume += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
  }

  // Edge adjacency: nbr[h] is the half-edge on the other side of half-edge h, or -1.
  const nbr = new Int32Array(nt * 3).fill(-1);
  const open = new Map();
  for (let t = 0; t < nt; t++) {
    for (let e = 0; e < 3; e++) {
      const h = 3 * t + e;
      const a = tw[h], b = tw[3 * t + ((e + 1) % 3)];
      if (a === b) continue;
      const key = a < b ? a * nw + b : b * nw + a;
      const o = open.get(key);
      if (o === undefined) open.set(key, h);
      else {
        nbr[h] = o;
        nbr[o] = h;
        open.delete(key);
      }
    }
  }
  const openEdges = open.size;
  open.clear();

  // Feature edges: boundaries and creases sharper than FEATURE_ANGLE.
  const feat = new Uint8Array(nt * 3);
  const featVert = new Uint8Array(nw);
  const lines = [];
  const cosF = Math.cos(FEATURE_ANGLE);
  const aEps = diag * diag * 1e-14;
  for (let t = 0; t < nt; t++) {
    if (triArea[t] <= aEps) continue;
    for (let e = 0; e < 3; e++) {
      const h = 3 * t + e;
      const h2 = 3 * t + ((e + 1) % 3);
      if (tw[h] === tw[h2]) continue;
      const o = nbr[h];
      let sharp = o < 0;
      if (!sharp) {
        const u = (o / 3) | 0;
        if (triArea[u] <= aEps) continue;
        sharp = triN[3 * t] * triN[3 * u] + triN[3 * t + 1] * triN[3 * u + 1] + triN[3 * t + 2] * triN[3 * u + 2] < cosF;
      }
      if (!sharp) continue;
      feat[h] = 1;
      featVert[tw[h]] = 1;
      featVert[tw[h2]] = 1;
      if (o < 0 || h < o) {
        const i = 3 * (index ? index[h] : h), j = 3 * (index ? index[h2] : h2);
        lines.push(pos[i], pos[i + 1], pos[i + 2], pos[j], pos[j + 1], pos[j + 2]);
      }
    }
  }

  return {
    pos, index, nt, nw, tw, triN, triArea, nbr, feat, featVert,
    edgeLines: new Float32Array(lines),
    min: [minx, miny, minz],
    max: [maxx, maxy, maxz],
    diag,
    stats: { triangles: nt, vertices: nw, area, volume: Math.abs(volume), openEdges },
    _mark: new Uint32Array(nt),
    _stamp: 0,
  };
}

/** Position of triangle corner / half-edge start h (= 3*tri + corner). */
export function cornerPos(topo, h) {
  const i = 3 * (topo.index ? topo.index[h] : h);
  return [topo.pos[i], topo.pos[i + 1], topo.pos[i + 2]];
}
export function triNormal(topo, t) {
  return [topo.triN[3 * t], topo.triN[3 * t + 1], topo.triN[3 * t + 2]];
}

function nextStamp(topo) {
  if (++topo._stamp > 0xfffffff0) {
    topo._mark.fill(0);
    topo._stamp = 1;
  }
  return topo._stamp;
}

// ---------------------------------------------------------------- flat faces

function planarFlood(topo, seed) {
  const { nbr, triN, triArea, _mark: mark } = topo;
  const stamp = nextStamp(topo);
  const n = triNormal(topo, seed);
  const p0 = cornerPos(topo, 3 * seed);
  const d0 = dot(n, p0);
  const tol = topo.diag * 1e-4;
  const tris = [];
  const curved = []; // half-edges of the region that lead onto a gently curving neighbour
  const stack = [seed];
  mark[seed] = stamp;
  while (stack.length) {
    const t = stack.pop();
    tris.push(t);
    for (let e = 0; e < 3; e++) {
      const o = nbr[3 * t + e];
      if (o < 0) continue;
      const u = (o / 3) | 0;
      if (mark[u] === stamp || triArea[u] === 0) continue;
      const c = n[0] * triN[3 * u] + n[1] * triN[3 * u + 1] + n[2] * triN[3 * u + 2];
      let flat = c > PLANAR_COS;
      if (flat) {
        for (let k = 0; k < 3; k++) {
          if (Math.abs(dot(n, cornerPos(topo, 3 * u + k)) - d0) > tol) {
            flat = false;
            break;
          }
        }
      }
      if (flat) {
        mark[u] = stamp;
        stack.push(u);
      } else if (c > CURVED_COS) curved.push({ h: 3 * t + e, o, cos: c });
    }
  }
  let area = 0;
  const cen = [0, 0, 0];
  const nrm = [0, 0, 0];
  for (const t of tris) {
    const a = triArea[t];
    area += a;
    for (let k = 0; k < 3; k++) {
      const p = cornerPos(topo, 3 * t + k);
      cen[0] += (p[0] * a) / 3;
      cen[1] += (p[1] * a) / 3;
      cen[2] += (p[2] * a) / 3;
    }
    nrm[0] += triN[3 * t] * a;
    nrm[1] += triN[3 * t + 1] * a;
    nrm[2] += triN[3 * t + 2] * a;
  }
  return {
    type: 'plane',
    tris: Int32Array.from(tris),
    area,
    center: area > 0 ? mul(cen, 1 / area) : p0,
    normal: norm(nrm),
    facet: curved.length > 0, // a flat facet of a tessellated curved surface
    _curved: curved,
  };
}

// ----------------------------------------------------------------- cylinders

function axisDist(p, c, a) {
  const d = sub(p, c);
  const k = dot(d, a);
  return Math.hypot(d[0] - a[0] * k, d[1] - a[1] * k, d[2] - a[2] * k);
}

function growCylinder(topo, seed, c, a, r, tolR, tolN) {
  const { nbr, triN, triArea, _mark: mark } = topo;
  const ok = (t) => {
    if (triArea[t] === 0) return false;
    if (Math.abs(triN[3 * t] * a[0] + triN[3 * t + 1] * a[1] + triN[3 * t + 2] * a[2]) > tolN) return false;
    for (let k = 0; k < 3; k++) if (Math.abs(axisDist(cornerPos(topo, 3 * t + k), c, a) - r) > tolR) return false;
    return true;
  };
  if (!ok(seed)) return null;
  const stamp = nextStamp(topo);
  const tris = [];
  const stack = [seed];
  mark[seed] = stamp;
  while (stack.length) {
    const t = stack.pop();
    tris.push(t);
    for (let e = 0; e < 3; e++) {
      const o = nbr[3 * t + e];
      if (o < 0) continue;
      const u = (o / 3) | 0;
      if (mark[u] === stamp) continue;
      mark[u] = stamp;
      if (ok(u)) stack.push(u);
    }
  }
  return tris;
}

/** Eigenvector of the smallest eigenvalue of a symmetric 3x3 matrix (Jacobi). */
function smallestEigenvector(m) {
  const a = [m[0].slice(), m[1].slice(), m[2].slice()];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 24; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] * a[p][q];
    if (off < 1e-24) break;
    for (let p = 0; p < 3; p++) {
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < 1e-300) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 3; k++) {
          const akp = a[k][p], akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const apk = a[p][k], aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = v[k][p], vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  let i = 0;
  if (a[1][1] < a[i][i]) i = 1;
  if (a[2][2] < a[i][i]) i = 2;
  return norm([v[0][i], v[1][i], v[2][i]]);
}

/** Least-squares circle (Kasa) through 2D points given as flat [x0,y0,x1,y1,...]. */
function fitCircle2D(pts) {
  const n = pts.length / 2;
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) {
    mx += pts[2 * i];
    my += pts[2 * i + 1];
  }
  mx /= n;
  my /= n;
  let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (let i = 0; i < n; i++) {
    const u = pts[2 * i] - mx, v = pts[2 * i + 1] - my;
    suu += u * u;
    suv += u * v;
    svv += v * v;
    suuu += u * u * u;
    svvv += v * v * v;
    suvv += u * v * v;
    svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-12 * (suu + svv) * (suu + svv) || det === 0) return null;
  const bu = (suuu + suvv) / 2, bv = (svvv + svuu) / 2;
  const uc = (bu * svv - bv * suv) / det, vc = (bv * suu - bu * suv) / det;
  return { x: uc + mx, y: vc + my, r: Math.sqrt(uc * uc + vc * vc + (suu + svv) / n) };
}

function describeCylinder(topo, tris, a, ex, ey, cx, cy, r) {
  const { triN, triArea } = topo;
  const BINS = 720;
  const bins = new Uint8Array(BINS);
  let zmin = Infinity, zmax = -Infinity, area = 0, outward = 0, res = 0, cnt = 0;
  let tilt = 0; // worst |normal . axis|: zero on a true cylinder
  const dirs = new Set();
  for (const t of tris) {
    area += triArea[t];
    const ang = [];
    let mxp = 0, myp = 0;
    for (let k = 0; k < 3; k++) {
      const p = cornerPos(topo, 3 * t + k);
      const x = dot(p, ex) - cx, y = dot(p, ey) - cy, z = dot(p, a);
      if (z < zmin) zmin = z;
      if (z > zmax) zmax = z;
      const d = Math.hypot(x, y) - r;
      res += d * d;
      cnt++;
      ang.push(Math.atan2(y, x));
      mxp += x / 3;
      myp += y / 3;
    }
    const n = triNormal(topo, t);
    tilt = Math.max(tilt, Math.abs(dot(n, a)));
    outward += (dot(n, ex) * mxp + dot(n, ey) * myp) * triArea[t];
    dirs.add(Math.round(Math.atan2(dot(n, ey), dot(n, ex)) / DEG));
    // mark the angular span this triangle covers
    let lo = Math.min(...ang), hi = Math.max(...ang);
    if (hi - lo > Math.PI) {
      // wraps through +-180: the covered span is the complement
      const s = ang.map((v) => (v < 0 ? v + 2 * Math.PI : v));
      lo = Math.min(...s);
      hi = Math.max(...s);
    }
    const f0 = ((lo + 2 * Math.PI) / (2 * Math.PI)) * BINS;
    const b0 = Math.round(f0);
    const b1 = Math.max(b0 + 1, Math.round(f0 + ((hi - lo) / (2 * Math.PI)) * BINS));
    for (let i = b0; i < b1; i++) bins[i % BINS] = 1;
  }
  let filled = 0;
  for (let i = 0; i < BINS; i++) filled += bins[i];
  const zmid = (zmin + zmax) / 2;
  return {
    type: 'cylinder',
    tris: Int32Array.from(tris),
    area,
    axis: a,
    center: add(add(mul(ex, cx), mul(ey, cy)), mul(a, zmid)),
    radius: r,
    length: zmax - zmin,
    sweep: Math.min(360, (filled / BINS) * 360),
    convex: outward > 0, // true: shaft / boss / outside corner, false: hole / fillet
    rms: Math.sqrt(res / Math.max(1, cnt)),
    tilt,
    _dirs: dirs.size,
  };
}

function tryCylinder(topo, seed, plane) {
  if (!plane._curved.length) return null;
  const n0 = triNormal(topo, seed);
  const cands = plane._curved.slice().sort((p, q) => p.cos - q.cos).slice(0, 6);
  for (const cand of cands) {
    const u = (cand.o / 3) | 0;
    let a = norm(cross(n0, triNormal(topo, u)));
    if (len(a) === 0) continue;
    let ex = n0;
    let ey = cross(a, ex);

    // The flat strip is a chord of the circle; a third point comes from the neighbour.
    let ymin = Infinity, ymax = -Infinity, x0 = 0, m = 0;
    for (const t of plane.tris) {
      for (let k = 0; k < 3; k++) {
        const p = cornerPos(topo, 3 * t + k);
        const y = dot(p, ey);
        if (y < ymin) ymin = y;
        if (y > ymax) ymax = y;
        x0 += dot(p, ex);
        m++;
      }
    }
    x0 /= m;
    const p3 = cornerPos(topo, 3 * u + (((cand.o % 3) + 2) % 3));
    const px = dot(p3, ex), py = dot(p3, ey);
    const hw = (ymax - ymin) / 2, ym = (ymin + ymax) / 2;
    if (Math.abs(px - x0) < 1e-9 * topo.diag) continue;
    let cx = (px * px + (py - ym) * (py - ym) - x0 * x0 - hw * hw) / (2 * (px - x0));
    let cy = ym;
    let r = Math.hypot(x0 - cx, hw);
    if (!(r > 0) || r > topo.diag * 1000) continue;

    const c3 = () => add(mul(ex, cx), mul(ey, cy));
    let tris = growCylinder(topo, seed, c3(), a, r, 0.01 * r + 1e-5 * topo.diag, 0.15);
    if (!tris || tris.length < 3) continue;

    // Refine twice: axis from the spread of normals, circle by least squares.
    for (let pass = 0; pass < 2; pass++) {
      const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      for (const t of tris) {
        const n = triNormal(topo, t), w = topo.triArea[t];
        for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i][j] += w * n[i] * n[j];
      }
      let a2 = smallestEigenvector(cov);
      if (dot(a2, a) < 0) a2 = mul(a2, -1);
      if (dot(a2, a) < 0.95) break; // normals do not pin down an axis; keep what we have
      const ex2 = norm(sub(n0, mul(a2, dot(n0, a2))));
      const ey2 = cross(a2, ex2);
      const pts = [];
      for (const t of tris) {
        for (let k = 0; k < 3; k++) {
          const p = cornerPos(topo, 3 * t + k);
          pts.push(dot(p, ex2), dot(p, ey2));
        }
      }
      const fit = fitCircle2D(pts);
      if (!fit || !(fit.r > 0)) break;
      const c2 = add(mul(ex2, fit.x), mul(ey2, fit.y));
      const tris2 = growCylinder(topo, seed, c2, a2, fit.r, 0.005 * fit.r + 1e-5 * topo.diag, 0.15);
      if (!tris2 || tris2.length < tris.length) break;
      a = a2;
      ex = ex2;
      ey = ey2;
      cx = fit.x;
      cy = fit.y;
      r = fit.r;
      tris = tris2;
    }

    const cyl = describeCylinder(topo, tris, a, ex, ey, cx, cy, r);
    // Needs at least three differently oriented facets, else it is just a chamfer or bend.
    if (cyl._dirs < 3 || cyl.sweep < 10) continue;
    // Mesh vertices sit exactly on a real cylinder and its facets run parallel to the axis.
    // Cones, spheres and free-form patches only fit loosely, so they are rejected here.
    if (cyl.rms > 5e-4 * cyl.radius + 1e-6 * topo.diag || cyl.tilt > 0.03) continue;
    return cyl;
  }
  return null;
}

/**
 * Identify the face under triangle `seed`.
 * Returns { type: 'plane', tris, area, center, normal, facet }
 *      or { type: 'cylinder', tris, area, center, axis, radius, length, sweep, convex, rms }.
 */
export function pickFace(topo, seed) {
  if (seed < 0 || seed >= topo.nt || topo.triArea[seed] === 0) return null;
  const plane = planarFlood(topo, seed);
  const cyl = tryCylinder(topo, seed, plane);
  if (cyl) return cyl;
  plane.size = planeSize(topo, plane);
  return plane;
}

/**
 * Length and width of a flat face: its smallest enclosing rectangle.
 * Returns { length, width, corners: [4 points] } with length >= width.
 */
export function planeSize(topo, plane) {
  const n = plane.normal;
  const u = norm(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const v = cross(n, u);
  const seen = new Set();
  const pts = [];
  for (const t of plane.tris) {
    for (let k = 0; k < 3; k++) {
      const w = topo.tw[3 * t + k];
      if (seen.has(w)) continue;
      seen.add(w);
      const p = cornerPos(topo, 3 * t + k);
      pts.push([dot(p, u), dot(p, v)]);
    }
  }
  // convex hull (monotone chain)
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const hull = [];
  for (const p of pts) {
    while (hull.length >= 2 && turn(hull[hull.length - 2], hull[hull.length - 1], p) <= 0) hull.pop();
    hull.push(p);
  }
  const lower = hull.length + 1;
  for (let i = pts.length - 2; i >= 0; i--) {
    const p = pts[i];
    while (hull.length >= lower && turn(hull[hull.length - 2], hull[hull.length - 1], p) <= 0) hull.pop();
    hull.push(p);
  }
  hull.pop();
  if (hull.length < 3) return null;
  // smallest rectangle: one side always lies along a hull edge
  let best = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l === 0) continue;
    const ex = [(b[0] - a[0]) / l, (b[1] - a[1]) / l], ey = [-ex[1], ex[0]];
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of hull) {
      const x = p[0] * ex[0] + p[1] * ex[1], y = p[0] * ey[0] + p[1] * ey[1];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    const area = (x1 - x0) * (y1 - y0);
    if (!best || area < best.area * (1 - 1e-9)) best = { area, ex, ey, x0, x1, y0, y1 };
  }
  const d = dot(n, plane.center);
  const at = (x, y) => {
    const pu = x * best.ex[0] + y * best.ey[0], pv = x * best.ex[1] + y * best.ey[1];
    return add(add(mul(u, pu), mul(v, pv)), mul(n, d));
  };
  const w = best.x1 - best.x0, h = best.y1 - best.y0;
  return {
    length: Math.max(w, h),
    width: Math.min(w, h),
    corners: [at(best.x0, best.y0), at(best.x1, best.y0), at(best.x1, best.y1), at(best.x0, best.y1)],
  };
}

// ------------------------------------------------------- face-to-face relation

const PAR = Math.sin(0.5 * DEG); // "parallel / perpendicular" tolerance

/**
 * Relation between two picked faces. Returns
 * { kind, distance?, angle?, p1?, p2?, note, extra? } where p1-p2 is the segment to draw.
 */
export function relateFaces(A, B) {
  if (A.type === 'plane' && B.type === 'plane') {
    const c = dot(A.normal, B.normal);
    const sinA = len(cross(A.normal, B.normal));
    if (sinA < PAR) {
      const d = dot(sub(B.center, A.center), A.normal);
      return { kind: 'distance', distance: Math.abs(d), p1: A.center, p2: add(A.center, mul(A.normal, d)), note: 'parallel faces' };
    }
    return { kind: 'angle', angle: Math.acos(Math.max(-1, Math.min(1, c))) / DEG, p1: A.center, p2: B.center, note: 'angle between face normals' };
  }
  if (A.type === 'cylinder' && B.type === 'cylinder') {
    const sinA = len(cross(A.axis, B.axis));
    const w = sub(B.center, A.center);
    if (sinA < PAR) {
      const perp = sub(w, mul(A.axis, dot(w, A.axis)));
      const d = len(perp);
      if (d < 1e-6 * Math.max(A.radius, B.radius) + 1e-9) {
        return { kind: 'distance', distance: Math.abs(A.radius - B.radius), p1: A.center, p2: A.center, note: 'coaxial, radial gap' };
      }
      return { kind: 'distance', distance: d, p1: A.center, p2: add(A.center, perp), note: 'axis to axis', extra: { edgeGap: d - A.radius - B.radius } };
    }
    const n = norm(cross(A.axis, B.axis));
    const d = dot(w, n);
    // closest points on the two axis lines
    const a1 = A.axis, a2 = B.axis, b = dot(a1, a2), d1 = dot(a1, w), d2 = dot(a2, w), den = 1 - b * b;
    const s = (d1 - b * d2) / den, t = (b * d1 - d2) / den;
    return {
      kind: 'angle', angle: Math.asin(Math.min(1, sinA)) / DEG, distance: Math.abs(d),
      p1: add(A.center, mul(a1, s)), p2: add(B.center, mul(a2, t)), note: 'angle between axes',
    };
  }
  const P = A.type === 'plane' ? A : B;
  const C = A.type === 'plane' ? B : A;
  const s = Math.abs(dot(P.normal, C.axis));
  if (s < PAR) {
    const d = dot(sub(P.center, C.center), P.normal);
    return {
      kind: 'distance', distance: Math.abs(d), p1: C.center, p2: add(C.center, mul(P.normal, d)),
      note: 'axis to face', extra: { surfaceGap: Math.abs(d) - C.radius },
    };
  }
  return { kind: 'angle', angle: Math.asin(Math.min(1, s)) / DEG, p1: C.center, p2: P.center, note: s > Math.cos(0.5 * DEG) ? 'axis perpendicular to face' : 'angle between axis and face' };
}

// ------------------------------------------------------------------- 3 points

/** Circle through three points: { center, radius, normal } or null when collinear. */
export function circleFrom3(p1, p2, p3) {
  const a = sub(p2, p1), b = sub(p3, p1);
  const n = cross(a, b);
  const n2 = dot(n, n);
  if (n2 < 1e-20 * dot(a, a) * dot(b, b) || n2 === 0) return null;
  const t = add(mul(cross(n, a), dot(b, b)), mul(cross(b, n), dot(a, a)));
  const center = add(p1, mul(t, 1 / (2 * n2)));
  return { center, radius: len(sub(center, p1)), normal: norm(n) };
}

/** Closest point to p on segment ab. */
export function closestOnSegment(p, a, b) {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2)) : 0;
  return add(a, mul(ab, t));
}
