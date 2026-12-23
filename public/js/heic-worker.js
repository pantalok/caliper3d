// Decodes a HEIC photo off the main thread, with libheif built for the browser.
import factory from '../vendor/heif/libheif-bundle.mjs';

let lib = null;
self.onmessage = async (e) => {
  const { id, buffer } = e.data;
  try {
    lib ||= await factory();
    const pics = new lib.HeifDecoder().decode(new Uint8Array(buffer));
    if (!pics?.length) throw new Error('no picture found in the file');
    const pic = pics[0], width = pic.get_width(), height = pic.get_height();
    const out = await new Promise((resolve, reject) => {
      pic.display({ data: new Uint8ClampedArray(width * height * 4), width, height }, (d) => (d ? resolve(d) : reject(new Error('the picture could not be decoded'))));
    });
    for (const p of pics) p.free?.();
    self.postMessage({ id, width, height, data: out.data.buffer }, [out.data.buffer]);
  } catch (err) {
    self.postMessage({ id, error: err?.message || String(err) });
  }
};
