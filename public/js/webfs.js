// The online version has no local server. In Chrome and Edge a folder the user picks can stand in for it:
// this answers the app's `api/…` requests from that folder (list, read, save), so a job works there too.
// Nothing leaves the computer; the chat is the one thing that still needs the app installed.
import { isHeic, heicBitmap } from './heic.js';

const PIC = /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i, SHAPE = /\.(stl|step|stp|iges|igs|brep)$/i;
const JOB_FILE = 'caliper-job.json';
const SAVE_NAME = /^(caliper-job\.json|[\w-]{1,80}-cad-package\.zip|components\/[\w][\w .-]{0,80}\.stl)$/;
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

let root = null, heicNo = false;
export const mounted = () => !!root;

const json = (code, body) => new Response(JSON.stringify(body), { status: code, headers: { 'Content-Type': 'application/json' } });
const fail = (code, message) => Object.assign(new Error(message), { code });
function segs(p) {
  const s = String(p || '').split('/').filter(Boolean);
  if (s.shift() !== root.name || s.includes('..')) throw fail(404, 'Folder not found');
  return s;
}
async function dirAt(parts, create = false) {
  let h = root;
  for (const s of parts) h = await h.getDirectoryHandle(s, { create });
  return h;
}
async function fileAt(p) {
  const s = segs(p), name = s.pop();
  return (await (await dirAt(s)).getFileHandle(name)).getFile();
}
const has = (p) => fileAt(p).then(() => true, () => false);
async function write(p, body) {
  const s = segs(p), name = s.pop();
  const h = await (await dirAt(s, true)).getFileHandle(name, { create: true });
  const w = await h.createWritable(); // the file is only replaced when this closes, so a failed save leaves the old one
  await w.write(body);
  await w.close();
}
const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true });

async function list(dir) {
  const parts = segs(dir), h = await dirAt(parts), entries = [];
  for await (const e of h.values()) {
    if (e.name.startsWith('.')) continue;
    if (e.kind === 'directory') entries.push({ name: e.name, type: 'dir' });
    else if (PIC.test(e.name) || SHAPE.test(e.name)) entries.push({ name: e.name, type: 'file', size: (await e.getFile()).size, pic: PIC.test(e.name) });
  }
  entries.sort((a, b) => (a.type === b.type ? byName(a.name, b.name) : a.type === 'dir' ? -1 : 1));
  const here = `/${[root.name, ...parts].join('/')}`;
  return { dir: here, parent: parts.length ? `/${[root.name, ...parts.slice(0, -1)].join('/')}` : null, entries, hasJob: await has(`${here}/${JOB_FILE}`) };
}
async function pics(dir) {
  const parts = segs(dir), out = [], models = [];
  const walk = async (h, rel, depth) => {
    for await (const e of h.values()) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.kind === 'directory') { if (depth < 2 && r !== 'design/versions') await walk(e, r, depth + 1); } else if (PIC.test(e.name)) out.push(r);
      else if (SHAPE.test(e.name)) models.push(r);
    }
  };
  await walk(await dirAt(parts), '', 0);
  const here = `/${[root.name, ...parts].join('/')}`;
  return { dir: here, pics: out.sort(byName).slice(0, 500), models: models.sort(byName).slice(0, 200), hasJob: await has(`${here}/${JOB_FILE}`) };
}

// ---- pictures: HEIC is converted here (after asking once), thumbnails are made small
const made = new Map(); // "path|size|changed|max" -> Promise<Blob>
async function bitmap(file) {
  try { return await createImageBitmap(file); } catch (e) {
    const buf = await file.arrayBuffer();
    if (!isHeic(file.name, buf)) throw e;
    if (heicNo) throw fail(415, 'HEIC photos need the decoder');
    try { const b = await heicBitmap(file.name, buf); heicNo = false; return b; } catch (err) { heicNo = true; throw fail(415, err.message); }
  }
}
function picture(p, file, max) {
  const key = `${p}|${file.size}|${file.lastModified}|${max}`;
  if (!made.has(key)) {
    const job = (async () => {
      const bmp = await bitmap(file), k = max ? Math.min(1, max / Math.max(bmp.width, bmp.height)) : 1;
      const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close?.();
      return c.convertToBlob({ type: 'image/jpeg', quality: max ? 0.75 : 0.92 });
    })();
    job.catch(() => made.delete(key)); // a refusal or a bad file is tried again when asked again
    made.set(key, job);
  }
  return made.get(key);
}
async function file(p, max) {
  if (!PIC.test(p) && !SHAPE.test(p)) throw fail(400, 'Not a supported file (STL, STEP, IGES, BREP, or a picture)');
  const f = await fileAt(p).catch(() => { throw fail(404, 'File not found'); });
  if (PIC.test(p) && (max || /\.hei[cf]$/i.test(p))) return new Response(await picture(p, f, max), { headers: { 'Content-Type': 'image/jpeg' } });
  return new Response(f);
}

