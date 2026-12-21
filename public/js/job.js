// Job: a folder of photos turned into a package an AI can design a printable part from.
// A job has parts (things that exist, and things to design), photos tagged to those parts,
// sizes per part, and how the new parts join the existing ones. It is saved as
// caliper-job.json in the photo folder; the package is a zip written next to it.
import { state as pic, hooks, openImage, setTool, setMode, rotate, uncrop, renderSaved, changed as picChanged, is2D, remove as picRemove, toScreen, amend, splitSize } from './image2d.js';
import { showBrief } from './brief.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const COLORS = ['#4cc9f0', '#7ee081', '#ff5d73', '#b197fc', '#ffa94d', '#f783ac', '#63e6be', '#ffd43b'];
const FITS = { over: 'slides over the outside of', into: 'plugs into the inside of', onto: 'clamps or butts onto' };

let job = null, dir = null, files = [], current = null, active = null, offered = null;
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
    if (!r.ok || (!j.pics.length && !j.hasJob)) return;
    offered = j;
    b.textContent = j.hasJob ? 'Open the job in this folder' : `Start a job from ${j.pics.length} photo${j.pics.length > 1 ? 's' : ''} here`;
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
    job = saved.job || { version: 1, name: dir.split(/[\\/]/).filter(Boolean).pop() || 'job', goal: '', printer: '', cad: 'cadquery', parts: [], photos: {} };
    job.parts ||= [];
    job.photos ||= {};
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
  active = job.parts[0]?.id || null;
  current = null;
  document.body.classList.add('has-job');
  setMode('2d');
  history.replaceState(null, '', `?job=${encodeURIComponent(dir)}`);
  $('#job-title').textContent = job.name;
  $('#job-goal').value = job.goal || '';
  $('#job-saved').textContent = saved.job ? 'saved' : '';
  renderAll();
  const first = files.find((f) => f === job.last) || files[0];
  if (first) await show(first);
  if (!saved.job) dirty();
  return true;
}
async function close() {
  await flush();
  job = null;
  document.body.classList.remove('has-job');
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
/** The photo a size was typed on. */
const photoOfDim = (id) => files.find((f) => (f === current && pic.store ? pic.items : job.photos[f]?.d?.items || []).some((it) => it.dimId === id));
function renderCounts() { renderParts(); }
// The list on the left only shows what was marked on the photos; everything is typed on the photo.
function renderParts() {
  $('#parts-empty').hidden = job.parts.length > 0;
  $('#parts').innerHTML = job.parts.map((p) => {
    const n = photosOf(p.id).length;
    const sizes = p.dims.filter((d) => d.value.trim()).map((d) => `<li data-dim="${d.id}" title="Show the photo this size is on"><b>${esc(d.value)}</b> ${esc(d.label)}</li>`).join('');
    return `<li data-id="${p.id}"><div class="phead"><i class="dot" style="background:${color(p.id)}"></i><span class="pn">${esc(p.name) || 'Unnamed part'}</span><button class="x" data-act="rename" title="Rename this part" aria-label="Rename">✎</button><button class="x" data-act="del-part" title="Remove this part, its boxes and its sizes" aria-label="Remove">×</button></div><div class="cnt muted">${n ? `on ${n} photo${n > 1 ? 's' : ''}` : 'not boxed on any photo yet'}${sizes ? '' : ' · no sizes yet'}</div>${sizes ? `<ul class="sizes">${sizes}</ul>` : ''}</li>`;
  }).join('');
  renderTodo();
}
/** What an AI would still have to guess about a part, judged from the names of its sizes. */
function gaps(p) {
  const g = [], names = p.dims.map((d) => d.label).join(' | ');
  const unnamed = p.dims.filter((d) => d.value.trim() && !d.label.trim());
  if (unnamed.length) g.push(`${unnamed.map((d) => d.value).join(', ')} ${unnamed.length > 1 ? 'have' : 'has'} no name: double-click it and say what it measures.`);
  const miss = [];
  if (!/\b(outer|outside|od)\b/i.test(names)) miss.push('outer diameter');
  if (!/\b(inner|inside|id|bore)\b/i.test(names)) miss.push('inner diameter');
  if (!/(depth|deep|length|long|slide|insert|usable|far)/i.test(names)) miss.push('how far a connector can slide on or in');
  if (!/(taper|back|second|ring|step|\bat\b)/i.test(names)) miss.push('a second diameter further back (taper or step)');
  if (miss.length) g.push(`not measured yet: ${miss.join('; ')}.`);
  return g;
}
function todo() {
  const t = [];
  if (!job.parts.length) t.push('Press <b>+ New part</b> on the photo, drag a box around one object and name it.');
  for (const p of job.parts) {
    const n = esc(p.name) || 'Unnamed part';
    if (!photosOf(p.id).length) t.push(`${n}: box it on a photo.`);
    else if (!p.dims.some((d) => d.value.trim())) t.push(`${n}: add its sizes with <b>Size</b>.`);
    else for (const g of gaps(p)) t.push(`${n}: ${esc(g)}`);
  }
  const goal = (job.goal || '').trim();
  if (!goal) t.push('Say what you want made (box above).');
  else if (!/(over|outside|around|inside|into|plug|insert|sleeve)/i.test(goal)) t.push('In the box above, say how the new part meets each one: over the outside, or plugged inside.');
  return t;
}
function renderTodo() {
  const t = todo();
  $('#job-todo').innerHTML = t.length ? `<div class="sub">Next</div><ul>${t.map((x) => `<li>${x}</li>`).join('')}</ul>` : '<div class="sub ok">Ready to build</div>';
}
function renderStrip() {
  $('#strip').innerHTML = files.map((f, i) => {
    const r = job.photos[f];
    const dots = (r?.parts || []).filter(part).map((id) => `<i class="dot" style="background:${color(id)}" title="${esc(part(id).name)}"></i>`).join('');
    return `<button class="ph${f === current ? ' current' : ''}${r?.skip ? ' skip' : ''}" data-name="${esc(f)}" title="${esc(f)}${r?.caption ? `: ${esc(r.caption)}` : ''}"><img loading="lazy" alt="" src="${esc(fileURL(f, 240))}"><span class="n">${i + 1}</span><span class="dots">${dots || (r?.skip ? '' : '<i class="q">?</i>')}</span></button>`;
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

// ------------------------------------------------------------------ events
$('#job-start').addEventListener('click', () => offered && open(offered.dir));
$('#job-close').addEventListener('click', close);
$('#job-goal').addEventListener('input', (e) => { job.goal = e.target.value; dirty(); renderTodo(); });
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
$('#parts').addEventListener('click', (e) => {
  const li = e.target.closest('#parts > li');
  const p = li && part(li.dataset.id);
  if (!p) return;
  const act = e.target.closest('[data-act]')?.dataset.act, size = e.target.closest('li[data-dim]');
  if (act === 'del-part') {
    const n = photosOf(p.id).length;
    if ((n || p.dims.length) && !confirm(`Remove “${p.name || 'Unnamed part'}”? Its boxes and sizes on ${n} photo${n === 1 ? '' : 's'} go too.`)) return;
    removePart(p);
  } else if (act === 'rename') {
    const v = prompt('Name of this part', p.name);
    if (v === null || !v.trim()) return;
    p.name = v.trim();
    dirty();
    renderAll();
    if (pic.store) picChanged();
  } else if (size) {
    const f = photoOfDim(size.dataset.dim);
    if (f && f !== current) show(f);
  }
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
  if (!job || !is2D() || document.querySelector('dialog[open]') || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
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
export function brief(j, shots) {
  const nm = (p) => p?.name?.trim() || 'Unnamed part';
  const byId = (id) => j.parts.find((p) => p.id === id);
  const L = [`# CAD job: ${j.name}`, ''];
  L.push('This package asks you to design 3D-printable parts from photos and hand measurements. Read this file first, then look at every picture in `photos/`.', '');
  L.push('## What I want', j.goal.trim() || '_(not written yet: ask me)_', '');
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
  if (!j.goal.trim()) q.push('The goal is not written down.');
  for (const p of j.parts) {
    for (const d of p.dims) if (d.label.trim() && !d.value.trim()) q.push(`${nm(p)}: “${d.label.trim()}” has no value.`);
    if (p.role !== 'make' && !p.dims.some((d) => d.value.trim())) q.push(`${nm(p)}: no typed sizes at all.`);
    if (p.role === 'make' && !p.ends.some((e) => e.to && byId(e.to))) q.push(`${nm(p)}: it is not said which parts it joins.`);
  }
  for (const p of j.parts) for (const g of gaps(p)) q.push(`${nm(p)}: ${g}`);
  if (j.goal.trim() && !/(over|outside|around|inside|into|plug|insert|sleeve)/i.test(j.goal)) q.push('It is not said whether the new part goes over the outside of each object or plugs inside it.');
  L.push('## Open questions', '');
  if (q.length) q.forEach((x) => L.push(`- ${x}`));
  else L.push('- None noted by the tool. Still ask about anything a photo leaves unclear: tapers, how deep a part can slide on, and what is in the way.');
  L.push('');
  return L.join('\n');
}

async function build() {
  if (!job) return;
  await flush();
  const list = files.filter((f) => !job.photos[f]?.skip);
  if (!list.length) return toast('There are no photos to pack');
  const entries = [], shots = [], enc = new TextEncoder();
  try {
    for (let i = 0; i < list.length; i++) {
      const f = list[i], r = rec(f);
      busy(`Preparing photo ${i + 1} of ${list.length}…`);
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
    const text = brief(job, shots);
    const data = { ...job, photos: undefined, last: undefined, packed: shots.map(({ rows, ...s }) => ({ ...s, marks: rows })) };
    entries.unshift({ name: 'BRIEF.md', data: enc.encode(text) }, { name: 'job.json', data: enc.encode(JSON.stringify(data, null, 1)) });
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

/** For the console and automated checks. */
export const api = { open, close, show, build, flush, get job() { return job; }, get files() { return files; }, get current() { return current; }, todo };
