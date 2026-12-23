// Job: a folder of photos turned into a package an AI can design a printable part from.
// A job has parts (things that exist, and things to design), photos tagged to those parts,
// sizes per part, and how the new parts join the existing ones. It is saved as
// caliper-job.json in the photo folder; the package is a zip written next to it.
import { mounted, pictureURL } from './webfs.js';
import { state as pic, hooks, openImage, setTool, setMode, rotate, uncrop, renderSaved, changed as picChanged, is2D, remove as picRemove, toScreen, amend, splitSize } from './image2d.js';
import { showBrief } from './brief.js';
import { init as initAssist, reset as resetAssist, renderNotes, renderChat } from './assist.js';
import { init as initLayout, reset as resetLayout, render as renderLayout, packLayout, adopt as adoptLayout, focusPart } from './layout.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const COLORS = ['#4cc9f0', '#7ee081', '#ff5d73', '#b197fc', '#ffa94d', '#f783ac', '#63e6be', '#ffd43b'];
const FITS = { over: 'slides over the outside of', into: 'plugs into the inside of', onto: 'clamps or butts onto' };

let job = null, dir = null, files = [], models = [], current = null, active = null, offered = null;
let uid = () => Math.random().toString(36).slice(2, 8);

function toast(msg, ok = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = ok ? 'ok' : '';
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), 4500);
}
function busy(text) {
  $('#busy').hidden = !text;
  if (text) $('#busy-text').textContent = text;
}
const part = (id) => job.parts.find((p) => p.id === id);
const color = (id) => part(id)?.color || COLORS[0];
/** Each part keeps its colour for good, whatever is added or removed around it. */
function giveColors() {
  for (const p of job.parts) p.color ||= COLORS.find((c) => !job.parts.some((o) => o.color === c)) || COLORS[job.parts.indexOf(p) % COLORS.length];
}
const rec = (name) => (job.photos[name] ||= { parts: [], view: '', caption: '', skip: false, d: null });
const fileURL = (name, max) => `api/file?path=${encodeURIComponent(`${dir}/${name}`)}${max ? `&max=${max}` : ''}`;
/** The address for a picture element. Online, with a folder standing in for the server, the picture is made in the browser. */
const picURL = (name, max) => (mounted() ? pictureURL(`${dir}/${name}`, max) : fileURL(name, max));
const short = (name) => name.split('/').pop();

