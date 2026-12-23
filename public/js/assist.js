// The Notes and Chat views of a job.
// Notes: a small rich editor (headings, lists, bold) whose text is kept as Markdown in the job.
// Chat: a conversation with Claude about the job, through the Claude Code program on this
// computer, so it runs on the sign-in the user already has there.
import { mdToHtml, htmlToMd } from './md.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
let host = null; // { job(), dir(), dirty(), pack(progress), toast(msg, ok), built(files), showLayout() } given by job.js

// ------------------------------------------------------------------ notes
const ed = $('#notes-ed');
try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch {}
/** Every line lives in a block (paragraph, heading or list), never loose in the editor: the browser's own editing goes wrong otherwise. */
function normalize() {
  for (const c of [...ed.childNodes]) {
    const loose = c.nodeType === 3 ? c.nodeValue.trim() : c.nodeType === 1 && !/^(P|DIV|H1|H2|H3|UL|OL|PRE|TABLE|BLOCKQUOTE)$/.test(c.tagName);
    if (!loose) continue;
    const prev = c.previousSibling;
    if (prev?.dataset?.wrap) prev.append(c);
    else { const p = document.createElement('p'); p.dataset.wrap = '1'; c.before(p); p.append(c); }
  }
  for (const p of ed.querySelectorAll('[data-wrap]')) delete p.dataset.wrap;
}
const blockAt = () => { const n = getSelection().anchorNode; return n && ed.contains(n) ? (n.nodeType === 1 ? n : n.parentElement).closest('#notes-ed > *, #notes-ed li') : null; };
function caretIn(el) {
  const r = document.createRange();
  r.setStart(el, 0);
  r.collapse(true);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}
function cmd(c) {
  ed.focus();
  if (!ed.firstChild) { ed.innerHTML = '<p><br></p>'; caretIn(ed.firstChild); }
  normalize();
  const b = blockAt(), list = b?.closest('ul,ol'), isList = c === 'insertUnorderedList' || c === 'insertOrderedList';
  if (c === 'h1' || c === 'h2' || c === 'p') {
    if (list) document.execCommand(list.tagName === 'OL' ? 'insertOrderedList' : 'insertUnorderedList'); // take the line out of the list first
    document.execCommand('formatBlock', false, `<${c}>`);
  } else {
    if (isList && b && /^H[1-3]$/.test(b.tagName)) document.execCommand('formatBlock', false, '<p>');
    document.execCommand(c);
  }
  normalize();
  saveNotes();
}
function saveNotes() {
  const j = host?.job();
  if (!j) return;
  const md = htmlToMd(ed);
  if (md === (j.notes || '')) return;
  j.notes = md;
  host.dirty();
}
export function renderNotes() {
  const j = host?.job();
  if (!j) return;
  if (htmlToMd(ed) !== (j.notes || '')) ed.innerHTML = mdToHtml(j.notes || '');
}
function appendNote(md) {
  const j = host.job();
  j.notes = [j.notes || '', md.trim()].filter((x) => x.trim()).join('\n\n');
  ed.innerHTML = mdToHtml(j.notes);
  host.dirty();
}
$('#notes-bar').addEventListener('mousedown', (e) => e.preventDefault()); // keep the text selection
$('#notes-bar').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-c]');
  if (!b) return;
  cmd(b.dataset.c);
});
ed.addEventListener('input', () => {
  normalize();
  // typing "# ", "## ", "- " or "1. " at the start of a line turns it into a heading or a list
  const sel = getSelection(), node = sel.anchorNode, block = blockAt();
  if (sel.isCollapsed && node?.nodeType === 3 && block && block.parentElement === ed && /^(P|DIV)$/.test(block.tagName)) {
    const m = /^(#{1,2}|[-*]|1[.)])[ \u00a0]$/.exec(block.textContent);
    if (m) {
      const el = document.createElement(m[1][0] === '#' ? `h${m[1].length}` : m[1][0] === '1' ? 'ol' : 'ul');
      const inner = el.tagName[0] === 'H' ? el : el.appendChild(document.createElement('li'));
      inner.innerHTML = '<br>';
      block.replaceWith(el);
      caretIn(inner);
    }
  }
  saveNotes();
});
ed.addEventListener('paste', (e) => {
  // pasted text comes in as plain text or Markdown, never with another page's styling
  e.preventDefault();
  const t = e.clipboardData.getData('text/plain');
  if (/^\s*(#{1,3}\s|[-*]\s|\d+[.)]\s)/m.test(t) || /\n\s*\n/.test(t)) document.execCommand('insertHTML', false, mdToHtml(t));
  else document.execCommand('insertText', false, t);
});
ed.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && /^[12]$/.test(e.key)) { e.preventDefault(); cmd(`h${e.key}`); }
});

