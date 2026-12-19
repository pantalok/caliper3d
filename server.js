#!/usr/bin/env node
// Caliper3D: tiny local server. No dependencies beyond Node itself.
//   node server.js [file-or-folder] [--port 8377] [--no-open]
// It only listens on 127.0.0.1 and only hands out 3D model files.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MODEL_EXT = new Set(['.stl', '.step', '.stp', '.iges', '.igs', '.brep', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
};
// Libraries sit in this folder's node_modules, or one level up when installed through npx.
function pkgDir(name) {
  for (let dir = ROOT; ; dir = path.dirname(dir)) {
    const p = path.join(dir, 'node_modules', name);
    if (fs.existsSync(p)) return p;
    if (path.dirname(dir) === dir) {
      console.error(`Missing library "${name}". Run: npm install`);
      process.exit(1);
    }
  }
}
const STATIC = [
  ['/vendor/three/', pkgDir('three')],
  ['/vendor/three-mesh-bvh/', pkgDir('three-mesh-bvh')],
  ['/vendor/occt/', path.join(pkgDir('occt-import-js'), 'dist')],
  ['/samples/', path.join(ROOT, 'samples')],
  ['/', path.join(ROOT, 'public')],
];

// ---- arguments
const args = process.argv.slice(2);
let port = 8377;
let autoOpen = true;
let target = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--port') port = Number(args[++i]) || port;
  else if (args[i] === '--no-open') autoOpen = false;
  else if (!args[i].startsWith('--')) target = args[i];
}
let startDir = process.cwd();
let startFile = null;
if (target) {
  const abs = path.resolve(target.replace(/^~(?=\/|$)/, os.homedir()));
  try {
    const st = fs.statSync(abs);
    if (st.isDirectory()) startDir = abs;
    else {
      startFile = abs;
      startDir = path.dirname(abs);
    }
  } catch {
    console.error(`Not found: ${abs}`);
    process.exit(1);
  }
}

// ---- helpers
function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
const expand = (p) => path.resolve(String(p).trim().replace(/^~(?=\/|$)/, os.homedir()));

function listDir(dirArg) {
  const dir = expand(dirArg || startDir);
  const entries = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.name.startsWith('.')) continue;
    let isDir = d.isDirectory();
    let isFile = d.isFile();
    if (d.isSymbolicLink()) {
      try {
        const st = fs.statSync(path.join(dir, d.name));
        isDir = st.isDirectory();
        isFile = st.isFile();
      } catch {
        continue;
      }
    }
    if (isDir) entries.push({ name: d.name, type: 'dir' });
    else if (isFile && MODEL_EXT.has(path.extname(d.name).toLowerCase())) {
      let size = 0;
      try {
        size = fs.statSync(path.join(dir, d.name)).size;
      } catch {}
      entries.push({ name: d.name, type: 'file', size });
    }
  }
  entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.type === 'dir' ? -1 : 1));
  const parent = path.dirname(dir);
  return { dir, parent: parent === dir ? null : parent, entries };
}

function sendFile(res, file, extraHeaders = {}) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const stream = fs.createReadStream(file);
    stream.on('open', () => {
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Content-Length': st.size,
        'Cache-Control': 'no-cache',
        ...extraHeaders,
      });
      stream.pipe(res);
    });
    stream.on('error', (e) => {
      if (res.headersSent) return res.destroy();
      const denied = e.code === 'EPERM' || e.code === 'EACCES';
      json(res, denied ? 403 : 500, { error: denied ? 'The system would not let this app read that file. Drag the file onto the page instead, or allow your terminal to access the folder in System Settings > Privacy & Security > Files and Folders.' : e.message });
    });
  });
}

const server = http.createServer((req, res) => {
  // Only answer requests addressed to this machine by its loopback name, and
  // never ones triggered by another website (blocks DNS-rebinding / CSRF reads).
  const host = (req.headers.host || '').replace(/:\d+$/, '');
  const site = req.headers['sec-fetch-site'];
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host) || (site && site !== 'same-origin' && site !== 'none')) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end();
    return;
  }
  const url = new URL(req.url, 'http://localhost');
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400);
    res.end();
    return;
  }

  if (pathname === '/api/config') return json(res, 200, { startDir, home: os.homedir() });

  if (pathname === '/api/list') {
    try {
      return json(res, 200, listDir(url.searchParams.get('dir')));
    } catch (e) {
      return json(res, 400, { error: e.code === 'ENOENT' ? 'Folder not found' : e.code === 'ENOTDIR' ? 'Not a folder' : e.message });
    }
  }

  if (pathname === '/api/file') {
    const p = url.searchParams.get('path');
    if (!p) return json(res, 400, { error: 'Missing path' });
    const abs = expand(p);
    if (!MODEL_EXT.has(path.extname(abs).toLowerCase())) return json(res, 400, { error: 'Not a supported file (STL, STEP, IGES, BREP, or a picture)' });
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return json(res, 404, { error: 'File not found' });
    return sendFile(res, abs, { 'Cache-Control': 'no-store' });
  }

  for (const [prefix, dir] of STATIC) {
    if (!pathname.startsWith(prefix)) continue;
    let rel = pathname.slice(prefix.length);
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    const file = path.join(dir, rel);
    if (file !== dir && !file.startsWith(dir + path.sep)) break;
    return sendFile(res, file);
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

let tries = 0;
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE' && tries++ < 20) server.listen(++port, '127.0.0.1');
  else {
    console.error(e.message);
    process.exit(1);
  }
});
server.on('listening', () => {
  const url = `http://localhost:${port}/` + (startFile ? `?file=${encodeURIComponent(startFile)}` : '');
  console.log(`Caliper3D running at ${url}`);
  console.log(`Browsing from ${startDir}   (Ctrl+C to stop)`);
  if (autoOpen) {
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
    const a = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
    try {
      spawn(cmd, a, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
    } catch {}
  }
});
server.listen(port, '127.0.0.1');
