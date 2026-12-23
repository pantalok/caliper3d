// Builds dist/: the app as plain web pages (for GitHub Pages or any static host).
// Everything still runs in the visitor's browser; only the folder list and path box need the local server.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const nm = (p) => path.join(root, 'node_modules', p);
const copy = (from, to) => {
  fs.mkdirSync(path.dirname(path.join(dist, to)), { recursive: true });
  fs.copyFileSync(from, path.join(dist, to));
};

fs.rmSync(dist, { recursive: true, force: true });
fs.cpSync(path.join(root, 'public'), dist, { recursive: true });
copy(path.join(root, 'samples/plate-with-hole.stl'), 'samples/plate-with-hole.stl');
// The demo page: the video and its step pictures, playable straight from the hosted site (demo.html).
for (const f of ['demo.html', 'demo.mp4', ...fs.readdirSync(path.join(root, 'docs/demo')).map((n) => `demo/${n}`)]) copy(path.join(root, 'docs', f), f);

for (const f of ['build/three.module.js', 'build/three.core.js', 'examples/jsm/controls/OrbitControls.js', 'examples/jsm/loaders/STLLoader.js', 'examples/jsm/lines/LineSegments2.js', 'examples/jsm/lines/LineSegmentsGeometry.js', 'examples/jsm/lines/LineMaterial.js', 'LICENSE']) copy(nm(`three/${f}`), `vendor/three/${f}`);
for (const f of ['build/index.module.js', 'LICENSE']) copy(nm(`three-mesh-bvh/${f}`), `vendor/three-mesh-bvh/${f}`);
for (const f of ['occt-import-js.js', 'occt-import-js.wasm', 'license.occt-import-js.txt', 'license.occt.txt']) copy(nm(`occt-import-js/dist/${f}`), `vendor/occt/${f}`);
for (const f of ['libheif-bundle.mjs', 'LICENSE']) copy(nm(`libheif-js/libheif-wasm/${f}`), `vendor/heif/${f}`);
fs.writeFileSync(path.join(dist, '.nojekyll'), '');
// The page asks for api/config to see whether the local server is there; this answers "no" without a 404.
fs.mkdirSync(path.join(dist, 'api'), { recursive: true });
fs.writeFileSync(path.join(dist, 'api/config'), 'hosted\n');

let bytes = 0;
for (const f of fs.readdirSync(dist, { recursive: true })) {
  const st = fs.statSync(path.join(dist, f));
  if (st.isFile()) bytes += st.size;
}
console.log(`dist/ ready (${(bytes / 1e6).toFixed(1)} MB)`);
