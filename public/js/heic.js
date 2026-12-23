// HEIC photos (the iPhone format). Safari reads them by itself and the local app converts them on a Mac;
// anywhere else the picture is decoded here in the browser. The decoder is about 2 MB, so it is only
// fetched after the user agrees, and the answer is kept so the question comes once.
const KEY = 'caliper-heic';
const BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);

export function isHeic(name, buffer) {
  if (/\.hei[cf]$/i.test(name || '')) return true;
  if (!buffer || buffer.byteLength < 12) return false;
  const b = new Uint8Array(buffer, 0, 12), s = (i) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
  return s(4) === 'ftyp' && BRANDS.has(s(8));
}

let asking = null; // one question at a time, however many photos wait for the answer
function ask(name) {
  try { if (localStorage.getItem(KEY) === 'yes') return Promise.resolve(true); } catch { /* ask */ }
  return (asking ||= new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'laydlg';
    d.id = 'heic-ask';
    d.innerHTML = `<form method="dialog"><strong>Open this HEIC photo?</strong>
      <p></p>
      <p class="muted">The photo stays on your computer: it is converted here in the browser and never uploaded. You are asked this once.</p>
      <footer><button value="yes" class="primary">Load the decoder and open</button><button value="no">Cancel</button></footer></form>`;
    d.querySelector('p').textContent = `${name || 'This photo'} is in the iPhone's HEIC format, which this browser cannot read by itself. Caliper3D can load a decoder for it (about 2 MB, one time).`;
    document.body.append(d);
    d.addEventListener('close', () => {
      const yes = d.returnValue === 'yes';
      d.remove();
      if (yes) try { localStorage.setItem(KEY, 'yes'); } catch { /* asks again next time */ }
      resolve(yes);
    });
    d.showModal();
  }).finally(() => { asking = null; }));
}

let worker = null, seq = 0;
function decode(buffer) {
  worker ??= new Worker(new URL('./heic-worker.js', import.meta.url), { type: 'module' });
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const done = (e) => {
      if (e.type === 'message' && e.data.id !== id) return;
      worker.removeEventListener('message', done);
      worker.removeEventListener('error', done);
      if (e.type === 'error') { worker = null; reject(new Error('the HEIC decoder could not be loaded')); } else if (e.data.error) reject(new Error(e.data.error));
      else resolve(e.data);
    };
    worker.addEventListener('message', done);
    worker.addEventListener('error', done);
    worker.postMessage({ id, buffer }); // a copy: the caller keeps its buffer
  });
}

/** The picture as an ImageBitmap, after asking. Errors carry `heic: true` and a message fit to show. */
export async function heicBitmap(name, buffer) {
  const fail = (m) => Object.assign(new Error(m), { heic: true });
  if (!(await ask(name))) throw fail('HEIC photos need the decoder. Open it again to load the decoder, or convert the photo to JPG');
  let d;
  try { d = await decode(buffer); } catch (e) { throw fail(`this HEIC photo could not be read (${e.message})`); }
  return createImageBitmap(new ImageData(new Uint8ClampedArray(d.data), d.width, d.height));
}