// ---------------------------------------------------------------- saving
let saveTimer = 0, saving = Promise.resolve();
function dirty() {
  $('#job-saved').textContent = '…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 500);
}
function post(name, body) {
  return fetch(`api/save?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'X-Caliper': '1' }, body }).then(async (r) => {
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  });
}
function flush() {
  clearTimeout(saveTimer);
  if (!job) return saving;
  const body = JSON.stringify(job, null, 1), d = dir;
  saving = saving.then(() => (d === dir ? post('caliper-job.json', body) : null)).then(
    () => { $('#job-saved').textContent = 'saved'; },
    (e) => { $('#job-saved').textContent = 'not saved'; toast(`Could not save the job: ${e.message}`); },
  );
  return saving;
}
window.addEventListener('beforeunload', () => { if (job) flush(); });

// ----------------------------------------------------------- open / close
/** Called after the file list changes folder: offer to start or reopen a job there. */
export async function offer(folder) {
  const b = $('#job-start');
  b.hidden = true;
  offered = null;
  try {
    const r = await fetch(`api/pics?dir=${encodeURIComponent(folder)}`);
    const j = await r.json();
    const n3 = j.models?.length || 0;
    if (!r.ok || (!j.pics.length && !n3 && !j.hasJob)) return;
    offered = j;
    b.textContent = j.hasJob ? 'Open the job in this folder' : j.pics.length ? `Start a job from ${j.pics.length} photo${j.pics.length > 1 ? 's' : ''} here` : `Lay out ${n3 > 1 ? `these ${n3} 3D files together` : 'this 3D file'} and design around ${n3 > 1 ? 'them' : 'it'} ▸`;
    b.classList.toggle('lead', !j.hasJob && !j.pics.length); // clicking a file in the list opens that one alone: this is the way in to several at once
    b.hidden = false;
  } catch {}
}
export async function open(folder) {
  let saved;
  try {
    const [a, b] = await Promise.all([fetch(`api/pics?dir=${encodeURIComponent(folder)}`), fetch(`api/job?dir=${encodeURIComponent(folder)}`)]);
    const pics = await a.json();
    saved = await b.json();
    if (!a.ok) throw new Error(pics.error);
    if (!b.ok) throw new Error(saved.error);
    dir = pics.dir;
    files = pics.pics;
    models = pics.models || [];
    job = saved.job || { version: 1, name: dir.split(/[\\/]/).filter(Boolean).pop() || 'job', goal: '', printer: '', cad: 'cadquery', parts: [], photos: {} };
    job.parts ||= [];
    job.photos ||= {};
    job.pieces ||= [];
    job.joints ||= [];
    job.scene ||= { items: [] };
    giveColors();
    // sizes typed as "inner 53.9mm" before the tool understood that order: split them into name and value now
    for (const p of job.parts) for (const d of p.dims) {
      if (d.label.trim()) continue;
      const s = splitSize(d.value);
      if (s.text === d.value && !s.name) continue;
      d.value = s.text;
      d.label = s.name || '';
      for (const r of Object.values(job.photos)) r.d?.items?.forEach((it) => { if (it.dimId === d.id) { it.text = d.value; it.name = d.label; } });
    }
  } catch (e) {
    toast(`Could not open the job: ${e.message}`);
    return false;
  }
  let moved = false;
  active = job.parts[0]?.id || null;
  current = null;
  document.body.classList.add('has-job');
  setMode('2d');
  history.replaceState(null, '', `?job=${encodeURIComponent(dir)}`);
  resetAssist();
  resetLayout();
  $('#job-title').textContent = job.name;
  // the goal used to be a small box in the side panel: it now lives at the top of the notes
  if (job.goal?.trim()) { job.notes = [job.goal.trim(), job.notes || ''].filter((x) => x.trim()).join('\n\n'); job.goal = ''; moved = true; }
  setView(!files.length ? 'layout' : job.notes?.trim() ? 'photos' : 'notes'); // a job of 3D files only starts in the layout
  $('#job-saved').textContent = saved.job ? 'saved' : '';
  renderAll();
  const first = files.find((f) => f === job.last) || files[0];
  if (first) await show(first);
  if (!saved.job || moved) dirty();
  return true;
}
async function close() {
  await flush();
  job = null;
  document.body.classList.remove('has-job', 'asm', 'lay');
  for (const id of ['#asm', '#notes', '#chat', '#lay']) $(id).hidden = true;
  view = 'photos';
  resetAssist();
  resetLayout();
  history.replaceState(null, '', location.pathname);
  pic.store = null;
  window.dispatchEvent(new Event('resize'));
}

async function show(name) {
  if (!job || !files.includes(name)) return;
  busy(`Reading ${short(name)}…`);
  try {
    const r = await fetch(fileURL(name));
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
    const buf = await r.arrayBuffer();
    const rc = rec(name);
    current = name;
    job.last = name;
    await openImage(short(name), buf, { store: { load: () => rc.d, save: (d) => { rc.d = d; dirty(); renderCounts(); } } });
  } catch (e) {
    toast(`Could not open ${short(name)}: ${e.message}`);
  } finally {
    busy(false);
  }
  renderStrip();
  renderPhoto();
  $('#strip .ph.current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ---------------------------------------------------------------- render
function renderAll() {
  renderParts();
  renderStrip();
  renderPhoto();
}
const photosOf = (id) => files.filter((f) => !job.photos[f]?.skip && job.photos[f]?.parts.includes(id));
function renderCounts() { renderParts(); }
// The list on the left only shows what was marked on the photos; everything is typed on the photo.
function renderParts() {
  $('#parts-empty').hidden = job.parts.length > 0;
  $('#parts').innerHTML = job.parts.map((p) => {
    const n = photosOf(p.id).length;
    const sizes = p.dims.filter((d) => d.value.trim()).map((d) => `<li data-dim="${d.id}" title="Click to retype this size or say what it measures"><b>${esc(d.value)}</b> ${esc(d.label)}</li>`).join('');
    const in3d = job.scene?.items?.some((i) => i.part === p.id), any3d = job.scene?.items?.length > 0;
    const to3d = p.role === 'make' || (!in3d && !any3d) ? '' : `<button class="to3d" data-act="to3d" title="${in3d ? 'Show this part in the 3D layout' : 'Give this part a 3D shape in the layout: a file, or a block from its sizes'}">${in3d ? 'in the 3D layout ▸' : 'add its 3D shape ▸'}</button>`;
    return `<li data-id="${p.id}"><div class="phead"><i class="dot" style="background:${color(p.id)}"></i><span class="pn">${esc(p.name) || 'Unnamed part'}</span><button class="x" data-act="rename" title="Rename this part" aria-label="Rename">✎</button><button class="x" data-act="del-part" title="Remove this part, its boxes and its sizes" aria-label="Remove">×</button></div><div class="cnt muted">${n ? `on ${n} photo${n > 1 ? 's' : ''}` : 'not boxed on any photo yet'}${sizes ? '' : ' · no sizes yet'}</div>${to3d}${sizes ? `<ul class="sizes">${sizes}</ul>` : ''}</li>`;
  }).join('');
  }
/** What an AI would still have to guess about a part, judged from the names of its sizes. */
function gaps(p) {
  const g = [], names = p.dims.map((d) => d.label).join(' | ');
  const unnamed = p.dims.filter((d) => d.value.trim() && !d.label.trim());
  if (unnamed.length) g.push(`${unnamed.map((d) => d.value).join(', ')} ${unnamed.length > 1 ? 'have' : 'has'} no name: click it in the list above and add what it measures.`);
  const miss = [];
  if (!/\b(outer|outside|od)\b/i.test(names)) miss.push('outer diameter');
  if (!/\b(inner|inside|id|bore)\b/i.test(names)) miss.push('inner diameter');
  if (!/(depth|deep|length|long|slide|insert|usable|far)/i.test(names)) miss.push('how far a connector can slide on or in');
  if (!/(taper|back|second|ring|step|\bat\b)/i.test(names)) miss.push('a second diameter further back (taper or step)');
  if (miss.length) g.push(`not measured yet: ${miss.join('; ')}.`);
  return g;
}
function renderStrip() {
  $('#strip').innerHTML = files.map((f, i) => {
    const r = job.photos[f];
    const dots = (r?.parts || []).filter(part).map((id) => `<i class="dot" style="background:${color(id)}" title="${esc(part(id).name)}"></i>`).join('');
    return `<button class="ph${f === current ? ' current' : ''}${r?.skip ? ' skip' : ''}" data-name="${esc(f)}" title="${esc(f)}${r?.caption ? `: ${esc(r.caption)}` : ''}"><img loading="lazy" alt="" src="${esc(picURL(f, 240))}"><span class="n">${i + 1}</span><span class="dots">${dots || (r?.skip ? '' : '<i class="q">?</i>')}</span></button>`;
  }).join('');
}
function renderBar() {
  // the parts bar on the photo: click a part, then drag a box around it
  const here = new Set(pic.store && current ? pic.items.filter((it) => it.type === 'tag').map((it) => it.part) : []);
  $('#partbar').innerHTML = !current ? '' : `<span class="sub">${job.parts.some((p) => p.role !== 'make') ? 'Box a part in this photo' : 'Start here'}</span>${job.parts.filter((p) => p.role !== 'make').map((p) => `<button data-id="${p.id}" class="${here.has(p.id) ? 'here' : ''}" title="Click, then drag a box around it in this photo"><i class="dot" style="background:${color(p.id)}"></i><span>${esc(p.name) || 'Unnamed part'}</span>${here.has(p.id) ? '<b>✓</b>' : ''}</button>`).join('')}<button class="new" title="A part that is not in the list yet: drag a box around it, then type its name (G)">+ New part</button>`;
}
function renderPhoto() {
  const r = current ? rec(current) : null;
  $('#ph-name').textContent = current ? `${files.indexOf(current) + 1} of ${files.length} · ${short(current)}` : '';
  renderBar();
  $('#ph-caption').value = r?.caption || '';
  $('#ph-skip').checked = !!r?.skip;
}

// When a photo shows more than one part, each thing drawn on it says which part it belongs to.
hooks.tagInfo = (it) => {
  const p = job && part(it.part);
  return p ? { name: p.name.trim() || 'Unnamed part', color: color(p.id) } : {};
};
/** The part whose box (the smallest, if several) holds this mark. */
function partAt(it) {
  const q = it.p || (it.type === 'arrow' || it.type === 'angle' ? it.b : { x: (it.a.x + it.b.x) / 2, y: (it.a.y + it.b.y) / 2 });
  const area = (t) => Math.abs((t.a.x - t.b.x) * (t.a.y - t.b.y));
  const hit = pic.items.filter((t) => t.type === 'tag' && part(t.part) && q.x >= Math.min(t.a.x, t.b.x) && q.x <= Math.max(t.a.x, t.b.x) && q.y >= Math.min(t.a.y, t.b.y) && q.y <= Math.max(t.a.y, t.b.y));
  return hit.sort((a, b) => area(a) - area(b))[0]?.part;
}
// Part boxes: after one is drawn, ask which part it is (an existing one, or a new name).
let tagging = null;
function endTag(id) {
  const t = tagging;
  if (!t) return;
  tagging = null;
  $('#tag-pick').hidden = true;
  $('#tag-new').blur();
  if (t.isNew) amend(); // the box and the part chosen for it are one step to undo
  if (!id) {
    if (t.isNew) picRemove(t.it.id);
    return;
  }
  t.it.part = id;
  active = id;
  // marks drawn before the box was there, and lying inside it, go to this part
  for (const it of pic.items) if (it.type !== 'tag' && it.type !== 'pen' && it.part !== id && partAt(it) === id) it.part = id; // its sizes move with it
  if (t.isNew) setTool('dim'); // next: sizes on the part just boxed
  picChanged();
  renderAll();
}
hooks.onTag = (it, isNew) => {
  if (!job || !current) return picRemove(it.id);
  tagging = { it, isNew };
  if (isNew && part(it.part)) return endTag(it.part); // the part was picked in the parts bar first
  $('#tag-parts').innerHTML = job.parts.map((p) => `<button data-id="${p.id}"${!isNew && p.id === it.part ? ' class="cur"' : ''}><i class="dot" style="background:${color(p.id)}"></i><span>${esc(p.name) || 'Unnamed part'}</span>${!isNew && p.id === it.part ? '<b>✓</b>' : ''}</button>`).join('');
  const box = $('#tag-pick'), v = $('#viewport'), s = toScreen({ x: Math.max(it.a.x, it.b.x), y: Math.min(it.a.y, it.b.y) });
  box.hidden = false;
  box.style.left = `${Math.max(8, Math.min(v.clientWidth - box.offsetWidth - 8, s.x + 10))}px`;
  box.style.top = `${Math.max(8, Math.min(v.clientHeight - box.offsetHeight - 100, s.y))}px`;
  // An existing box: the name can be corrected here (it changes everywhere), or another part picked.
  const cur = !isNew && part(it.part);
  $('#tag-title').textContent = cur ? 'This box is… (click another to change)' : 'Which part is in the box?';
  $('#tag-new').placeholder = cur ? 'or a new part: type its name, Enter' : 'New part: type its name, Enter';
  $('#tag-new').value = '';
  $('#tag-more').hidden = !cur;
  if (cur) $('#tag-rename').textContent = `Rename “${cur.name}”…`;
  $('#tag-new').focus();
};
$('#tag-more').addEventListener('mousedown', (e) => e.preventDefault());
$('#tag-rename').addEventListener('click', () => {
  const p = tagging && part(tagging.it.part);
  if (!p) return;
  const v = prompt('Correct name of this part (changes on every photo)', p.name);
  endTag(null);
  if (!v || !v.trim()) return;
  p.name = v.trim();
  dirty();
  renderAll();
  picChanged();
});
$('#tag-remove').addEventListener('click', () => {
  const t = tagging;
  endTag(null);
  if (t) picRemove(t.it.id);
});
hooks.sizeChoices = (it) => {
  if (!job || !current) return [];
  const here = new Set(pic.items.map((o) => o.dimId)), own = part(it.part);
  return (own ? [own] : job.parts).flatMap((p) => p.dims.filter((d) => d.value.trim() && !here.has(d.id)).map((d) => ({
    value: d.value, label: d.label, dimId: d.id, part: p.id, show: `${d.value} ${d.label}${own ? '' : ` · ${p.name}`}`,
  }))).slice(0, 8);
};
$('#tag-parts').addEventListener('mousedown', (e) => e.preventDefault()); // keep the name box focused, so a slow click is not taken as leaving
$('#tag-parts').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-id]');
  if (b) endTag(b.dataset.id);
});
$('#tag-new').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Escape') return endTag(null);
  if (e.key !== 'Enter') return;
  const name = e.target.value.trim();
  if (!name) return;
  let p = job.parts.find((x) => x.name.trim().toLowerCase() === name.toLowerCase());
  if (!p) { job.parts.push((p = { id: uid(), name, role: 'existing', notes: '', dims: [], ends: [] })); giveColors(); }
  endTag(p.id);
});
$('#tag-new').addEventListener('blur', () => setTimeout(() => { if (tagging && !$('#tag-pick').contains(document.activeElement)) endTag(null); }, 150));

hooks.rowExtra = (it) => {
  if (!job || !current || it.type === 'tag') return '';
  const ps = rec(current).parts.map(part).filter(Boolean);
  if (ps.length < 2) return '';
  return `<select class="pt" aria-label="Belongs to part"><option value="">belongs to…</option>${ps.map((p) => `<option value="${p.id}"${it.part === p.id ? ' selected' : ''}>${esc(p.name) || 'Unnamed part'}</option>`).join('')}</select>`;
};
hooks.onChange = () => {
  if (!job || !current || !pic.store) return;
  // A photo shows the parts boxed on it (and any part a mark on it was given to).
  const r = rec(current), had = r.parts.join();
  const ps = [...new Set(pic.items.filter((it) => it.type === 'tag' && part(it.part)).map((it) => it.part))];
  for (const it of pic.items) {
    if (it.part !== undefined || it.type === 'pen' || it.type === 'tag') continue;
    const id = partAt(it) ?? (ps.includes(active) ? active : ps[0]);
    if (id) it.part = id;
  }
  r.parts = [...new Set([...ps, ...pic.items.filter((it) => it.type !== 'pen' && part(it.part)).map((it) => it.part)])];
  if (r.parts.join() !== had) { renderStrip(); renderCounts(); }
  renderBar();
  // A size typed on the photo is also a line in its part's list, and the two stay the same.
  let touched = false;
  for (const it of pic.items) {
    const p = it.type === 'dim' && part(it.part);
    if (!p) continue;
    const label = it.name || '', value = it.text === '?' ? '' : it.text || '';
    const owner = it.dimId && job.parts.find((o) => o.dims.some((x) => x.id === it.dimId));
    if (!owner) { // new on the photo, or brought back by redo
      if (!value) continue;
      const d = { id: it.dimId || uid(), label, value };
      p.dims.push(d);
      it.dimId = d.id;
      touched = true;
      continue;
    }
    const d = owner.dims.find((x) => x.id === it.dimId);
    if (owner !== p) { owner.dims = owner.dims.filter((x) => x !== d); p.dims.push(d); touched = true; }
    if (d.label.trim() !== label.trim() || d.value.trim() !== value) {
      d.label = label;
      d.value = value;
      for (const [f, r] of Object.entries(job.photos)) if (f !== current) r.d?.items?.forEach((o) => { if (o.dimId === d.id) { o.name = label; o.text = value || '?'; } });
      touched = true;
    }
  }
  // A size lives on a photo: once it is on none (deleted, or undone), it leaves its part's list too.
  const used = new Set(pic.items.map((it) => it.dimId));
  for (const [f, o] of Object.entries(job.photos)) if (f !== current) o.d?.items?.forEach((it) => used.add(it.dimId));
  for (const p of job.parts) {
    const n = p.dims.length;
    p.dims = p.dims.filter((d) => used.has(d.id));
    if (p.dims.length !== n) touched = true;
  }
  // A part with no box, mark or size left anywhere was a slip: it goes.
  const alive = new Set(pic.items.map((it) => it.part));
  for (const [f, o] of Object.entries(job.photos)) if (f !== current) o.d?.items?.forEach((it) => alive.add(it.part));
  const n = job.parts.length;
  job.parts = job.parts.filter((p) => alive.has(p.id) || p.dims.length || p.id === tagging?.it.part);
  if (job.parts.length !== n) { touched = true; renderBar(); }
  if (touched && !$('#parts').contains(document.activeElement)) renderParts();
};

// ---------------------------------------------------------------- assembly
// A board of cards: the real objects from the photos, and the pieces to be made. A line between
// two cards is a joint, and each joint says how the two meet.
const HOW = {
  over: { label: (a, b) => `${a} goes over ${b}`, brief: (a, b) => `**${a}** slides over the outside of **${b}**: the bore of ${a} must fit the outer diameter of ${b}.`, pic: '<rect x="4" y="9" width="34" height="10" rx="1" class="b"/><rect x="22" y="4" width="38" height="20" rx="2" class="a hollow"/>' },
  inside: { label: (a, b) => `${a} goes inside ${b}`, brief: (a, b) => `**${a}** plugs inside **${b}**: the outside of ${a} must fit the inner diameter of ${b}.`, pic: '<rect x="4" y="4" width="34" height="20" rx="2" class="b hollow"/><rect x="22" y="9" width="38" height="10" rx="1" class="a"/>' },
  butt: { label: () => 'End to end, no overlap', brief: (a, b) => `**${a}** and **${b}** meet end to end, with no overlap.`, pic: '<rect x="4" y="7" width="26" height="14" rx="1" class="b"/><rect x="34" y="7" width="26" height="14" rx="1" class="a"/>' },
};
const CARD_W = 190;
/** A typed size in millimetres. */
function toMm(v) {
  const m = String(v).match(/(\d+(?:\.\d+)?)\s*(mm|cm|in|ft|m)?/i);
  return m ? Number(m[1]) * { mm: 1, cm: 10, in: 25.4, ft: 304.8, m: 1000 }[(m[2] || 'mm').toLowerCase()] : null;
}
/** A part's outer or inner diameter, found by the words in its size names. */
function diaOf(p, which) {
  const re = which === 'outer' ? /\b(outer|outside|od)\b/i : /\b(inner|inside|id|bore)\b/i;
  const d = p?.dims?.find((x) => re.test(x.label) && toMm(x.value));
  return d ? toMm(d.value) : null;
}
/**
 * A cross-section sketch of every piece to make with the parts it joins, to scale from the typed
 * sizes, so a wrong "over" or "inside" shows at a glance. Left to right follows the cards on the board.
 * Returns { svg, w, h } or null when there is nothing connected yet.
 */
export function preview(j) {
  const xs = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const partOf = (id) => j.parts.find((p) => p.id === id);
  const nameOf = (id) => ((partOf(id) || (j.pieces || []).find((p) => p.id === id))?.name || '').trim() || 'unnamed';
  const rows = [];
  for (const pc of j.pieces || []) {
    const js = (j.joints || []).filter((x) => (x.a === pc.id || x.b === pc.id) && nameOf(x.a) && nameOf(x.b)).map((x) => {
      const other = x.a === pc.id ? x.b : x.a;
      // the joint as seen from the piece: does the piece go over the other, or inside it?
      const how = x.how === 'butt' || !x.how ? x.how : (x.a === pc.id) === (x.how === 'over') ? 'over' : 'inside';
      return { other, how, x: j.layout?.[other]?.x ?? 0 };
    }).sort((a, b) => a.x - b.x);
    for (let i = 0; i < js.length || (i === 0 && !js.length); i += 2) if (js.length) rows.push({ pc, L: js[i], R: js[i + 1] });
  }
  // two existing parts joined directly, with no piece to make between them
  const direct = (j.joints || []).filter((x) => partOf(x.a) && partOf(x.b));
  if (!rows.length && !direct.length) return null;
  const W = 900, RH = 272, AM = '#ffb224', GR = '#8f9bab', OK = '#7ee081', TX = '#dde3ea', F = 'font-family="Helvetica, Arial, sans-serif"';
  let out = '';
  direct.forEach((x, di) => {
    const y0 = (rows.length + di) * RH + 152;
    const [l, r] = [x.a, x.b].sort((p, q) => (j.layout?.[p]?.x ?? 0) - (j.layout?.[q]?.x ?? 0));
    const inner = !x.how || x.how === 'butt' ? null : x.how === 'inside' ? x.a : x.b; // the part that goes into the other
    const dims = [l, r].map((id) => {
      let od = diaOf(partOf(id), 'outer'), idd = diaOf(partOf(id), 'inner');
      const q = { od: !od, id: !idd };
      if (!od && !idd) { od = 50; idd = 45; } else if (!od) od = idd + 4; else if (!idd) idd = Math.max(od - 4, od * 0.85);
      return { id, od, idd, q };
    });
    const k = 150 / Math.max(...dims.map((d) => d.od), 30), lap = inner ? 70 : 0;
    let g = `<line x1="30" y1="${y0}" x2="${W - 30}" y2="${y0}" stroke="#55606e" stroke-width="1" stroke-dasharray="14 4 2 4"/>`;
    dims.forEach((d, i) => {
      const x0 = i ? 450 - lap / 2 : 70, x1 = i ? 830 : 450 + lap / 2, ro = (d.od / 2) * k, ri2 = (d.idd / 2) * k, mid = i ? 660 : 240;
      const fill = d.id === inner ? '#c3ccd8' : '#6b7787';
      for (const sgn of [-1, 1]) g += `<rect x="${x0}" y="${Math.min(y0 + sgn * ro, y0 + sgn * ri2)}" width="${x1 - x0}" height="${Math.max(ro - ri2, 3)}" fill="${fill}" fill-opacity="0.9" stroke="${fill}" stroke-width="1.5"/>`;
      g += `<text x="${mid}" y="${y0 - 104}" text-anchor="middle" fill="${TX}" font-size="15" font-weight="700" ${F}>${xs(nameOf(d.id))}</text>`;
      g += `<text x="${mid}" y="${y0 - 86}" text-anchor="middle" fill="${GR}" font-size="12" ${F}>${d.q.od ? 'outer Ø ?' : `outer Ø ${Number(d.od.toFixed(2))}`} · ${d.q.id ? 'inner Ø ?' : `inner Ø ${Number(d.idd.toFixed(2))}`} mm</text>`;
    });
    let note = 'how they meet: not chosen', bad = true;
    if (x.how === 'butt') { note = 'end to end'; bad = false; }
    else if (inner) {
      const a = dims.find((d) => d.id === inner), b = dims.find((d) => d.id !== inner), gap = b.idd - a.od;
      const head = `${xs(nameOf(a.id))} goes inside ${xs(nameOf(b.id))}`;
      if (a.q.od || b.q.id) note = `${head} · ${a.q.od ? `${xs(nameOf(a.id))} outer` : `${xs(nameOf(b.id))} inner`} diameter not measured: fit is a guess`;
      else if (gap < 0) note = `${head} · does not fit: outer ${Number(a.od.toFixed(2))} mm is larger than inner ${Number(b.idd.toFixed(2))} mm`;
      else if (gap > 1.5) note = `${head} · loose: ${Number(gap.toFixed(2))} mm gap (outer ${Number(a.od.toFixed(2))} in inner ${Number(b.idd.toFixed(2))})`;
      else { note = `${head} · fits: ${Number(gap.toFixed(2))} mm gap`; bad = false; }
    }
    g += `<text x="450" y="${y0 + 75 + 40}" text-anchor="middle" fill="${bad ? AM : OK}" font-size="13" ${F}>${note}</text>`;
    out += g;
  });
  rows.forEach((row, ri) => {
    const y0 = ri * RH + 152, ends = [row.L, row.R].filter(Boolean);
    const known = ends.flatMap((e) => [diaOf(partOf(e.other), 'outer'), diaOf(partOf(e.other), 'inner')]).filter(Boolean);
    const k = 150 / Math.max(...known, 30); // px per mm
    const wall = Math.max(5, 3 * k);
    const prof = {};
    let g = `<line x1="30" y1="${y0}" x2="${W - 30}" y2="${y0}" stroke="#55606e" stroke-width="1" stroke-dasharray="14 4 2 4"/>`;
    ends.forEach((e) => {
      const side = e === row.L ? 'L' : 'R', p = partOf(e.other);
      let od = diaOf(p, 'outer'), id = diaOf(p, 'inner');
      const guessed = { od: !od, id: !id };
      if (!od && !id) { od = 50; id = 45; } else if (!od) od = id + 4; else if (!id) id = Math.max(od - 4, od * 0.85);
      const ro = (od / 2) * k, ri2 = (id / 2) * k;
      const x0 = side === 'L' ? 70 : 600, x1 = side === 'L' ? 300 : 830; // the part; its open end faces the middle
      const dash = guessed.od && guessed.id ? ' stroke-dasharray="6 4" fill-opacity="0.25"' : '';
      for (const sgn of [-1, 1]) g += `<rect x="${x0}" y="${Math.min(y0 + sgn * ro, y0 + sgn * ri2)}" width="${x1 - x0}" height="${ro - ri2}" fill="${GR}" stroke="${GR}" stroke-width="1.5"${dash}/>`;
      const mid = (x0 + x1) / 2;
      g += `<text x="${mid}" y="${y0 - ro - 30}" text-anchor="middle" fill="${TX}" font-size="15" font-weight="700" ${F}>${xs(nameOf(e.other))}</text>`;
      // the piece's end at this part
      const need = e.how === 'over' ? 'outer' : e.how === 'inside' ? 'inner' : null;
      const fit = need === 'outer' ? od : need === 'inner' ? id : null, missing = need && guessed[need === 'outer' ? 'od' : 'id'];
      const rin = e.how === 'over' ? ro : e.how === 'inside' ? ri2 - wall : ri2, rout = e.how === 'over' ? ro + wall : e.how === 'inside' ? ri2 : ro;
      const lap = e.how === 'butt' || !e.how ? 0 : 60;
      prof[side] = { rin, rout, edge: side === 'L' ? x1 - lap : x0 + lap };
      const note = !e.how ? 'how they meet: not chosen' : e.how === 'butt' ? 'end to end' : missing ? `${need} diameter not measured: shape is a guess` : `${xs((row.pc.name || 'piece').trim())} ${e.how === 'over' ? 'bore fits over' : 'plug fits inside'} ${Number(fit.toFixed(2))} mm`;
      g += `<text x="${mid}" y="${y0 + ro + wall + 26}" text-anchor="middle" fill="${!e.how || missing ? AM : OK}" font-size="13" ${F}>${note}</text>`;
      g += `<text x="${mid}" y="${y0 - ro - 12}" text-anchor="middle" fill="${GR}" font-size="12" ${F}>${guessed.od ? 'outer Ø ?' : `outer Ø ${Number(od.toFixed(2))}`} · ${guessed.id ? 'inner Ø ?' : `inner Ø ${Number(id.toFixed(2))}`} mm</text>`;
    });
    // the piece: its end at each part, joined through the middle
    const L = prof.L, R = prof.R || { rin: L.rin, rout: L.rout, edge: 470 }, a = 360, b = R === prof.R ? 540 : 470;
    for (const sgn of [-1, 1]) g += `<polygon points="${[[L.edge, L.rout], [a, L.rout], [b, R.rout], [R.edge, R.rout], [R.edge, R.rin], [b, R.rin], [a, L.rin], [L.edge, L.rin]].map(([x, r]) => `${x},${y0 + sgn * r}`).join(' ')}" fill="${AM}" fill-opacity="0.85" stroke="${AM}" stroke-width="1.5" stroke-linejoin="round"/>`;
    g += `<text x="${(a + b) / 2}" y="${y0 + 5}" text-anchor="middle" fill="${AM}" font-size="15" font-weight="700" ${F}>${xs((row.pc.name || 'New piece').trim())}</text>`;
    out += g;
  });
  const h = (rows.length + direct.length) * RH + 14;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${h}" width="${W}" height="${h}"><rect width="${W}" height="${h}" fill="#12161c"/><text x="16" y="22" fill="${GR}" font-size="12" ${F}>CROSS-SECTION PREVIEW · cut along the centre line · amber = piece to make, grey = existing · to scale where sizes are typed</text>${out}</svg>`;
  return { svg, w: W, h };
}
const nodeOf = (id) => part(id) || job.pieces.find((x) => x.id === id);
const nodeName = (id) => { const n = nodeOf(id); return (n?.name || '').trim() || (part(id) ? 'Unnamed part' : 'New piece'); };
let view = 'photos'; // photos | assembly | notes | layout | chat
// Assembly, Notes and Chat can each leave the tabs and float as a window over the photo.
const PANELS = { assembly: '#asm', notes: '#notes', chat: '#chat', layout: '#lay' };
const TITLES = { layout: '3D layout' };
let floats = {}; // view -> { x, y, w, h } in page pixels
try { floats = JSON.parse(localStorage.getItem('caliper-floats')) || {}; } catch { /* first run */ }
for (const k of Object.keys(floats)) if (!PANELS[k]) delete floats[k];
let topZ = 20;
const shown = (v) => view === v || v in floats;
const isAsm = () => shown('assembly');
const keepFloats = () => localStorage.setItem('caliper-floats', JSON.stringify(floats));
const front = (v) => { $(PANELS[v]).style.zIndex = ++topZ; };
function tile(v) {
  const vp = $('#viewport'), r = vp.getBoundingClientRect(), W = vp.clientWidth, H = vp.clientHeight - 96, half = Math.round(H / 2), split = Math.round(W * 0.58);
  if (v === 'notes') return { x: r.left + split, y: r.top + 8, w: W - split - 8, h: half - 12 };
  if (v === 'chat') return { x: r.left + split, y: r.top + half + 4, w: W - split - 8, h: H - half - 4 };
  return { x: r.left + 8, y: r.top + half + 4, w: split - 16, h: H - half - 4 };
}
function fit(f) {
  const W = innerWidth, H = innerHeight; // windows may sit over the side panels too
  f.w = Math.round(Math.min(Math.max(f.w, 300), W));
  f.h = Math.round(Math.min(Math.max(f.h, 220), H));
  f.x = Math.round(Math.min(Math.max(f.x, 60 - f.w), W - 60));
  f.y = Math.round(Math.min(Math.max(f.y, 0), H - 32));
  return f;
}
function applyFloat(v) {
  const el = $(PANELS[v]), f = floats[v];
  el.classList.toggle('float', !!f);
  if (f) fit(f);
  el.style.left = f ? `${f.x}px` : '';
  el.style.top = f ? `${f.y}px` : '';
  el.style.width = f ? `${f.w}px` : '';
  el.style.height = f ? `${f.h}px` : '';
  if (!f) el.style.zIndex = '';
  const b = el.querySelector('.fbtn');
  b.textContent = f ? 'Dock' : '⧉ Float';
  b.title = f ? 'Put this back into its tab' : 'Open this as a window over the photo, so both stay in view';
}
function setFloat(v, on, box) {
  if (on) { floats[v] = box || floats[v] || tile(v); front(v); } else delete floats[v];
  keepFloats();
  setView(on ? view : v);
}
for (const [v, sel] of Object.entries(PANELS)) {
  const el = $(sel);
  el.insertAdjacentHTML('afterbegin', `<div class="fbar"><span class="ftitle">${TITLES[v] || v[0].toUpperCase() + v.slice(1)}</span><button class="mini fbtn" type="button"></button></div><div class="fgrip"></div>`);
  el.querySelector('.fbtn').addEventListener('click', () => setFloat(v, !(v in floats)));
  el.addEventListener('pointerdown', () => { if (v in floats) front(v); }, true);
  const drag = (handle, move) => handle.addEventListener('pointerdown', (e) => {
    const f = floats[v];
    if (!f || e.button || e.target.closest('button')) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const from = { ...f, px: e.clientX, py: e.clientY };
    const on = (ev) => { move(f, from, ev.clientX - from.px, ev.clientY - from.py); applyFloat(v); if (v === 'assembly') drawJoints(); };
    const off = () => { handle.removeEventListener('pointermove', on); handle.removeEventListener('pointerup', off); handle.removeEventListener('pointercancel', off); keepFloats(); };
    handle.addEventListener('pointermove', on);
    handle.addEventListener('pointerup', off);
    handle.addEventListener('pointercancel', off);
  });
  drag(el.querySelector('.fbar'), (f, o, dx, dy) => { f.x = o.x + dx; f.y = o.y + dy; });
  drag(el.querySelector('.fgrip'), (f, o, dx, dy) => { f.w = o.w + dx; f.h = o.h + dy; });
}
$('#job-all').addEventListener('click', () => {
  if (Object.keys(floats).length) floats = {};
  else for (const v of ['assembly', 'notes', 'chat']) { floats[v] = tile(v); front(v); } // the 3D layout needs the room: it floats only when asked
  keepFloats();
  setView(view in floats ? 'photos' : view);
});
function setView(v) {
  if (!job) return;
  if (v in floats) { front(v); v = view in floats ? 'photos' : view; } // it is already open as a window
  const was = view;
  view = v;
  document.body.classList.toggle('asm', v !== 'photos'); // everything of the photo editor is hidden off the Photos view
  document.body.classList.toggle('lay', v === 'layout'); // the 3D layout also takes the room of the right-hand panel, which has nothing to show for it
  for (const b of document.querySelectorAll('#job-view button')) { b.classList.toggle('on', b.dataset.v === v); b.classList.toggle('out', b.dataset.v in floats); }
  $('#job-all').textContent = Object.keys(floats).length ? 'Collapse back into tabs' : '⧉ Show all at once';
  for (const [k, sel] of Object.entries(PANELS)) { $(sel).hidden = !shown(k); applyFloat(k); }
  if (was !== v) setTool(null);
  if (shown('assembly')) renderAsm();
  if (shown('notes')) renderNotes();
  if (shown('chat')) renderChat();
  if (shown('layout')) renderLayout();
  if (v === 'notes' && was !== v) $('#notes-ed').focus();
  else if (v === 'chat' && was !== v) $('#chat-input').focus();
  if (v === 'photos') window.dispatchEvent(new Event('resize'));
}
function place(id, i, row) {
  job.layout ||= {};
  return (job.layout[id] ||= { x: 40 + i * (CARD_W + 90), y: row ? 330 : 70 });
}
function renderAsm() {
  if (!job || !isAsm()) return;
  $('#asm-empty').hidden = job.parts.length + job.pieces.length > 0;
  const card = (n, i, made) => {
    const at = place(n.id, i, made);
    const mine = made ? [] : photosOf(n.id);
    const order = [...mine.filter((x) => job.photos[x].parts.length === 1), ...mine.filter((x) => job.photos[x].parts.length !== 1)]; // photos of this part alone first
    const f = order[(at.pic || 0) % (order.length || 1)];
    const sizes = made ? '' : n.dims.filter((d) => d.value.trim()).slice(0, 4).map((d) => `<li><b>${esc(d.value)}</b> ${esc(d.label)}</li>`).join('');
    return `<div class="acard${made ? ' made' : ''}" data-id="${n.id}" style="left:${at.x}px;top:${at.y}px">
      <div class="ahead">${made ? '<span class="tag make">to make</span>' : `<i class="dot" style="background:${color(n.id)}"></i>`}${made ? `<input type="text" class="aname" value="${esc(n.name)}" placeholder="Name, e.g. Connector" aria-label="Name of the piece to make">` : `<span class="aname">${esc(n.name) || 'Unnamed part'}</span>`}${made ? '<button class="x" data-act="del" title="Remove this piece and its connections" aria-label="Remove">×</button>' : ''}</div>
      ${made ? `<textarea class="anote" rows="2" placeholder="Anything about it: straight or angled, how long…" aria-label="Notes">${esc(n.notes || '')}</textarea>` : `${f ? `<div class="apic"><div class="aimg" style="background-image:url('${esc(picURL(f, 240))}');transform:rotate(${at.rot || 0}deg)"></div><button class="mini" data-act="rot" title="Turn this picture a quarter, so the part points the way it does in the assembly">⟳ Turn</button>${order.length > 1 ? `<button class="mini" data-act="pic" title="Show another photo of this part">Photo ${((at.pic || 0) % order.length) + 1}/${order.length} ▸</button>` : ''}</div>` : ''}${sizes ? `<ul class="sizes">${sizes}</ul>` : ''}`}
      <button class="port" title="Drag from here to another card to connect the two" aria-label="Connect to another card">●</button>
    </div>`;
  };
  $('#asm-cards').innerHTML = job.parts.map((p, i) => card(p, i, false)).join('') + job.pieces.map((p, i) => card(p, i, true)).join('');
  drawJoints();
}
function center(id) {
  const el = document.querySelector(`.acard[data-id="${id}"]`);
  return el ? { x: el.offsetLeft + el.offsetWidth / 2, y: el.offsetTop + el.offsetHeight / 2 } : null;
}
// Where the line from a card's centre towards (tx, ty) leaves the card, so a label can sit in the gap between two cards.
function edge(id, tx, ty) {
  const el = document.querySelector(`.acard[data-id="${id}"]`), c = center(id);
  const dx = tx - c.x, dy = ty - c.y;
  const t = Math.min(1, dx ? el.offsetWidth / 2 / Math.abs(dx) : 1, dy ? el.offsetHeight / 2 / Math.abs(dy) : 1);
  return { x: c.x + dx * t, y: c.y + dy * t };
}
function drawJoints(temp) {
  job.joints = job.joints.filter((j) => nodeOf(j.a) && nodeOf(j.b));
  let lines = '', pills = '';
  const spots = [];
  for (const j of job.joints) {
    const a = center(j.a), b = center(j.b);
    if (!a || !b) continue;
    lines += `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" class="${j.how ? '' : 'open'}"/>`;
    const ea = edge(j.a, b.x, b.y), eb = edge(j.b, a.x, a.y);
    const at = { x: (ea.x + eb.x) / 2, y: (ea.y + eb.y) / 2 };
    if (Math.hypot(eb.x - ea.x, eb.y - ea.y) < 240) { // cards too close for the label to fit between: put it under them
      const els = [j.a, j.b].map((id) => document.querySelector(`.acard[data-id="${id}"]`));
      at.y = Math.max(...els.map((el) => el.offsetTop + el.offsetHeight)) + 24;
    }
    while (spots.some((q) => Math.abs(q.x - at.x) < 280 && Math.abs(q.y - at.y) < 32)) at.y += 34; // labels never sit on each other
    spots.push(at);
    const text = HOW[j.how] ? HOW[j.how].label(nodeName(j.a), nodeName(j.b)) : 'How do they meet? Click';
    pills += `<button class="pill${j.how ? '' : ' open'}" data-joint="${j.id}" style="left:${at.x}px;top:${at.y}px" title="Click to change how these two meet, or to remove the connection">${HOW[j.how] ? `<svg viewBox="0 0 64 28" width="46" height="20">${HOW[j.how].pic}</svg>` : ''}<span>${esc(text)}</span></button>`;
  }
  if (temp) lines += `<line x1="${temp.a.x}" y1="${temp.a.y}" x2="${temp.b.x}" y2="${temp.b.y}" class="temp"/>`;
  $('#asm-lines').innerHTML = lines;
  $('#asm-pills').innerHTML = pills;
  const pv = preview(job);
  $('#asm-preview').hidden = !pv;
  $('#asm-preview').innerHTML = pv ? pv.svg : '';
}
function pickHow(j) {
  const a = center(j.a), b = center(j.b), box = $('#asm-pick');
  const A = nodeName(j.a), B = nodeName(j.b);
  box.dataset.joint = j.id;
  box.innerHTML = `<div class="sub">How do they meet?</div>${Object.entries(HOW).map(([k, h]) => `<button data-how="${k}" class="${j.how === k ? 'on' : ''}"><svg viewBox="0 0 64 28" width="64" height="28">${h.pic}</svg><span>${esc(h.label(A, B))}</span></button>`).join('')}${A !== B ? `<button data-how="swap" class="plain">Swap: ${esc(B)} goes over / inside ${esc(A)} instead</button>` : ''}<button data-how="remove" class="plain">Remove this connection</button>`;
  box.hidden = false;
  const v = $('#asm');
  box.style.left = `${Math.max(8, Math.min(v.clientWidth - box.offsetWidth - 8, (a.x + b.x) / 2 - box.offsetWidth / 2))}px`;
  box.style.top = `${Math.max(8, Math.min(v.clientHeight - box.offsetHeight - 8, (a.y + b.y) / 2 + 18))}px`;
}
$('#asm-pick').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-how]'), j = job.joints.find((x) => x.id === $('#asm-pick').dataset.joint);
  if (!b || !j) return;
  if (b.dataset.how === 'remove') job.joints = job.joints.filter((x) => x !== j);
  else if (b.dataset.how === 'swap') { [j.a, j.b] = [j.b, j.a]; dirty(); drawJoints(); return pickHow(j); }
  else j.how = b.dataset.how;
  $('#asm-pick').hidden = true;
  dirty();
  drawJoints();
});
$('#asm-pills').addEventListener('click', (e) => {
  const b = e.target.closest('.pill'), j = b && job.joints.find((x) => x.id === b.dataset.joint);
  if (j) pickHow(j);
});
$('#asm-add').addEventListener('click', () => {
  const p = { id: uid(), name: `Connector${job.pieces.length ? ` ${job.pieces.length + 1}` : ''}`, notes: '' };
  job.pieces.push(p);
  dirty();
  renderAsm();
  document.querySelector(`.acard[data-id="${p.id}"] .aname`)?.select();
});
$('#asm-cards').addEventListener('input', (e) => {
  const el = e.target.closest('.acard'), p = el && job.pieces.find((x) => x.id === el.dataset.id);
  if (!p) return;
  if (e.target.classList.contains('aname')) { p.name = e.target.value; drawJoints(); }
  else if (e.target.classList.contains('anote')) p.notes = e.target.value;
  dirty();
});
$('#asm-cards').addEventListener('click', (e) => {
  const el = e.target.closest('.acard'), act = e.target.closest('[data-act]')?.dataset.act;
  if (!el || !act) return;
  const at = job.layout[el.dataset.id];
  if (act === 'rot') at.rot = ((at.rot || 0) + 90) % 360;
  else if (act === 'pic') at.pic = (at.pic || 0) + 1;
  else if (act === 'del') {
    job.pieces = job.pieces.filter((x) => x.id !== el.dataset.id);
    delete job.layout?.[el.dataset.id];
  } else return;
  dirty();
  renderAsm();
});
// drag a card to move it; drag from its ● to another card to connect the two
let asmDrag = null;
$('#asm-cards').addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.acard');
  if (!el || e.button !== 0) return;
  $('#asm-pick').hidden = true;
  const port = e.target.closest('.port');
  if (!port && e.target.closest('input, textarea, button')) return;
  const r = $('#asm').getBoundingClientRect();
  asmDrag = { id: el.dataset.id, el, port: !!port, dx: e.clientX - r.left - el.offsetLeft, dy: e.clientY - r.top - el.offsetTop };
  $('#asm-cards').setPointerCapture(e.pointerId);
  e.preventDefault();
});
$('#asm-cards').addEventListener('pointermove', (e) => {
  if (!asmDrag) return;
  const v = $('#asm'), r = v.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  if (asmDrag.port) return drawJoints({ a: center(asmDrag.id), b: { x, y } });
  const at = job.layout[asmDrag.id];
  at.x = Math.round(Math.max(0, Math.min(v.clientWidth - asmDrag.el.offsetWidth, x - asmDrag.dx)));
  at.y = Math.round(Math.max(44, Math.min(v.clientHeight - asmDrag.el.offsetHeight - ($('#asm-preview').hidden ? 0 : $('#asm-preview').offsetHeight), y - asmDrag.dy)));
  asmDrag.el.style.left = `${at.x}px`;
  asmDrag.el.style.top = `${at.y}px`;
  drawJoints();
});
$('#asm-cards').addEventListener('pointerup', (e) => {
  const d = asmDrag;
  asmDrag = null;
  if (!d) return;
  if (d.port) {
    const to = document.elementsFromPoint(e.clientX, e.clientY).map((x) => x.closest?.('.acard')).find((x) => x && x.dataset.id !== d.id);
    if (to) {
      let j = job.joints.find((x) => (x.a === d.id && x.b === to.dataset.id) || (x.b === d.id && x.a === to.dataset.id));
      // said from the side of the piece to be made: "Connector goes over Hose"
      if (!j) { const made = (id) => job.pieces.some((x) => x.id === id); const [a, b] = !made(d.id) && made(to.dataset.id) ? [to.dataset.id, d.id] : [d.id, to.dataset.id]; job.joints.push((j = { id: uid(), a, b, how: '' })); }
      drawJoints();
      pickHow(j);
    } else drawJoints();
  }
  dirty();
});
$('#job-view').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-v]');
  if (b) setView(b.dataset.v);
});