// A picture element needs an address at once, and making one takes a moment: a blank stands in, marked with a number,
// and every place showing that blank is given the real picture when it is ready.
const urls = new Map();
let marks = 0;
export function pictureURL(p, max) {
  const key = `${p}|${max || 0}`, got = urls.get(key);
  if (got?.url) return got.url;
  if (got) return got.blank;
  const rec = { blank: `${BLANK}#w${++marks}`, url: null };
  urls.set(key, rec);
  fileAt(p).then((f) => picture(p, f, max || 0)).then((blob) => {
    rec.url = URL.createObjectURL(blob);
    for (const el of document.querySelectorAll(`img[src="${rec.blank}"]`)) el.src = rec.url;
    for (const el of document.querySelectorAll(`[style*="${rec.blank}"]`)) el.style.backgroundImage = `url('${rec.url}')`;
  }, () => urls.delete(key));
  return rec.blank;
}

async function version(dir, name, back) {
  if (!/^[\w][\w .-]{0,80}$/.test(name) || name.includes('..')) throw fail(400, 'That file name is not allowed');
  const at = (n, ext) => `${dir}/design/versions/${name}-v${n}.${ext}`, stl = `${dir}/design/${name}.stl`, scad = `${dir}/design/${name}.scad`;
  const bytes = async (p) => (await has(p) ? new Uint8Array(await (await fileAt(p)).arrayBuffer()) : null);
  if (back) {
    const b = await bytes(at(back, 'stl'));
    if (!b) throw fail(400, 'That version is no longer in the design folder');
    await write(stl, b);
    const s = await bytes(at(back, 'scad'));
    if (s) await write(scad, s);
    return { ok: true };
  }
  const now = await bytes(stl);
  if (!now) throw fail(400, 'That part has not been built');
  let last = 0;
  try { for await (const e of (await dirAt([...segs(dir), 'design', 'versions'])).values()) { const m = e.name.startsWith(`${name}-v`) && e.name.slice(name.length + 2).match(/^(\d+)\.stl$/); if (m) last = Math.max(last, Number(m[1])); } } catch { /* none kept yet */ }
  const same = (a, b) => (!a && !b) || (!!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]));
  const src = await bytes(scad);
  if (last && same(await bytes(at(last, 'stl')), now) && same(await bytes(at(last, 'scad')), src)) return { n: last, same: true };
  const n = last + 1;
  await write(at(n, 'stl'), now);
  if (src) await write(at(n, 'scad'), src);
  return { n, file: `design/versions/${name}-v${n}.stl` };
}

async function serve(u, init = {}) {
  const url = new URL(u, 'http://x/'), q = url.searchParams, post = (init.method || 'GET').toUpperCase() === 'POST';
  switch (url.pathname) {
    case '/api/list': return json(200, await list(q.get('dir') || `/${root.name}`));
    case '/api/pics': return json(200, await pics(q.get('dir') || `/${root.name}`));
    case '/api/file': return file(q.get('path') || '', Math.min(2000, Math.max(0, Number(q.get('max')) || 0)));
    case '/api/job': {
      const p = `${q.get('dir')}/${JOB_FILE}`;
      if (!(await has(p))) return json(200, { job: null });
      try { return json(200, { job: JSON.parse(await (await fileAt(p)).text()) }); } catch { return json(500, { error: `${JOB_FILE} in that folder is damaged` }); }
    }
    case '/api/save': {
      const dir = q.get('dir') || '', name = q.get('name') || '';
      if (!post || !SAVE_NAME.test(name) || name.includes('..')) throw fail(400, 'That file name is not allowed');
      if (name !== JOB_FILE && !(await has(`${dir}/${JOB_FILE}`))) throw fail(400, 'This folder has no job yet');
      await write(`${dir}/${name}`, init.body ?? '');
      return json(200, { path: `${dir}/${name}` });
    }
    case '/api/version': return json(200, await version(q.get('dir') || '', q.get('name') || '', Number(q.get('restore')) || 0));
    case '/api/chat/status': return json(200, { installed: false, loggedIn: false, hosted: true });
    default: throw fail(400, 'This needs the app on your own computer');
  }
}

/** Use this folder from now on. Returns its address as the rest of the app knows it. */
export function mount(handle) {
  if (!root) {
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (typeof input !== 'string' || !input.startsWith('api/') || input.startsWith('api/config')) return real(input, init);
      return serve(input, init).catch((e) => json(e.code || (e.name === 'NotFoundError' ? 404 : 500), {
        error: e.name === 'NotAllowedError' ? 'The browser no longer has permission to save into this folder. Choose the folder again with Folder…'
          : e.name === 'NotFoundError' ? 'Not found in the folder' : e.message,
      }));
    };
  }
  root = handle;
  made.clear();
  urls.clear();
  heicNo = false;
  return `/${handle.name}`;
}
