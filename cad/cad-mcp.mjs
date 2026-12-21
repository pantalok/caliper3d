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

/** Build <design>/<file> into an STL of the same name. Resolves to the text shown to the chat. */
export function build(design, file) {
  return new Promise((resolve) => {
    if (typeof file !== 'string' || !NAME.test(file)) return resolve({ bad: true, text: 'Give the name of a .scad file directly in the design folder, for example "ring.scad" (no folders in the name).' });
    if (!engineReady()) return resolve({ bad: true, text: 'The CAD engine is not installed. Tell the user to run "npm run cad-engine" in the Caliper3D folder once.' });
    const files = {};
    try {
      // every OpenSCAD file of the folder goes along, so include <…> and use <…> between them work
      for (const f of fs.readdirSync(design)) if (NAME.test(f) && fs.statSync(path.join(design, f)).size < 2e6) files[f] = fs.readFileSync(path.join(design, f), 'utf8');
    } catch (e) {
      return resolve({ bad: true, text: `Could not read the design folder: ${e.message}` });
    }
    if (!(file in files)) return resolve({ bad: true, text: `There is no ${file} in the design folder. It has: ${Object.keys(files).join(', ') || 'no .scad files yet'}.` });
    const major = +process.versions.node.split('.')[0];
    if (major < 20) return resolve({ bad: true, text: 'Building needs Node.js 20 or newer on this computer.' });
    // the engine process may read its own code and nothing else; no writing, no other programs, no add-ons
    const child = spawn(process.execPath, [major >= 24 ? '--permission' : '--experimental-permission', `--allow-fs-read=${WORKER}`, `--allow-fs-read=${ENGINE}`, '--no-warnings', WORKER],
      { stdio: ['pipe', 'pipe', 'pipe'], env: {}, cwd: ENGINE });
    let out = '', err = '', late = false;
    const timer = setTimeout(() => { late = true; child.kill('SIGKILL'); }, LIMIT_MS);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ bad: true, text: `Could not start the CAD engine: ${e.message}` }); });
    child.on('close', () => {
      clearTimeout(timer);
      if (late) return resolve({ bad: true, text: `Stopped: the design took longer than ${LIMIT_MS / 1000} s to build. Make it simpler (lower $fn, fewer repeated shapes).` });
      let r;
      try { r = JSON.parse(out); } catch { return resolve({ bad: true, text: `The CAD engine stopped without a result. ${err.trim().split('\n').pop() || ''}` }); }
      const log = r.log.split('\n').filter((l) => !/localization|^\s*$/.test(l)).map((l) => l.replaceAll('/work/', '')).slice(-40).join('\n');
      if (!r.ok || !r.stl) return resolve({ bad: true, text: `${file} did not build. Nothing was written.\n\n${log}` });
      const stl = Buffer.from(r.stl, 'base64'), name = file.replace(/\.scad$/, '.stl');
      try { fs.writeFileSync(path.join(design, name), stl); } catch (e) { return resolve({ bad: true, text: `Built, but the STL could not be saved: ${e.message}` }); }
      const m = measure(stl);
      resolve({ text: `Wrote ${name} (${m.n} triangles).\nOverall size: ${mm(m.hi[0] - m.lo[0])} x ${mm(m.hi[1] - m.lo[1])} x ${mm(m.hi[2] - m.lo[2])} mm (X ${mm(m.lo[0])} to ${mm(m.hi[0])}, Y ${mm(m.lo[1])} to ${mm(m.hi[1])}, Z ${mm(m.lo[2])} to ${mm(m.hi[2])}).\nVolume of material: ${mm(m.vol / 1000)} cm3.\nCheck these numbers against the sizes you meant.\n\n${log}` });
    });
    child.stdin.end(JSON.stringify({ engine: ENGINE, files, main: file }));
  });
}

const TOOL = {
  name: 'build',
  description: 'Build an OpenSCAD file from the design folder into an STL with the same name in that folder (ring.scad -> ring.stl). Returns the overall size and volume of the result, or the errors to fix. Other .scad files of the design folder can be pulled in with include <name.scad> or use <name.scad>. text() is not available (no fonts).',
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