// ------------------------------------------------------------------ events
$('#job-start').addEventListener('click', () => offered && open(offered.dir));
$('#job-close').addEventListener('click', close);
function removePart(p) {
  const gone = (it) => it.part === p.id && (it.type === 'tag' || it.dimId);
  for (const r of Object.values(job.photos)) {
    r.parts = r.parts.filter((id) => id !== p.id);
    if (!r.d?.items) continue;
    r.d.items = r.d.items.filter((it) => !gone(it));
    r.d.items.forEach((it) => { if (it.part === p.id) delete it.part; });
  }
  job.parts = job.parts.filter((x) => x !== p);
  if (active === p.id) active = null;
  if (pic.store) {
    pic.items = pic.items.filter((it) => !gone(it));
    pic.items.forEach((it) => { if (it.part === p.id) delete it.part; });
    setTool(null);
    picChanged();
  }
  dirty();
  renderAll();
}
/** Clicking a size in the list: bring up a photo it is drawn on, light it up there, and open it for retyping. */
async function openSize(p, id) {
  const on = (f) => (f === current && pic.store ? pic.items : job.photos[f]?.d?.items || []).some((it) => it.dimId === id);
  const f = current && on(current) ? current : files.find(on);
  if (f && f !== current) await show(f);
  const it = pic.store && pic.items.find((x) => x.dimId === id);
  if (it) { pic.sel = it.id; picChanged(); }
  const li = document.querySelector(`#parts li[data-dim="${id}"]`);
  if (li) editSize(p, li);
}
/** Retype a size right in the list: the number, what it measures, or both, in either order. */
function editSize(p, li) {
  const d = p.dims.find((x) => x.id === li.dataset.dim);
  if (!d) return;
  li.innerHTML = '<input type="text" spellcheck="false" autocomplete="off" aria-label="Size and what it measures" placeholder="e.g. 32 mm mouth to latch tab">';
  const inp = li.firstChild;
  inp.value = [d.value, d.label].filter(Boolean).join(' ');
  inp.focus();
  inp.setSelectionRange(inp.value.length, inp.value.length);
  let done = false;
  const finish = (keep) => {
    if (done) return;
    done = true;
    const v = inp.value.trim();
    if (keep && v && v !== [d.value, d.label].filter(Boolean).join(' ')) {
      const s = splitSize(v);
      d.value = s.text;
      d.label = s.name || '';
      const fix = (it) => { if (it.dimId === d.id) { it.text = d.value; it.name = d.label; } };
      for (const r of Object.values(job.photos)) r.d?.items?.forEach(fix);
      if (pic.store) pic.items.forEach(fix);
      dirty();
    }
    inp.blur();
    if (pic.store) picChanged(); // redraws the labels on the open photo
    renderParts();
  };
  inp.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  };
  inp.onblur = () => finish(true);
}
$('#parts').addEventListener('click', (e) => {
  const li = e.target.closest('#parts > li');
  const p = li && part(li.dataset.id);
  if (!p) return;
  const act = e.target.closest('[data-act]')?.dataset.act, size = e.target.closest('li[data-dim]');
  if (act === 'del-part') {
    const n = photosOf(p.id).length;
    if ((n || p.dims.length) && !confirm(`Remove “${p.name || 'Unnamed part'}”? Its boxes and sizes on ${n} photo${n === 1 ? '' : 's'} go too.`)) return;
    removePart(p);
  } else if (act === 'to3d') {
    setView('layout');
    focusPart(p.id);
  } else if (act === 'rename') {
    const v = prompt('Name of this part', p.name);
    if (v === null || !v.trim()) return;
    p.name = v.trim();
    dirty();
    renderAll();
    if (pic.store) picChanged();
  } else if (size && !size.querySelector('input')) openSize(p, size.dataset.dim);
});

