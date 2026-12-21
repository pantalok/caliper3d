#!/usr/bin/env node
// The one tool the Chat tab's "build CAD files" level adds: turn an OpenSCAD file in the job's
// design folder into an STL next to it. Speaks MCP (JSON-RPC, one message per line) on stdin/stdout.
// It runs nothing but the OpenSCAD engine, in a separate locked-down process (see scad-worker.mjs).
//   node cad-mcp.mjs <design folder>
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ENGINE = path.join(here, '..', 'vendor', 'openscad');
export const engineReady = () => fs.existsSync(path.join(ENGINE, 'openscad.js')) && fs.existsSync(path.join(ENGINE, 'openscad.wasm'));
const WORKER = path.join(here, 'scad-worker.mjs');
const NAME = /^[\w][\w .-]{0,80}\.scad$/;
const LIMIT_MS = 180000;

/** Size and volume of a binary STL. */
function measure(buf) {
  const n = buf.readUInt32LE(80), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let vol = 0;
  for (let i = 0, p = 84; i < n; i++, p += 50) {
    const v = [];
    for (let k = 0; k < 9; k++) v.push(buf.readFloatLE(p + 12 + k * 4));
    for (let k = 0; k < 9; k++) { lo[k % 3] = Math.min(lo[k % 3], v[k]); hi[k % 3] = Math.max(hi[k % 3], v[k]); }
    vol += (v[0] * (v[4] * v[8] - v[5] * v[7]) - v[1] * (v[3] * v[8] - v[5] * v[6]) + v[2] * (v[3] * v[7] - v[4] * v[6])) / 6;
  }
  return { n, lo, hi, vol: Math.abs(vol) };
}
const mm = (x) => (Math.round(x * 100) / 100).toString();

/** Run the engine once on a set of OpenSCAD files. Resolves to { ok, log, stl } or { fail: text }. */
function run(files, main, defs = []) {
  return new Promise((resolve) => {
    const major = +process.versions.node.split('.')[0];
    // the engine process may read its own code and nothing else; no writing, no other programs, no add-ons
    const child = spawn(process.execPath, [major >= 24 ? '--permission' : '--experimental-permission', `--allow-fs-read=${WORKER}`, `--allow-fs-read=${ENGINE}`, '--no-warnings', WORKER],
      { stdio: ['pipe', 'pipe', 'pipe'], env: {}, cwd: ENGINE });
    let out = '', err = '', late = false;
    const timer = setTimeout(() => { late = true; child.kill('SIGKILL'); }, LIMIT_MS);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ fail: `Could not start the CAD engine: ${e.message}` }); });
    child.on('close', () => {
      clearTimeout(timer);
      if (late) return resolve({ fail: `Stopped: the design took longer than ${LIMIT_MS / 1000} s to build. Make it simpler (lower $fn, fewer repeated shapes).` });
      let r;
      try { r = JSON.parse(out); } catch { return resolve({ fail: `The CAD engine stopped without a result. ${err.trim().split('\n').pop() || ''}` }); }
      r.log = r.log.split('\n').filter((l) => !/localization|^\s*$/.test(l)).map((l) => l.replaceAll('/work/', '')).slice(-40).join('\n');
      resolve(r);
    });
    child.stdin.end(JSON.stringify({ engine: ENGINE, files, main, defs }));
  });
}

const UNIT = { mm: 1, cm: 10, m: 1000, in: 25.4 };
const SIDES = [['-x', '−X'], ['+x', '+X'], ['-y', '−Y'], ['+y', '+Y'], ['-z', 'below'], ['+z', 'above']];
/**
 * How a freshly built part sits among the parts of the job's 3D layout: for each of them, whether the new part
 * cuts into it and how much room it leaves on every side. The same checks the layout view shows the user.
 */
export async function fitReport(design, name, stl) {
  try {
    const jobDir = path.dirname(design), job = JSON.parse(fs.readFileSync(path.join(jobDir, 'caliper-job.json'), 'utf8'));
    const items = (job.scene?.items || []).filter((i) => i.pos && typeof i.file === 'string' && /\.stl$/i.test(i.file));
    const mine = items.find((i) => i.file === `design/${name}`), others = items.filter((i) => i !== mine);
    if (!others.length) return '';
    const { makeBody, poseMatrix, collide, gaps } = await import('../public/js/fit.js');
    const { STLLoader } = await import('three/addons/loaders/STLLoader.js');
    const body = (buf, unit) => {
      const p = new STLLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)).attributes.position.array, k = UNIT[unit] || 1;
      return makeBody(k === 1 ? p : p.map((x) => x * k));
    };
    const built = body(stl), mB = poseMatrix(mine || {}), L = ['', 'Fit in the 3D layout, against the parts as the user placed them:'];
    let bad = 0;
    for (const it of others) {
      const file = path.resolve(jobDir, it.file);
      if (!file.startsWith(jobDir + path.sep) || !fs.existsSync(file) || fs.statSync(file).size > 150e6) continue;
      const A = body(fs.readFileSync(file), it.unit), mA = poseMatrix(it), c = collide(A, mA, built, mB), what = it.role === 'make' ? ' (another part being designed)' : '';
      if (c.hit) { bad++; L.push(`- ${it.name}${what}: OVERLAPS by ${mm(c.depth)} mm${c.at ? ` near [${c.at.map(mm).join(', ')}]` : ''}. The new part cuts into it there.`); continue; }
      const g = gaps(A, mA, built, mB), far = Object.values(g).every((v) => v === null);
      if (far) { L.push(`- ${it.name}${what}: no overlap; the new part is nowhere straight beside, above or below it.`); continue; }
      L.push(`- ${it.name}${what}: no overlap. Room from it to the new part: ${SIDES.map(([d, l]) => `${l} ${g[d] === null ? 'open' : g[d] < 0.005 ? '0 (touching)' : `${mm(g[d])} mm`}`).join(', ')}.`);
    }
    if (L.length === 2) return '';
    L.push(bad ? `${bad} overlap${bad > 1 ? 's' : ''}: this part does not fit yet. Change the design and build again.` : 'Nothing overlaps. Check that every gap is what you meant (a part with room below it and nothing to rest on will fall).');
    return L.join('\n');
  } catch (e) {
    return `\n(The fit in the 3D layout could not be checked: ${e.message})`;
  }
}

