#!/usr/bin/env node
// Fetches the CAD engine used by the Chat tab's "build CAD files" level: the official OpenSCAD
// WebAssembly build from openscad.org. One pinned version, checked against a pinned SHA-256 before
// it is unpacked into vendor/openscad/. Run once:  npm run cad-engine
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const VERSION = '2026.12.21';
const SHA256 = 'b78c239aad450fff6fd40274b1d370cc8fbd05071385639517e0475a7b8e964c';
const URL_ = `https://files.openscad.org/snapshots/OpenSCAD-${VERSION}-WebAssembly-web.zip`;
const WANT = ['openscad.js', 'openscad.wasm'];
const dest = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'openscad');

/** The files of a zip archive, by name (read from its central directory). */
function unzip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('Not a zip file');
  const out = {};
  let p = buf.readUInt32LE(e + 16);
  for (let n = buf.readUInt16LE(e + 10); n > 0; n--) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extra = buf.readUInt16LE(p + 30), comment = buf.readUInt16LE(p + 32), at = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    const data = buf.subarray(start, start + size);
    out[name] = method === 0 ? data : zlib.inflateRawSync(data);
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

if (WANT.every((f) => fs.existsSync(path.join(dest, f))) && fs.existsSync(path.join(dest, 'VERSION')) && fs.readFileSync(path.join(dest, 'VERSION'), 'utf8').trim() === VERSION) {
  console.log(`OpenSCAD ${VERSION} is already in ${dest}`);
  process.exit(0);
}
console.log(`Downloading ${URL_}`);
const r = await fetch(URL_);
if (!r.ok) {
  console.error(`Download failed (${r.status}). openscad.org keeps its snapshot builds for about a year; if this one is gone, set VERSION and SHA256 in ${fileURLToPath(import.meta.url)} to a newer "WebAssembly-web" build listed at https://files.openscad.org/snapshots/`);
  process.exit(1);
}
const zip = Buffer.from(await r.arrayBuffer());
const sum = crypto.createHash('sha256').update(zip).digest('hex');
if (sum !== SHA256) {
  console.error(`The download does not match the expected checksum, so it was not unpacked.\n  expected ${SHA256}\n  got      ${sum}`);
  process.exit(1);
}
const files = unzip(zip);
fs.mkdirSync(dest, { recursive: true });
for (const f of WANT) {
  if (!files[f]) { console.error(`The archive has no ${f}`); process.exit(1); }
  fs.writeFileSync(path.join(dest, f), files[f]);
}
fs.writeFileSync(path.join(dest, 'package.json'), '{ "type": "module" }\n');
fs.writeFileSync(path.join(dest, 'VERSION'), `${VERSION}\n`);
console.log(`OpenSCAD ${VERSION} is ready in ${dest}`);