// ------------------------------------------------------------------- chat
const log = $('#chat-log'), input = $('#chat-input');
let status = null, running = null, synced = null, poll = 0;
const chat = () => { const j = host.job(); return (j.chat ||= { session: null, log: [] }); };
const headers = { 'X-Caliper': '1' };

async function checkStatus() {
  try { status = await (await fetch('api/chat/status')).json(); } catch { status = { installed: false, loggedIn: false }; }
  const gate = $('#chat-gate');
  const ok = status.installed && status.loggedIn;
  gate.hidden = ok;
  const online = document.body.classList.contains('hosted'); // no chat there: the form stays in view, greyed out, under a note that says why
  $('#chat-form').hidden = !ok && !online;
  for (const el of document.querySelectorAll('#chat-form textarea, #chat-form button, #chat-empty button, #chat .row.foot select')) el.disabled = online;
  if (online) $('#chat-input').placeholder = 'Read only online: the chat needs the app on your computer';
  if (!ok) {
    $('#chat-gate-text').textContent = status.installed
      ? 'Sign in with your Claude account to chat about this job here. It uses your own Claude subscription.'
      : status.hosted ? 'The chat is not part of the online version: it runs a program on your own computer to design and build parts. Everything else in this job works here and is saved in your folder. For the chat, install Caliper3D and open this same folder with it.'
      : 'Chat needs the Claude Code program on this computer. Install it from claude.com/claude-code, then come back here.';
    $('#chat-login').hidden = !status.installed;
  } else {
    $('#chat-who').textContent = `Signed in to Claude${status.plan ? ` (${status.plan})` : ''} on this computer. The brief and photos of this job are sent to Claude when you ask.`;
    clearInterval(poll);
  }
  for (const [v, label] of [['cad', 'Edit + build CAD files'], ['make', 'Edit + web + build CAD files']]) {
    const o = $(`#chat-can option[value="${v}"]`);
    o.disabled = !status.cad;
    o.textContent = `${label}${status.cad ? '' : ' (run: npm run cad-engine)'}`;
  }
  return ok;
}
$('#chat-login').addEventListener('click', async () => {
  const r = await fetch('api/chat/login', { method: 'POST', headers });
  if (!r.ok) return host.toast((await r.json().catch(() => ({}))).error || 'Could not start the sign-in');
  $('#chat-gate-text').textContent = 'A Claude sign-in page has opened in your browser. Finish it there; this page continues by itself.';
  clearInterval(poll);
  poll = setInterval(checkStatus, 2500);
});