/** Build <design>/<file> into an STL of the same name. Resolves to the text shown to the chat. */
export async function build(design, file) {
  if (typeof file !== 'string' || !NAME.test(file)) return { bad: true, text: 'Give the name of a .scad file directly in the design folder, for example "ring.scad" (no folders in the name).' };
  if (!engineReady()) return { bad: true, text: 'The CAD engine is not installed. Tell the user to run "npm run cad-engine" in the Caliper3D folder once.' };
  const files = {};
  try {
    // every OpenSCAD file of the folder goes along, so include <…> and use <…> between them work
    for (const f of fs.readdirSync(design)) if (NAME.test(f) && fs.statSync(path.join(design, f)).size < 2e6) files[f] = fs.readFileSync(path.join(design, f), 'utf8');
  } catch (e) {
    return { bad: true, text: `Could not read the design folder: ${e.message}` };
  }
  if (!(file in files)) return { bad: true, text: `There is no ${file} in the design folder. It has: ${Object.keys(files).join(', ') || 'no .scad files yet'}.` };
  if (+process.versions.node.split('.')[0] < 20) return { bad: true, text: 'Building needs Node.js 20 or newer on this computer.' };
  const r = await run(files, file);
  if (r.fail) return { bad: true, text: r.fail };
  if (!r.ok || !r.stl) return { bad: true, text: `${file} did not build. Nothing was written.\n\n${r.log}` };
  const stl = Buffer.from(r.stl, 'base64'), name = file.replace(/\.scad$/, '.stl');
  try { fs.writeFileSync(path.join(design, name), stl); } catch (e) { return { bad: true, text: `Built, but the STL could not be saved: ${e.message}` }; }
  const m = measure(stl);
  let text = `Wrote ${name} (${m.n} triangles).\nOverall size: ${mm(m.hi[0] - m.lo[0])} x ${mm(m.hi[1] - m.lo[1])} x ${mm(m.hi[2] - m.lo[2])} mm (X ${mm(m.lo[0])} to ${mm(m.hi[0])}, Y ${mm(m.lo[1])} to ${mm(m.hi[1])}, Z ${mm(m.lo[2])} to ${mm(m.hi[2])}).\nVolume of material: ${mm(m.vol / 1000)} cm3.\nCheck these numbers against the sizes you meant.`;
  const fit = await fitReport(design, name, stl);
  if (fit) text += `\n${fit}`;
  // A file that has a "for_print" switch is built a second time with it on: the same part turned the way it prints.
  if (/\bfor_print\s*=/.test(files[file])) {
    const p = await run(files, file, ['for_print=true']), pname = file.replace(/\.scad$/, '.print.stl');
    if (p.ok && p.stl) {
      const ps = Buffer.from(p.stl, 'base64'), pm = measure(ps);
      try { fs.writeFileSync(path.join(design, pname), ps); text += `\n\nAlso wrote ${pname}, the same part with for_print = true, for the slicer: ${mm(pm.hi[0] - pm.lo[0])} x ${mm(pm.hi[1] - pm.lo[1])} x ${mm(pm.hi[2] - pm.lo[2])} mm, lowest point at Z ${mm(pm.lo[2])}.`; } catch (e) { text += `\n\n${pname} could not be saved: ${e.message}`; }
    } else text += `\n\nWith for_print = true the file did not build, so ${pname} was not written:\n${p.fail || p.log}`;
  }
  return { text: `${text}\n\n${r.log}` };
}

const TOOL = {
  name: 'build',
  description: 'Build an OpenSCAD file from the design folder into an STL with the same name in that folder (ring.scad -> ring.stl). Returns the overall size and volume of the result, or the errors to fix. When the job has a 3D layout it also returns how the new part fits the parts placed there: overlaps and the room on every side. Other .scad files of the design folder can be pulled in with include <name.scad> or use <name.scad>. text() is not available (no fonts).',
  inputSchema: { type: 'object', properties: { file: { type: 'string', description: 'Name of the .scad file in the design folder, e.g. "ring.scad"' } }, required: ['file'] },
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const design = path.resolve(process.argv[2] || '.');
  const reply = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
  readline.createInterface({ input: process.stdin }).on('line', async (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.id === undefined) return; // a notification
    if (m.method === 'initialize') reply(m.id, { protocolVersion: m.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'caliper3d-cad', version: '1' } });
    else if (m.method === 'tools/list') reply(m.id, { tools: [TOOL] });
    else if (m.method === 'tools/call' && m.params?.name === 'build') {
      const r = await build(design, m.params.arguments?.file);
      reply(m.id, { content: [{ type: 'text', text: r.text }], isError: !!r.bad });
    } else if (m.method === 'ping') reply(m.id, {});
    else process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Unknown method' } })}\n`);
  });
}