$('#strip').addEventListener('click', (e) => {
  const b = e.target.closest('.ph');
  if (b && b.dataset.name !== current) show(b.dataset.name);
});
$('#strip').addEventListener('wheel', (e) => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { $('#strip').scrollLeft += e.deltaY; e.preventDefault(); }
}, { passive: false });
$('#partbar').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || !current) return;
  if (b.dataset.id) {
    const p = part(b.dataset.id);
    active = p.id;
    renderParts();
    setTool('tag', { part: p.id, box: p.name.trim() || 'Unnamed part' });
  } else setTool('tag');
});
$('#ph-caption').addEventListener('input', (e) => { if (current) { rec(current).caption = e.target.value; dirty(); } });
$('#ph-skip').addEventListener('change', (e) => {
  if (!current) return;
  rec(current).skip = e.target.checked;
  dirty();
  renderStrip();
  renderCounts();
});
$('#ilist').addEventListener('change', (e) => {
  if (!e.target.classList.contains('pt')) return;
  const it = pic.items.find((x) => x.id === Number(e.target.closest('li').dataset.id));
  if (it) { it.part = e.target.value || null; picChanged(); }
});
$('#rot-l').addEventListener('click', () => rotate(-1));
$('#rot-r').addEventListener('click', () => rotate(1));
$('#uncrop').addEventListener('click', uncrop);
window.addEventListener('keydown', (e) => {
  if (!job || view !== 'photos' || !is2D() || document.querySelector('dialog[open]') || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.target.isContentEditable || e.metaKey || e.ctrlKey || e.altKey) return;
  const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  if (!step || !files.length) return;
  e.preventDefault();
  show(files[(files.indexOf(current) + step + files.length) % files.length]);
});