const ASKS = ['What is still missing before this can be designed?', 'Check my connections and sizes for mistakes', 'What should I measure next, and how?'];
const LAYOUT_ASKS = ['Design a box that holds the parts in my 3D layout', 'What do you need to know before designing a box for these parts?', 'Check my 3D layout: does anything overlap or hang in the air?'];
function bubble(m, i) {
  const d = document.createElement('div');
  d.className = `msg ${m.who}`;
  if (m.who === 'ai') {
    const bad = (m.work || []).filter((s) => s.bad).length;
    const work = m.work?.length ? `<details class="work"${m.live ? ' open' : ''}><summary>How it got there: ${m.work.length} step${m.work.length > 1 ? 's' : ''}${bad ? `, ${bad} that did not fit or build at first` : ''}</summary><ol>${m.work.map((s) => `<li class="${s.bad ? 'bad' : ''}">${s.body ? `<details><summary>${esc(s.title)}</summary><pre>${esc(s.body)}</pre></details>` : esc(s.title)}</li>`).join('')}</ol></details>` : '';
    d.innerHTML = `${m.live ? work : ''}<div class="md">${mdToHtml(m.text)}</div>${m.live ? '' : work}${m.note ? `<div class="looking">${esc(m.note)}</div>` : ''}${m.text && !m.live ? `<button class="mini" data-note="${i}" title="Copy this answer to the end of your Notes">+ Add to notes</button>` : ''}${m.files?.length ? `<div class="made">Files in the design folder: ${m.files.map((f) => (/\.(stl|step|stp)$/i.test(f) ? `<a class="mini" data-path="${esc(`${m.dir}/${f}`)}" title="Look at ${esc(f)} in the 3D view. Back to job photos brings you back." href="?file=${encodeURIComponent(`${m.dir}/${f}`)}">${esc(f)} ▸ 3D</a>` : `<span>${esc(f)}</span>`)).join(' ')}${m.placed?.length ? `<button class="mini" data-lay title="See how it fits: the 3D layout, where you can cut it open and read the gaps">${esc(m.placed.join(', '))} ▸ 3D layout</button>` : ''}<div class="muted">${esc(m.dir)}</div></div>` : ''}${m.prev !== undefined ? `<span class="looking">Changed your notes</span><button class="mini" data-undo="${i}" title="Put your notes back as they were before this answer">Undo notes change</button>` : ''}`;
  } else d.textContent = m.text;
  return d;
}
export function renderChat() {
  if (!host?.job()) return;
  const c = chat();
  log.replaceChildren(...c.log.map(bubble));
  $('#chat-empty').hidden = c.log.length > 0;
  // with parts in the 3D layout, the questions offered are about designing around them
  const lay = (host.job().scene?.items || []).some((i) => i.role !== 'make');
  [...document.querySelectorAll('#chat-empty button[data-q]')].forEach((b, i) => { b.textContent = (lay ? LAYOUT_ASKS : ASKS)[i]; });
  $('#chat-new').hidden = !c.log.length;
  $('#chat-model').value = c.model || '';
  $('#chat-can').value = c.can || 'read';
  log.scrollTop = log.scrollHeight;
  checkStatus();
}
for (const k of ['model', 'can']) $(`#chat-${k}`).addEventListener('change', (e) => { chat()[k] = e.target.value; host.dirty(); });
log.addEventListener('click', (e) => {
  const a = e.target.closest('.made a');
  if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey) { // a plain click stays in this page; Cmd/Ctrl-click opens a new tab
    e.preventDefault();
    document.dispatchEvent(new CustomEvent('caliper-open-model', { detail: { path: a.dataset.path } }));
    return;
  }
  if (e.target.closest('button[data-lay]')) return host.showLayout();
  const u = e.target.closest('button[data-undo]');
  if (u) {
    const m = chat().log[u.dataset.undo];
    host.job().notes = m.prev;
    delete m.prev;
    host.dirty();
    renderNotes();
    renderChat();
    return;
  }
  const b = e.target.closest('button[data-note]');
  if (!b) return;
  appendNote(chat().log[b.dataset.note].text);
  b.textContent = 'Added to notes';
  b.disabled = true;
});
$('#chat-empty').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-q]');
  if (b) send(b.textContent);
});
$('#chat-new').addEventListener('click', () => {
  if (running || !confirm('Start a new chat? The current conversation is cleared.')) return;
  const old = chat();
  host.job().chat = { session: null, log: [], model: old.model, can: old.can };
  host.dirty();
  renderChat();
});

const stampOf = (j) => JSON.stringify({ ...j, chat: 0, last: 0 });
/** Send the job as it is now (brief, photos with markings, assembly sketch) to the chat's working copy. */
async function sync(say) {
  const j = host.job(), stamp = stampOf(j);
  if (stamp === synced) return false;
  const { entries } = await host.pack((i, n) => say(`Preparing photo ${i} of ${n}…`));
  say('Sending the job…');
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const r = await fetch(`api/chat/file?dir=${encodeURIComponent(host.dir())}&name=${encodeURIComponent(e.name)}${i ? '' : '&reset=1'}`, { method: 'POST', headers, body: e.data });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  }
  const changed = synced !== null;
  synced = stamp;
  return changed;
}

