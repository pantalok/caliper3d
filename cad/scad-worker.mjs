// Runs OpenSCAD once, entirely in memory. Started by cad-mcp.mjs with Node's permission model on,
// so this process can read the engine's own files and nothing else, write nothing and start nothing.
// In (stdin, JSON):  { engine: dir, files: { 'name.scad': text, … }, main: 'name.scad', defs?: ['name=value', …] }
// Out (stdout, JSON): { ok, log, stl? (base64, binary STL) }
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const job = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const log = [];
const say = (s) => { if (log.length < 400) log.push(String(s).slice(0, 500)); };
let ok = false, stl;
try {
  const { default: OpenSCAD } = await import(pathToFileURL(path.join(job.engine, 'openscad.js')).href);
  const scad = await OpenSCAD({ noInitialRun: true, wasmBinary: fs.readFileSync(path.join(job.engine, 'openscad.wasm')), print: say, printErr: say });
  scad.FS.mkdir('/work');
  for (const [name, text] of Object.entries(job.files)) scad.FS.writeFile(`/work/${name}`, text);
  scad.FS.chdir('/work');
  let code;
  try { code = scad.callMain([`/work/${job.main}`, '-o', '/out.stl', '--export-format', 'binstl', ...(job.defs || []).flatMap((d) => ['-D', d])]); } catch (e) { code = 1; say(`ERROR: the engine stopped: ${e?.message || e}`); }
  if (code === 0) { stl = Buffer.from(scad.FS.readFile('/out.stl')).toString('base64'); ok = true; }
} catch (e) {
  say(`ERROR: ${e?.message || e}`);
}
process.stdout.write(JSON.stringify({ ok, log: log.join('\n'), stl }));