// ------------------------------------------------------------- the package
const WHAT = { text: 'note', arrow: 'arrow pointing at', box: 'boxed area' };
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return (u8) => { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = t[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
})();
/** A plain zip (stored, not compressed: the photos are JPEGs already). */
export function zip(entries) {
  const enc = new TextEncoder(), now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1), date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [], central = [];
  let off = 0;
  for (const { name, data } of entries) {
    const n = enc.encode(name), crc = CRC(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, time, true); h.setUint16(12, date, true); h.setUint32(14, crc, true);
    h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, n.length, true); h.setUint16(28, 0, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, n.length, true); c.setUint32(42, off, true);
    parts.push(new Uint8Array(h.buffer), n, data);
    central.push(new Uint8Array(c.buffer), n);
    off += 30 + n.length + data.length;
  }
  const size = central.reduce((a, b) => a + b.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true); e.setUint32(12, size, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
}
const jpeg = (canvas) => new Promise((res) => canvas.toBlob(async (b) => res(new Uint8Array(await b.arrayBuffer())), 'image/jpeg', 0.86));

/** The brief: everything the AI needs, in the order it needs it. */
export function brief(j, shots, sketch = false) {
  const nm = (p) => p?.name?.trim() || 'Unnamed part';
  const byId = (id) => j.parts.find((p) => p.id === id);
  const L = [`# CAD job: ${j.name}`, ''];
  L.push('This package asks you to design 3D-printable parts from photos and hand measurements. Read this file first, then look at every picture in `photos/`.', '');
  // what I want and my notes are one text now; its headings are pushed down so they stay inside this section
  const want = [j.goal || '', (j.notes || '').trim().replace(/^(#{1,3}) /gm, '##$1 ')].filter((x) => x.trim()).join('\n\n');
  L.push('## What I want (my notes)', '', want || '_(not written yet: ask me)_', '');
  const makes = j.parts.filter((p) => p.role === 'make'), exist = j.parts.filter((p) => p.role !== 'make');
  L.push('## How to work', '');
  L.push('1. **Trust the typed sizes.** Sizes marked “typed by me” were measured on the real object with a caliper or ruler. Use them as given.');
  L.push('2. **Do not trust sizes read from a photo for anything that has to fit.** Sizes marked “from photo” were scaled from a picture and can be several percent off; use them for proportions only. The photos are for shape, features and how the parts sit together.');
  L.push('3. **Ask before you model.** Go through “Open questions” at the end and anything else that is unclear or missing, and ask me. A wrong guess costs a print.');
  L.push('4. **Make it parametric.** Deliver each part as a script (CadQuery or OpenSCAD, or what I ask for above), exported to STEP and STL. Put every size as a named value at the top, with the fit clearance as its own value so I can tune it after a test print.');
  L.push('5. **Design for the fit.** For a slip fit on a printed part start with 0.2 to 0.3 mm clearance per side; where a port is tapered, follow the taper. Add a small lead-in chamfer on every mating end and keep walls at least 2 mm.');
  L.push('6. **Give me a fit-test piece.** For each mating end also export a short ring (about 10 mm tall) with the same diameters, so I can check the fit in minutes before printing the whole part.');
  L.push('7. Run the script yourself if you can and give me the STL files; otherwise give me the script and say how to run it.', '');
  if (j.printer?.trim()) L.push(`Printer and material: ${j.printer.trim()}`, '');

  const shotsOf = (id) => shots.filter((s) => s.parts.includes(id));
  const describe = (p) => {
    L.push(`### ${nm(p)}`, '');
    if (p.notes?.trim()) L.push(p.notes.trim(), '');
    if (p.role === 'make') {
      const ends = p.ends.filter((e) => e.to && byId(e.to));
      if (ends.length) {
        L.push('Joins:', '');
        ends.forEach((e, i) => L.push(`- End ${i + 1} ${FITS[e.fit] || FITS.over} **${nm(byId(e.to))}**`));
        L.push('');
      }
    }
    const sh = shotsOf(p.id);
    const rows = p.dims.filter((d) => d.label.trim() || d.value.trim());
    if (rows.length) {
      L.push(p.role === 'make' ? 'Sizes it must have:' : 'Sizes, typed by me from the real object:', '', '| Size | Value | Shown in |', '|---|---|---|');
      for (const d of rows) {
        const where = sh.flatMap((s) => s.rows.filter((r) => r.dimId === d.id).map((r) => `photo ${s.n} mark #${r.n}`)).join(', ');
        L.push(`| ${d.label.trim() || '(unnamed)'} | ${d.value.trim() || '**MISSING**'} | ${where || ''} |`);
      }
      L.push('');
    }
    const extra = [];
    for (const s of sh) for (const r of s.rows) if (!r.dimId && (r.part === p.id || (s.parts.length === 1 && !s.parts.includes(r.part)))) extra.push([s, r]);
    if (extra.length) {
      L.push('Also marked on the photos:', '', '| What | Value | Source | Where |', '|---|---|---|---|');
      for (const [s, r] of extra) L.push(`| ${WHAT[r.type] || r.name || '(unnamed)'} | ${r.value} | ${r.source} | photo ${s.n} mark #${r.n} |`);
      L.push('');
    }
    if (sh.length) {
      L.push('Photos:', '');
      for (const s of sh) L.push(`- **${s.n}** \`${s.file}\`${s.view ? `: ${s.view}` : ''}${s.caption ? `. ${s.caption}` : ''}${s.boxed?.includes(p.id) ? ' The dashed box labelled with this part’s name shows where it is.' : ''}${s.parts.length > 1 ? ` (also shows ${s.parts.filter((x) => x !== p.id).map((x) => nm(byId(x))).join(', ')})` : ''}`);
      L.push('');
    } else if (p.role !== 'make') L.push('_No photo is tagged to this part._', '');
  };
  const pieces = j.pieces || [], has = (id) => byId(id) || pieces.some((x) => x.id === id), joints = (j.joints || []).filter((x) => has(x.a) && has(x.b));
  const name = (id) => { const n = byId(id) || pieces.find((x) => x.id === id); return (n?.name || '').trim() || 'unnamed'; };
  if (pieces.length || joints.length) {
    L.push('## Assembly: what to make and how the pieces connect', '');
    if (pieces.length) {
      L.push('Pieces to design and print:', '');
      for (const p of pieces) L.push(`- **${name(p.id)}**${p.notes?.trim() ? `: ${p.notes.trim().replace(/\s*\n\s*/g, ' ')}` : ''}`);
      L.push('');
    }
    if (joints.length) {
      L.push('Connections (each is one fit to design):', '');
      joints.forEach((x, i) => L.push(`${i + 1}. ${HOW[x.how] ? HOW[x.how].brief(name(x.a), name(x.b)) : `**${name(x.a)}** connects to **${name(x.b)}**, but how they meet is not said: ask me.`}`));
      L.push('', 'Everything not listed as a piece to design exists already and must not be changed.', '');
      if (sketch) L.push('`assembly.png` is my cross-section sketch of these connections: amber is the piece to make, grey the existing objects, drawn to scale where I typed the sizes. It shows which way round I mean each fit. It is not a design: lengths, wall thickness and the shape between the two ends are yours to work out.', '');
    }
  }
  if (makes.length) { L.push('## Parts to design', ''); makes.forEach(describe); }
  if (exist.length) { L.push('## The real objects in the photos', '', 'These exist already. What I want made (above) has to fit them.', ''); exist.forEach(describe); }

  const loose = [];
  for (const s of shots) for (const r of s.rows) if (!r.dimId && !(r.part && s.parts.includes(r.part)) && s.parts.length !== 1) loose.push([s, r]);
  if (loose.length) {
    L.push('## Marked on photos, not tied to one part', '', '| What | Value | Source | Where |', '|---|---|---|---|');
    for (const [s, r] of loose) L.push(`| ${WHAT[r.type] || r.name || '(unnamed)'} | ${r.value} | ${r.source} | photo ${s.n} mark #${r.n} |`);
    L.push('');
  }
  L.push('## All photos', '', '| # | File | Shows | View | Note |', '|---|---|---|---|---|');
  for (const s of shots) L.push(`| ${s.n} | \`${s.file}\` | ${s.parts.map((x) => nm(byId(x))).join(', ') || 'not tagged'} | ${s.view || ''} | ${[s.caption, s.notes].filter(Boolean).join(' ').replace(/\s*\n\s*/g, ' ')} |`);
  L.push('', 'Pictures in `photos/` carry my markings (lines, sizes, notes). Where a picture is marked there is an unmarked copy with the same name in `photos/clean/`. Pictures were cropped and turned by me; the longest side is at most 1600 px. Every mark has a number (#1, #2…) in its label; “photo 03 mark #2” in this file is the label starting with #2 on photo 03. All label text is horizontal and sits next to its mark; where two would overlap, one is moved and joined to its place by a thin line. A size label is always joined by a thin line to a dot at the middle of the arrow it belongs to. Each marked picture has a strip along the bottom saying what it shows. In the markings, a dashed box with a name in capitals shows where that part is in the photo; the same name on several photos is the same physical object seen from different sides. A green double-headed arrow is a size I measured on the real object and typed in: it spans the thing measured, and its label reads “what it is: size”. A red arrow points at a feature and a red box surrounds one, each with my words for it. Amber, if present, is a size scaled from the photo.', '');

  const q = [];
  if (!(j.goal || '').trim() && !(j.notes || '').trim()) q.push('The goal is not written down.');
  for (const p of j.parts) {
    for (const d of p.dims) if (d.label.trim() && !d.value.trim()) q.push(`${nm(p)}: “${d.label.trim()}” has no value.`);
    if (p.role !== 'make' && !p.dims.some((d) => d.value.trim())) q.push(`${nm(p)}: no typed sizes at all.`);
    if (p.role === 'make' && !p.ends.some((e) => e.to && byId(e.to))) q.push(`${nm(p)}: it is not said which parts it joins.`);
  }
  for (const p of j.parts) for (const g of gaps(p)) q.push(`${nm(p)}: ${g}`);
  if (!pieces.length) q.push('No piece to design is set up in the assembly: confirm with me what to make.');
  for (const p of pieces) if (!joints.some((x) => x.a === p.id || x.b === p.id)) q.push(`${name(p.id)}: it is not connected to anything in the assembly.`);
  for (const x of joints) if (!HOW[x.how]) q.push(`${name(x.a)} and ${name(x.b)}: how they meet (over, inside, end to end) is not said.`);
  L.push('## Open questions', '');
  if (q.length) q.forEach((x) => L.push(`- ${x}`));
  else L.push('- None noted by the tool. Still ask about anything a photo leaves unclear: tapers, how deep a part can slide on, and what is in the way.');
  L.push('');
  return L.join('\n');
}

/** Everything the package holds, as files in memory: the brief, the job data, the photos with their markings and the assembly sketch. */
async function pack(progress = () => {}) {
  await flush();
  const list = files.filter((f) => !job.photos[f]?.skip);
  const lay = await packLayout();
  if (!list.length && !lay.length) throw new Error('there are no photos or 3D parts to pack');
  const entries = [], shots = [], enc = new TextEncoder();
  for (let i = 0; i < list.length; i++) {
    const f = list[i], r = rec(f);
    progress(i + 1, list.length);
    const resp = await fetch(fileURL(f));
    if (!resp.ok) throw new Error(`${short(f)}: ${(await resp.json().catch(() => ({}))).error || resp.statusText}`);
    const bmp = await createImageBitmap(await resp.blob());
    const ps = r.parts.filter(part);
    const n = String(i + 1).padStart(2, '0');
    const out = renderSaved(bmp, r.d || {}, 1600, [
      [`Photo ${n}`, ps.length ? `shows ${ps.map((id) => (part(id).name.trim() || 'unnamed part').toUpperCase()).join(' and ')}` : '', r.view, r.caption.trim()].filter(Boolean).join(' · '),
      'Dashed box + NAME = a part.  Green double arrow = size measured on the real object; its label is joined to it by a line and a dot.',
      'Red arrow / box = a feature.  #n = the mark number used in BRIEF.md.',
    ]);
    bmp.close?.();
    const base = [n, slug(ps.map((id) => part(id).name).join(' and ')) || 'untagged', slug(r.view.split(/[,(]/)[0])].filter(Boolean).join('-');
    const file = `photos/${base}.jpg`;
    entries.push({ name: file, data: await jpeg(out.marked) });
    if (out.hasMarks) entries.push({ name: `photos/clean/${base}.jpg`, data: await jpeg(out.clean) });
    shots.push({ n, file, source: f, parts: ps, view: r.view, caption: r.caption.trim(), notes: (r.d?.notes || '').trim(), rows: out.rows.filter((x) => x.type !== 'tag'), boxed: out.rows.filter((x) => x.type === 'tag').map((x) => x.part) });
  }
  const pv = preview(job);
  if (pv) {
    entries.push({ name: 'assembly.png', data: await new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => {
        const c = document.createElement('canvas');
        c.width = pv.w * 2;
        c.height = pv.h * 2;
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
        c.toBlob(async (bl) => res(new Uint8Array(await bl.arrayBuffer())), 'image/png');
      };
      im.onerror = () => rej(new Error('could not draw the assembly sketch'));
      im.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(pv.svg)}`;
    }) });
  }
  entries.push(...lay);
  const text = brief(job, shots, !!pv) + (lay.length ? '\n## 3D layout\n\nI also placed 3D models of the real parts in one shared space: read `LAYOUT.md` and look at `layout.png`. `layout.scad` has the same places as OpenSCAD variables.\n' : '');
  const data = { ...job, photos: undefined, last: undefined, chat: undefined, notes: undefined, packed: shots.map(({ rows, ...s }) => ({ ...s, marks: rows })) };
  entries.unshift({ name: 'BRIEF.md', data: enc.encode(text) }, { name: 'job.json', data: enc.encode(JSON.stringify(data, null, 1)) });
  return { entries, text };
}
async function build() {
  if (!job) return;
  try {
    const { entries, text } = await pack((i, n) => busy(`Preparing photo ${i} of ${n}…`));
    busy('Writing the package…');
    const name = `${slug(job.name) || 'job'}-cad-package.zip`;
    const saved = await post(name, zip(entries));
    busy(false);
    showBrief(text, 'BRIEF.md', null, 'This is BRIEF.md inside the package. Give the zip to the AI; changes you type here are not written back to it.');
    $('#brief-msg').textContent = `Package saved: ${saved.path}`;
    try {
      await navigator.clipboard.writeText(saved.path);
      $('#brief-msg').textContent += ' (path copied)';
    } catch {}
  } catch (e) {
    busy(false);
    toast(`Could not build the package: ${e.message}`);
  }
}
$('#job-build').addEventListener('click', build);

initAssist({
  job: () => job, dir: () => dir, dirty, pack, toast,
  /** The chat wrote these files into the design folder: new STLs join the 3D layout. Resolves to the names of the parts placed. */
  built: (made, ask) => adoptLayout(made, ask),
  showLayout: () => setView('layout'),
});
initLayout({
  job: () => job, dir: () => dir, dirty, toast, busy,
  parts: () => job?.parts || [],
  partsShown: () => renderParts(),
  /** The layout renamed a part that is also on the photos, or tied a shape to one. */
  partsChanged: () => { giveColors(); dirty(); renderAll(); if (pic.store) picChanged(); },
  /** 3D files in the job folder as they are now (the chat may have built new ones). */
  refresh: async () => { const j = await (await fetch(`api/pics?dir=${encodeURIComponent(dir)}`)).json(); return (models = j.models || []); },
  measure: (path) => document.dispatchEvent(new CustomEvent('caliper-open-model', { detail: { path } })),
  /** Open the chat as a window on the right of the layout, so both stay in view. */
  chat: () => { const vp = $('#viewport').getBoundingClientRect(); setFloat('chat', true, floats.chat || { x: vp.right - 440, y: vp.top + 56, w: 430, h: vp.height - 120 }); $('#chat-input').focus(); },
});

/** For the console and automated checks. */
export const api = { open, close, show, build, flush, get job() { return job; }, get files() { return files; }, get current() { return current; } };