async function send(text) {
  text = text.trim();
  if (!text || running || !host.job()) return;
  if (!(await checkStatus())) return;
  const c = chat(), me = { who: 'me', text }, ai = { who: 'ai', text: '', live: true, note: 'Getting ready…' };
  c.log.push(me, ai);
  input.value = '';
  $('#chat-empty').hidden = true;
  log.append(bubble(me, c.log.length - 2));
  let el = bubble(ai, c.log.length - 1);
  log.append(el);
  const paint = () => { const n = bubble(ai, c.log.length - 1); el.replaceWith(n); el = n; log.scrollTop = log.scrollHeight; };
  paint();
  running = new AbortController();
  $('#chat-send').textContent = 'Stop';
  let ask = text;
  try {
    const changed = await sync((s) => { ai.note = s; paint(); });
    if (changed && c.session) ask = `(I changed the job since my last message. Read BRIEF.md again, and look at the photos again if it matters.)\n\n${text}`;
    const can = c.can || 'read';
    if (c.session && (c.asked || 'read') !== can) ask = `(${{ read: 'From now on you can only read the job again.', edit: 'From now on you may edit my notes and write files in the design folder.', web: 'From now on you may edit my notes, write files in the design folder and search the web.', cad: 'From now on you may edit my notes, write files in the design folder and build CAD files with the build tool. You cannot search the web.', make: 'From now on you may edit my notes, write files in the design folder, search the web and build CAD files with the build tool.' }[can]})\n\n${ask}`;
    c.asked = can;
    for (let attempt = 0; attempt < 2; attempt++) {
      ai.note = 'Thinking…';
      paint();
      const r = await fetch(`api/chat?dir=${encodeURIComponent(host.dir())}`, { method: 'POST', headers, body: JSON.stringify({ text: ask, session: c.session, model: c.model || '', can: c.can || 'read', notes: host.job().notes || '' }), signal: running.signal });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
      const reader = r.body.getReader(), dec = new TextDecoder();
      let buf = '', lost = false, due = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let k;
        while ((k = buf.indexOf('\n')) >= 0) {
          const ev = JSON.parse(buf.slice(0, k));
          buf = buf.slice(k + 1);
          if (ev.t === 'text') { ai.text += ev.v; ai.note = ''; }
          else if (ev.t === 'look') ai.note = `${ev.v}…`;
          else if (ev.t === 'work') (ai.work ||= []).push(ev.v);
          else if (ev.t === 'files') { ai.files = ev.v; ai.dir = ev.dir; }
          else if (ev.t === 'notes') {
            // it rewrote the notes: take them over, and keep the old text so one click puts it back
            const j = host.job(), same = stampOf(j) === synced;
            ai.prev = j.notes || '';
            j.notes = ev.v;
            if (same) synced = stampOf(j); // its working copy already has this text
            renderNotes();
          }
          else if (ev.t === 'done') c.session = ev.session;
          else if (ev.t === 'error') { if (ev.v === 'lost') lost = true; else throw new Error(ev.v); }
        }
        if (performance.now() > due) { paint(); due = performance.now() + 80; }
      }
      if (!lost) break;
      // the earlier conversation is gone on the computer's side (its files were cleaned up): start again with a recap
      c.session = null;
      const before = c.log.slice(0, -2).slice(-12).map((m) => `${m.who === 'me' ? 'Me' : 'You'}: ${m.text}`).join('\n\n');
      ask = before ? `Our conversation so far, for context:\n\n${before}\n\nMy new message:\n\n${text}` : text;
      if (attempt) throw new Error('Claude could not continue the conversation');
    }
    if (!ai.text.trim()) ai.text = '_(no answer)_';
  } catch (e) {
    if (e.name === 'AbortError') ai.text += ai.text ? '\n\n_(stopped)_' : '_(stopped)_';
    else { ai.text += `${ai.text ? '\n\n' : ''}_Could not get an answer: ${e.message}_`; checkStatus(); }
  }
  if (ai.files?.length) { try { ai.placed = await host.built(ai.files, text); } catch { /* the files are still listed */ } }
  ai.note = '';
  delete ai.live;
  delete ai.note;
  running = null;
  $('#chat-send').textContent = 'Send';
  if (c.log.length > 200) c.log.splice(0, c.log.length - 200);
  host.dirty();
  renderChat();
  input.focus();
}
$('#chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (running) running.abort();
  else send(input.value);
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!running) send(input.value); }
});

export function init(h) { host = h; }
export function reset() { synced = null; if (running) running.abort(); clearInterval(poll); }
