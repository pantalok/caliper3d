#!/usr/bin/env node
// Caliper3D: tiny local server. No dependencies beyond Node itself.
//   node server.js [file-or-folder] [--port 8377] [--no-open]
// It only listens on 127.0.0.1 and only hands out 3D model files and pictures.
// The only things it writes are a job file, its hand-off package and the 3D parts you add to its layout (in "components"),
// all inside the folder you opened as a job.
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
const SHAPE_EXT = new Set(['.stl', '.step', '.stp', '.iges', '.igs', '.brep']);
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
  ['/vendor/heif/', path.join(pkgDir('libheif-js'), 'libheif-wasm')],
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
// ---- chat: talks to Claude through the Claude Code program on this computer, so it uses the
// sign-in (and subscription) the user already has there. No key is stored or handled here.
const CHAT_FILE = /^(BRIEF\.md|job\.json|assembly\.png|LAYOUT\.md|layout\.png|layout\.scad|photos\/(clean\/)?[\w-]{1,120}\.jpg)$/;
const CHAT_SYSTEM = `You are the design helper inside Caliper3D, a small app for preparing photos and hand measurements so that a 3D-printable part can be designed from them.

The current folder holds the user's job as it stands right now: BRIEF.md (read it first), job.json, assembly.png (a cross-section sketch of how the pieces connect, if there is one) and photos/ (the user's photos with their markings; photos/clean/ has unmarked copies). Look at the photos when a question depends on shape.

Your job in this chat: help the user get the job complete and unambiguous enough to design from. Point out what is missing or unclear, say exactly what to measure and how (with a caliper or ruler), sanity-check that the fits make sense, and answer questions about the design. NOTES.md is the text of the user's Notes tab as it is right now; it is newer than the notes section inside BRIEF.md.

@ACCESS@

Write for someone who is not a CAD expert: plain words, short answers, short bullet lists, one or two questions at a time. Sizes typed by the user are measured on the real object and are the truth; never read a size off a photo.`;
const APP_TABS = 'the Photos tab (box a part, the Size tool to type a measurement on the photo), the Assembly tab (pieces to make and how they connect) or the Notes tab (free notes for the designer)';
/** What the chat may do, told to it in words; the same limits are enforced by the tool permissions below. */
function chatSystem(can, dir, layout) {
  const access = can === 'read'
    ? `You cannot change the job yourself. When something needs changing, say where in the app to do it: ${APP_TABS}. If the user asks you to edit their notes or write files, tell them to set "Can" under the message box to "Edit notes and folder".`
    : `You can change the user's notes: edit NOTES.md in the current folder (Markdown: headings, bullet lists, bold) and the app puts your text into the Notes tab. Keep what the user wrote unless they ask you to replace it, and say in a line what you changed. You can read the user's own folder for this job, ${dir}, and you can create and edit files in its "design" folder, ${path.join(dir, DESIGN_DIR)} (for example an OpenSCAD .scad file or a written design plan); say which files you wrote. Nothing else can be changed by you: not the photos, not the other files in the current folder, and you cannot run programs. Boxes, sizes and connections are changed by the user in the app: ${APP_TABS}.`;
  const web = can === 'web' || can === 'make' ? '\n\nYou can search the web, for example for the published size of a standard part. Say where a number came from, and treat it as a hint: the user\'s own measurement wins.' : '';
  const make = can === 'make' || can === 'cad' ? `\n\nYou can make the CAD files yourself. Write the design as an OpenSCAD file in the design folder (millimetres; every size from the brief as a named variable at the top, with a comment saying where it came from; fit clearances as their own variables; $fn of 96 or more on round parts; the part lying the way it should be printed, flat on Z = 0, no supports where it can be avoided). Then call the build tool with the file name: it writes the STL next to it and tells you the overall size and volume, or the errors. Fix errors and build again, and compare the reported size with what you meant before you say it is done. text() does not work, so do not engrave labels; put the size in the file name instead (ring-miter-40.5.scad). The build tool is the only thing you can run. Do not design from sizes you had to guess: ask first, or build only the test pieces the user asked for. When done, say which STL files to open in Cura and what to check on the print.` : '';
  // a job with a 3D layout: real parts placed in one space, and new parts designed around them in that same space
  const lay = !layout ? '' : `\n\nThis job has a 3D layout: LAYOUT.md (read it after BRIEF.md) lists the 3D models of the real parts the user placed in one shared space, where each one sits, and how everything fits right now; layout.png shows it from four sides. The user sees that layout on screen next to this chat, can cut it open and read gaps off it, and moves the parts by hand. You cannot move parts: when something should sit elsewhere, say which part, which way and how far.${can === 'make' || can === 'cad' ? ` Design new parts in the layout's own coordinates, in the place where they belong among the user's parts, not at the origin and not laid down for printing: the app shows each STL you build inside the layout exactly where its numbers put it. Start the file with include <layout.scad> (it is in the design folder, rewritten from the layout before every message): it gives every part's box as NAME_min, NAME_max, NAME_size and a solid NAME_box(grow), with the names listed in LAYOUT.md. Take positions and sizes from those variables instead of typing numbers, so the design follows when the user moves a part. After every build the build tool reports how the new part fits each part of the layout: any overlap, and the room left on every side. An overlap means it does not fit: fix it and build again before you answer. Read the room numbers too: they must match the clearance you intended, and a part with room below it and nothing under it needs a ledge, posts or a floor to rest on. If a part does not print well the way it sits in the layout (a lid, for example), give the file a switch "for_print = false;" near the top and turn or move the part when it is true: the tool then also writes NAME.print.stl for the slicer. One .scad file per printed part. If you need a throwaway file to test or measure something, name it tmp-SOMETHING.scad: the app keeps those out of the layout; every other STL you build is shown to the user as a part.` : ''} The models are only as exact as whoever drew them, and they do not show cables, plugs that stick out or which side must stay reachable: ask about those before you rely on them.`;
  return CHAT_SYSTEM.replace('@ACCESS@', access + web + make) + lay;
}
const DESIGN_DIR = 'design', CHAT_LOG = 'chat-log.md';
const CHAT_MODELS = new Set(['fable', 'opus', 'sonnet', 'haiku']);
const CHAT_CAN = new Set(['read', 'edit', 'cad', 'web', 'make']);
const CAD_TOOL = path.join(ROOT, 'cad', 'cad-mcp.mjs'), CAD_ENGINE = path.join(ROOT, 'vendor', 'openscad', 'openscad.wasm');
function claudeBin() {
  const names = [process.env.CALIPER_CLAUDE, ...(process.env.PATH || '').split(path.delimiter).map((d) => path.join(d, 'claude')), path.join(os.homedir(), '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
  return names.find((f) => f && fs.existsSync(f)) || null;
}
const chatDir = (dir) => path.join(CACHE, `chat-${crypto.createHash('sha1').update(dir).digest('hex').slice(0, 16)}`);
function chatStatus(cb) {
  const bin = claudeBin();
  if (!bin) return cb({ installed: false, loggedIn: false });
  execFile(bin, ['auth', 'status', '--json'], { timeout: 15000 }, (err, out) => {
    let j = {};
    try { j = JSON.parse(out); } catch {}
    cb({ installed: true, cad: fs.existsSync(CAD_ENGINE), loggedIn: !!j.loggedIn, plan: j.subscriptionType || (j.authMethod === 'claude.ai' ? 'Claude' : j.authMethod) || '' });
  });
}
function body(req, max, cb) {
  const chunks = [];
  let size = 0;
  req.on('data', (c) => {
    size += c.length;
    if (size > max) req.destroy();
    else chunks.push(c);
  });
  req.on('end', () => cb(Buffer.concat(chunks)));
}
function chatRoute(req, res, url) {
  if (url.pathname === '/api/chat/status' && req.method === 'GET') return chatStatus((s) => json(res, 200, s));
  if (req.method !== 'POST' || req.headers['x-caliper'] !== '1') return json(res, 403, { error: 'Forbidden' });
  const bin = claudeBin();
  if (url.pathname === '/api/chat/login') {
    if (!bin) return json(res, 400, { error: 'Claude Code is not installed on this computer' });
    // opens the Claude sign-in page in the browser; the page polls /api/chat/status until it is done
    const c = spawn(bin, ['auth', 'login', '--claudeai'], { stdio: 'ignore', detached: true });
    c.on('error', () => {});
    c.unref();
    return json(res, 200, { started: true });
  }
  let dir;
  try {
    dir = expand(url.searchParams.get('dir') || '');
    if (!fs.existsSync(path.join(dir, JOB_FILE))) throw new Error('This folder has no job yet');
  } catch (e) {
    return json(res, 400, { error: e.message });
  }
  const ctx = chatDir(dir);
  if (url.pathname === '/api/chat/file') {
    const name = url.searchParams.get('name') || '';
    if (!CHAT_FILE.test(name)) return json(res, 400, { error: 'That file name is not allowed' });
    return body(req, 60e6, (buf) => {
      try {
        if (url.searchParams.get('reset')) fs.rmSync(ctx, { recursive: true, force: true });
        const file = path.join(ctx, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, buf);
        json(res, 200, { ok: true });
      } catch (e) {
        json(res, 500, { error: e.message });
      }
    });
  }
  if (url.pathname !== '/api/chat') return json(res, 404, { error: 'Not found' });
  if (!bin) return json(res, 400, { error: 'Claude Code is not installed on this computer' });
  body(req, 2e6, (buf) => {
    let msg;
    try {
      msg = JSON.parse(buf.toString('utf8'));
      if (typeof msg.text !== 'string' || !msg.text.trim()) throw new Error('Empty message');
      if (msg.session && !/^[0-9a-f-]{36}$/.test(msg.session)) throw new Error('Bad session');
      if (!fs.existsSync(path.join(ctx, 'BRIEF.md'))) throw new Error('The job has not been sent yet');
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
    const can = CHAT_CAN.has(msg.can) ? msg.can : 'read', edit = can !== 'read';
    const notesFile = path.join(ctx, 'NOTES.md'), notes = typeof msg.notes === 'string' ? msg.notes : '';
    let work, real;
    try {
      fs.writeFileSync(notesFile, notes);
      work = fs.realpathSync(ctx);
      real = fs.realpathSync(dir);
      if (edit) fs.mkdirSync(path.join(real, DESIGN_DIR), { recursive: true });
      // the layout as OpenSCAD variables goes into the design folder, where the designs that include it are built
      if (edit && fs.existsSync(path.join(work, 'layout.scad'))) fs.copyFileSync(path.join(work, 'layout.scad'), path.join(real, DESIGN_DIR, 'layout.scad'));
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
    // What it may do is fixed here, not by the model: no commands, no user settings or plugins, and nothing is ever asked
    // (anything not allowed below is refused). Reading: the job copy, and the job folder when editing is on.
    // Writing: only NOTES.md in the copy and the "design" folder of the job, so photos and the job file stay as they are.
    const tools = ['Read'], allow = ['Read'];
    if (edit) { tools.push('Edit', 'Write'); allow.push(`Edit(/${path.join(work, 'NOTES.md')})`, `Edit(/${path.join(real, DESIGN_DIR)}/**)`); }
    if (can === 'web' || can === 'make') { tools.push('WebSearch', 'WebFetch'); allow.push('WebSearch', 'WebFetch'); }
    // building CAD files: one extra tool that runs the OpenSCAD engine on a file of the design folder (cad/cad-mcp.mjs); still no commands
    const mcp = can === 'make' || can === 'cad' ? { mcpServers: { cad: { command: process.execPath, args: [CAD_TOOL, path.join(real, DESIGN_DIR)] } } } : null;
    if (mcp && !fs.existsSync(CAD_ENGINE)) return json(res, 400, { error: 'The CAD engine is not installed yet. Run "npm run cad-engine" once in the Caliper3D folder, or pick another "Can" level.' });
    if (mcp) allow.push('mcp__cad__build');
    const designDir = path.join(real, DESIGN_DIR), seen = (() => { const m = {}; try { for (const f of fs.readdirSync(designDir)) m[f] = fs.statSync(path.join(designDir, f)).mtimeMs; } catch {} return m; });
    const had = edit ? seen() : {};
    const argv = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--restricted', ...(mcp ? [] : ['--safe-mode']) /* safe mode would also drop the build tool; the tool list is what limits it */, '--strict-mcp-config', '--tools', tools.join(','), '--allowedTools', ...allow, '--permission-prompts', 'none',
      // the prompt says what it may do, and that can change between messages, so it is not frozen at the first one
      '--system-prompt', chatSystem(can, real, fs.existsSync(path.join(work, 'LAYOUT.md'))), '--system-prompt-snapshot', 'off'];
    if (edit) argv.push('--add-dir', real);
    if (mcp) argv.push('--mcp-config', JSON.stringify(mcp));
    if (CHAT_MODELS.has(msg.model)) argv.push('--model', msg.model);
    if (msg.session) argv.push('--resume', msg.session);
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    const send = (o) => res.write(`${JSON.stringify(o)}\n`);
    const child = spawn(bin, argv, { cwd: work, stdio: ['pipe', 'pipe', 'pipe'] });
    let buffer = '', err = '', wrote = false, done = false, answer = '';
    const pending = new Map(), did = []; // what it did, step by step: shown under the answer and kept in the design folder's chat log
    const rel = (f) => (f.startsWith(real + path.sep) ? path.relative(real, f) : path.relative(work, f));
    const line = (l) => {
      let ev;
      try { ev = JSON.parse(l); } catch { return; }
      if (ev.type === 'stream_event') {
        const e = ev.event;
        if (e.type === 'content_block_start' && e.content_block?.type === 'text' && wrote) send({ t: 'text', v: '\n\n' });
        if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') { wrote = true; answer += e.delta.text; send({ t: 'text', v: e.delta.text }); }
        if (e.type === 'content_block_start' && e.content_block?.type === 'text' && answer) answer += '\n\n';
      } else if (ev.type === 'assistant') {
        for (const b of ev.message?.content || []) {
          if (b.type !== 'tool_use') continue;
          {
            const i = b.input || {}, file = i.file_path ? rel(i.file_path) : '';
            const step = b.name === 'Read' ? { title: `Looked at ${file}` }
              : b.name === 'Write' ? { title: `Wrote ${file} (${String(i.content || '').split('\n').length} lines)`, body: String(i.content || '').slice(0, 6000) }
                : b.name === 'Edit' ? { title: `Changed ${file}`, body: `- ${String(i.old_string || '').slice(0, 1500)}\n+ ${String(i.new_string || '').slice(0, 1500)}` }
                  : b.name === 'mcp__cad__build' ? { title: `Built ${String(i.file || '').slice(0, 80)}` }
                    : { title: `${b.name === 'WebSearch' ? 'Searched the web for' : b.name === 'WebFetch' ? 'Opened' : b.name} ${String(i.query || i.url || '').slice(0, 120)}` };
            pending.set(b.id, step);
          }
          const f = b.input?.file_path, name = f && (f.startsWith(real + path.sep) ? path.relative(real, f) : path.relative(work, f));
          if (name) send({ t: 'look', v: `${b.name === 'Read' ? 'Looking at' : 'Writing'} ${name}` });
          else if (b.name === 'mcp__cad__build') send({ t: 'look', v: `Building ${String(b.input?.file || 'the design').slice(0, 80)}` });
          else if (b.name === 'WebSearch' || b.name === 'WebFetch') send({ t: 'look', v: `Searching the web${b.input?.query ? ` for "${String(b.input.query).slice(0, 80)}"` : ''}` });
        }
      } else if (ev.type === 'user') {
        // the answer to one of its steps: the build tool's report is the part worth reading
        for (const b of Array.isArray(ev.message?.content) ? ev.message.content : []) {
          if (b.type !== 'tool_result' || !pending.has(b.tool_use_id)) continue;
          const step = pending.get(b.tool_use_id), text = typeof b.content === 'string' ? b.content : (b.content || []).map((c) => c.text || '').join('\n');
          pending.delete(b.tool_use_id);
          if (/^Built /.test(step.title)) { step.body = text.replace(/\n\nGeometries in cache[\s\S]*$/, '').slice(0, 4000); step.bad = !!b.is_error || /OVERLAPS|did not build/.test(text); }
          else if (b.is_error) { step.bad = true; step.body = `${step.body ? `${step.body}\n\n` : ''}Refused: ${text.slice(0, 400)}`; }
          if (did.length < 60) { did.push(step); send({ t: 'work', v: step }); }
        }
      } else if (ev.type === 'result') {
        done = true;
        if (ev.is_error) send({ t: 'error', v: msg.session && !wrote ? 'lost' : String(ev.result || err || 'Claude could not answer').slice(0, 600) });
        else send({ t: 'done', session: ev.session_id });
      }
    };
    child.stdout.on('data', (d) => {
      buffer += d;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) { line(buffer.slice(0, i)); buffer = buffer.slice(i + 1); }
    });
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('error', (e) => { send({ t: 'error', v: e.message }); res.end(); });
    child.on('close', () => {
      if (buffer.trim()) line(buffer);
      if (edit) {
        try { const now = fs.readFileSync(notesFile, 'utf8'); if (now !== notes) send({ t: 'notes', v: now }); } catch {}
        const now = seen(), made = Object.keys(now).filter((f) => now[f] !== had[f] && f !== CHAT_LOG).sort();
        // a running record of the conversation in the job's own folder, so a design can be looked into afterwards
        try {
          const steps = did.map((s, i) => `${i + 1}. ${s.bad ? '**' : ''}${s.title}${s.bad ? '**' : ''}${s.body ? `\n\n   \`\`\`\n${s.body.split('\n').map((l) => `   ${l}`).join('\n')}\n   \`\`\`` : ''}`).join('\n');
          fs.appendFileSync(path.join(designDir, CHAT_LOG), `\n## ${new Date().toISOString().slice(0, 16).replace('T', ' ')}\n\n**Asked** (may do: ${can}${CHAT_MODELS.has(msg.model) ? `, model: ${msg.model}` : ''}):\n\n${msg.text.trim()}\n\n${steps ? `**Steps:**\n\n${steps}\n\n` : ''}**Answered:**\n\n${answer.trim() || '(nothing)'}\n`);
        } catch {}
        if (made.length) send({ t: 'files', dir: designDir, v: made.slice(0, 40) });
      }
      if (!done) send({ t: 'error', v: /No conversation found/.test(err) ? 'lost' : (err.trim().split('\n').pop() || 'Claude stopped without an answer').slice(0, 600) });
      res.end();
    });
    res.on('close', () => { if (child.exitCode === null) child.kill(); }); // the user pressed Stop or left the page
    child.stdin.end(msg.text);
  });
}

const SAVE_NAME = /^(caliper-job\.json|[\w-]{1,80}-cad-package\.zip|components\/[\w][\w .-]{0,80}\.stl)$/;

/** Pictures and 3D model files in a folder and in the folders inside it (two levels down), as paths from that folder. */
function listPics(dirArg) {
  const dir = expand(dirArg);
  const out = [], models = [];
  const walk = (rel, depth) => {
    for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (d.name.startsWith('.') || d.name === 'node_modules') continue;
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) { if (depth < 2 && r !== 'design/versions') walk(r, depth + 1); } // kept versions of built parts are not parts of their own
      else if (d.isFile() && PIC_EXT.has(path.extname(d.name).toLowerCase())) out.push(r);
      else if (d.isFile() && SHAPE_EXT.has(path.extname(d.name).toLowerCase())) models.push(r);
    }
  };
  walk('', 0);
  out.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  models.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return { dir, pics: out.slice(0, 500), models: models.slice(0, 200), hasJob: fs.existsSync(path.join(dir, JOB_FILE)) };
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
  if (url.pathname.startsWith('/api/chat')) return chatRoute(req, res, url);
  // Keep a copy of a part the chat built (its STL and its .scad) as the next numbered version, or put a kept version back.
  if (req.method === 'POST' && url.pathname === '/api/version') {
    if (req.headers['x-caliper'] !== '1') return json(res, 403, { error: 'Forbidden' });
    try {
      const dir = expand(url.searchParams.get('dir') || ''), name = url.searchParams.get('name') || '', back = Number(url.searchParams.get('restore')) || 0;
      if (!/^[\w][\w .-]{0,80}$/.test(name) || name.includes('..')) throw new Error('That file name is not allowed');
      if (!fs.existsSync(path.join(dir, JOB_FILE))) throw new Error('This folder has no job yet');
      const design = path.join(dir, 'design'), keep = path.join(design, 'versions'), stl = path.join(design, `${name}.stl`), scad = path.join(design, `${name}.scad`);
      const kept = (n, ext) => path.join(keep, `${name}-v${n}.${ext}`);
      if (back) {
        if (!Number.isInteger(back) || !fs.existsSync(kept(back, 'stl'))) throw new Error('That version is no longer in the design folder');
        fs.copyFileSync(kept(back, 'stl'), stl);
        if (fs.existsSync(kept(back, 'scad'))) fs.copyFileSync(kept(back, 'scad'), scad);
        return json(res, 200, { ok: true });
      }
      if (!fs.existsSync(stl)) throw new Error('That part has not been built');
      fs.mkdirSync(keep, { recursive: true });
      let last = 0;
      for (const f of fs.readdirSync(keep)) { const m = f.startsWith(`${name}-v`) && f.slice(name.length + 2).match(/^(\d+)\.stl$/); if (m) last = Math.max(last, Number(m[1])); }
      const same = (a, b) => fs.existsSync(a) === fs.existsSync(b) && (!fs.existsSync(a) || fs.readFileSync(a).equals(fs.readFileSync(b)));
      if (last && same(kept(last, 'stl'), stl) && same(kept(last, 'scad'), scad)) return json(res, 200, { n: last, same: true }); // nothing changed since the last one kept
      const n = last + 1;
      fs.copyFileSync(stl, kept(n, 'stl'));
      if (fs.existsSync(scad)) fs.copyFileSync(scad, kept(n, 'scad'));
      return json(res, 200, { n, file: `design/versions/${name}-v${n}.stl` });
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/reveal') {
    // Show a job's folder (or its design or components folder) in the file manager. Only folders of a job, nothing else.
    if (req.headers['x-caliper'] !== '1') return json(res, 403, { error: 'Forbidden' });
    try {
      const dir = expand(url.searchParams.get('dir') || ''), sub = url.searchParams.get('sub') || '';
      if (!fs.existsSync(path.join(dir, JOB_FILE)) || !['', DESIGN_DIR, 'components'].includes(sub)) throw new Error('Not a job folder');
      const target = sub && fs.existsSync(path.join(dir, sub)) ? path.join(dir, sub) : dir;
      const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
      spawn(cmd, [target], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
      return json(res, 200, { path: target });
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }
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
