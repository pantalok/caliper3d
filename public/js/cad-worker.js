// Classic worker: tessellates STEP / IGES / BREP with OpenCascade (occt-import-js, WASM)
// and returns one merged triangle mesh.
importScripts('../vendor/occt/occt-import-js.js');

let occtPromise = null;

onmessage = async (e) => {
  const { id, kind, buffer } = e.data;
  try {
    occtPromise ??= occtimportjs({ locateFile: (f) => new URL('../vendor/occt/' + f, self.location.href).href });
    const occt = await occtPromise;
    const params = {
      linearUnit: 'millimeter',
      linearDeflectionType: 'bounding_box_ratio',
      linearDeflection: 0.0005,
      angularDeflection: 0.2,
    };
    const bytes = new Uint8Array(buffer);
    const res = kind === 'step' ? occt.ReadStepFile(bytes, params) : kind === 'iges' ? occt.ReadIgesFile(bytes, params) : occt.ReadBrepFile(bytes, params);
    if (!res || !res.success) throw new Error('The CAD kernel could not read this file');

    let nv = 0, ni = 0, hasNormals = true, hasColor = false;
    for (const m of res.meshes) {
      nv += m.attributes.position.array.length / 3;
      ni += m.index.array.length;
      if (!m.attributes.normal) hasNormals = false;
      if (m.color || (m.brep_faces || []).some((f) => f.color)) hasColor = true;
    }
    if (ni === 0) throw new Error('No solid or surface geometry found in this file');

    const positions = new Float32Array(nv * 3);
    const normals = hasNormals ? new Float32Array(nv * 3) : null;
    const index = new Uint32Array(ni);
    const colors = hasColor ? new Float32Array(nv * 3) : null;
    const DEF = [0.62, 0.69, 0.77];
    let vo = 0, io = 0;
    for (const m of res.meshes) {
      const p = m.attributes.position.array;
      positions.set(p, vo * 3);
      if (normals) normals.set(m.attributes.normal.array, vo * 3);
      const idx = m.index.array;
      for (let i = 0; i < idx.length; i++) index[io + i] = idx[i] + vo;
      if (colors) {
        const base = m.color || DEF;
        for (let i = 0; i < p.length / 3; i++) colors.set(base, (vo + i) * 3);
        for (const f of m.brep_faces || []) {
          if (!f.color) continue;
          for (let t = f.first; t <= f.last; t++) for (let k = 0; k < 3; k++) colors.set(f.color, (vo + idx[3 * t + k]) * 3);
        }
      }
      vo += p.length / 3;
      io += idx.length;
    }
    const out = { id, positions, normals, index, colors, parts: res.meshes.length };
    postMessage(out, [positions.buffer, index.buffer, ...(normals ? [normals.buffer] : []), ...(colors ? [colors.buffer] : [])]);
  } catch (err) {
    postMessage({ id, error: String((err && err.message) || err) });
  }
};
