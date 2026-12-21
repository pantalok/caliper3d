// "Brief for AI" dialog: the measurements as text, ready to copy or download.
const $ = (s) => document.querySelector(s);
const dlg = $('#brief'), ta = $('#brief-text');
let current = { filename: 'brief.md', savePicture: null };

const NOTE = $('#brief-note').textContent;
export function showBrief(text, filename, savePicture, note = NOTE) {
  current = { filename, savePicture };
  $('#brief-note').textContent = note;
  $('#brief-pic').hidden = !savePicture;
  ta.value = text;
  $('#brief-msg').textContent = '';
  dlg.showModal();
  ta.scrollTop = 0;
}
export function download(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
$('#brief-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(ta.value);
    $('#brief-msg').textContent = 'Copied.';
  } catch {
    ta.select();
    $('#brief-msg').textContent = 'Clipboard blocked: the text is selected, press ⌘C / Ctrl+C.';
  }
});
$('#brief-save').addEventListener('click', () => download(new Blob([ta.value], { type: 'text/markdown' }), current.filename));
$('#brief-pic').addEventListener('click', () => current.savePicture?.());
$('#brief-close').addEventListener('click', () => dlg.close());
