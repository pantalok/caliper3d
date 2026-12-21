#!/usr/bin/env node
// Caliper3D: tiny local server. No dependencies beyond Node itself.
//   node server.js [file-or-folder] [--port 8377] [--no-open]
// It only listens on 127.0.0.1 and only hands out 3D model files and pictures.
// The only things it writes are a job file and its hand-off package, inside the picture folder you opened as a job.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MODEL_EXT = new Set(['.stl', '.step', '.stp', '.iges', '.igs', '.brep', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.heic', '.heif']);
const HEIC = new Set(['.heic', '.heif']);
const PIC_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.heic', '.heif']);
const JOB_FILE = 'caliper-job.json';
const CACHE = path.join(os.tmpdir(), 'caliper3d-cache');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp',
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
const STARTED = Date.now();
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
      entries.push({ name: d.name, type: 'file', size, pic: PIC_EXT.has(path.extname(d.name).toLowerCase()) });
    }
  }
  entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.type === 'dir' ? -1 : 1));
  const parent = path.dirname(dir);
  return { dir, parent: parent === dir ? null : parent, entries, hasJob: fs.existsSync(path.join(dir, JOB_FILE)) };
}

/**
 * A JPEG copy of a picture, made with the macOS `sips` tool and kept in the temp folder:
 * used for HEIC photos (most browsers cannot read them) and for small thumbnails.
 */
function jpegCopy(file, max) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'darwin') return reject(new Error('needs macOS'));
    const st = fs.statSync(file);
    const out = path.join(CACHE, crypto.createHash('sha1').update(`${file}|${st.size}|${st.mtimeMs}|${max}`).digest('hex') + '.jpg');
    if (fs.existsSync(out)) return resolve(out);
    fs.mkdirSync(CACHE, { recursive: true });
    const tmp = `${out}.${process.pid}.${Date.now()}.tmp.jpg`;
    const a = ['-s', 'format', 'jpeg', '-s', 'formatOptions', max ? '75' : '92'];
    if (max) a.push('-Z', String(max));
    execFile('/usr/bin/sips', [...a, file, '--out', tmp], (err) => {
      if (err || !fs.existsSync(tmp)) return reject(new Error('could not convert the picture'));
      fs.renameSync(tmp, out);
      resolve(out);
    });
  });
}
/** What a job may write inside its folder: the job file and the zipped package. */
const SAVE_NAME = /^(caliper-job\.json|[\w-]{1,80}-cad-package\.zip)$/;

/** Pictures in a folder and in the folders inside it (two levels down), as paths from that folder. */
function listPics(dirArg) {
  const dir = expand(dirArg);
  const out = [];
  const walk = (rel, depth) => {
    for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (d.name.startsWith('.') || d.name === 'node_modules') continue;
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) { if (depth < 2) walk(r, depth + 1); }
      else if (d.isFile() && PIC_EXT.has(path.extname(d.name).toLowerCase())) out.push(r);
    }
  };
  walk('', 0);
  out.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return { dir, pics: out.slice(0, 500), hasJob: fs.existsSync(path.join(dir, JOB_FILE)) };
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
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'POST' && url.pathname === '/api/save') {
    // The extra header cannot be sent by a plain form or a cross-site script.
    if (req.headers['x-caliper'] !== '1') return json(res, 403, { error: 'Forbidden' });
    const name = url.searchParams.get('name') || '';
    let dir;
    try {
      dir = expand(url.searchParams.get('dir') || '');
      if (!SAVE_NAME.test(name) || name.includes('..')) throw new Error('That file name is not allowed');
      if (!fs.statSync(dir).isDirectory()) throw new Error('Not a folder');
      if (name !== JOB_FILE && !fs.existsSync(path.join(dir, JOB_FILE))) throw new Error('This folder has no job yet');
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 400e6) req.destroy();
      else chunks.push(c);
    });
    req.on('end', () => {
      try {
        const file = path.join(dir, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(`${file}.part`, Buffer.concat(chunks));
        fs.renameSync(`${file}.part`, file);
        json(res, 200, { path: file });
      } catch (e) {
        json(res, 500, { error: e.message });
      }
    });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end();
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400);
    res.end();
    return;
  }

  if (pathname === '/api/config') return json(res, 200, { startDir, home: os.homedir(), given: !!target, started: STARTED });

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
    const ext = path.extname(abs).toLowerCase();
    const max = Math.min(2000, Math.max(0, Number(url.searchParams.get('max')) || 0));
    if (PIC_EXT.has(ext) && (HEIC.has(ext) || max)) {
      jpegCopy(abs, max).then(
        (jpg) => sendFile(res, jpg, { 'Cache-Control': 'no-store' }),
        (e) => (HEIC.has(ext) ? json(res, 415, { error: `HEIC photos can only be opened on a Mac (${e.message}). Convert them to JPG first.` }) : sendFile(res, abs, { 'Cache-Control': 'no-store' })),
      );
      return;
    }
    return sendFile(res, abs, { 'Cache-Control': 'no-store' });
  }

  if (pathname === '/api/pics') {
    try {
      return json(res, 200, listPics(url.searchParams.get('dir') || startDir));
    } catch (e) {
      return json(res, 400, { error: e.code === 'ENOENT' ? 'Folder not found' : e.message });
    }
  }

  if (pathname === '/api/job') {
    const file = path.join(expand(url.searchParams.get('dir') || ''), JOB_FILE);
    if (!fs.existsSync(file)) return json(res, 200, { job: null });
    try {
      return json(res, 200, { job: JSON.parse(fs.readFileSync(file, 'utf8')) });
    } catch {
      return json(res, 500, { error: `${JOB_FILE} in that folder is damaged` });
    }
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
