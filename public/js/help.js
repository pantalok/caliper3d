// In-page help: a side drawer that stays open while you work.
const $ = (s) => document.querySelector(s);
const panel = $('#help'), search = $('#help-search');
const typing = (e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.target.isContentEditable;

function setOpen(open) {
  panel.hidden = !open;
  $('#help-btn').classList.toggle('on', open);
  if (open) {
    // start on the section for the mode in use
    const id = document.body.classList.contains('mode-2d') ? 'h-2d' : 'h-3d';
    if (!search.value) document.getElementById(id)?.scrollIntoView({ block: 'start' });
  }
}
function filter() {
  const q = search.value.trim().toLowerCase();
  let shown = 0;
  for (const sec of panel.querySelectorAll('section')) {
    let any = false;
    for (const row of sec.querySelectorAll('tr, li, p')) {
      const hit = !q || row.textContent.toLowerCase().includes(q) || sec.querySelector('h3').textContent.toLowerCase().includes(q);
      row.hidden = !hit;
      any ||= hit;
    }
    sec.hidden = !any;
    if (any) shown++;
  }
  $('#help-none').hidden = shown > 0;
}

$('#help-btn').addEventListener('click', () => setOpen(panel.hidden));
$('#help-close').addEventListener('click', () => setOpen(false));
$('#steps-help').addEventListener('click', () => {
  setOpen(true);
  document.getElementById('h-ai')?.scrollIntoView({ block: 'start' });
});
search.addEventListener('input', filter);
$('#help-nav').addEventListener('click', (e) => {
  const a = e.target.closest('a[data-go]');
  if (!a) return;
  e.preventDefault();
  search.value = '';
  filter();
  document.getElementById(a.dataset.go)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
});
// capture phase: runs before the viewer's own shortcuts
window.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape' && !panel.hidden && (!typing(e) || e.target === search)) {
    setOpen(false);
    e.stopImmediatePropagation();
    e.preventDefault();
  } else if ((e.key === '?' || e.key.toLowerCase() === 'h') && !typing(e) && !e.metaKey && !e.ctrlKey && !e.altKey) {
    setOpen(panel.hidden);
    e.stopImmediatePropagation();
    e.preventDefault();
  }
}, true);
