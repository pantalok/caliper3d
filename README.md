# Caliper3D

Measure STL and STEP parts (also IGES and BREP) and photos in the browser, then export a clear brief
for designing a box, mount or add-on around them, for example with an AI assistant.

Everything runs in your browser. Files are never uploaded.

## Use it

**Online:** https://pantalok.github.io/caliper3d/ (open a file with Choose file, drag and drop, or paste a picture).

**On your computer** (adds a folder list and opening files by path; needs Node 18 or newer):

```sh
npx github:pantalok/caliper3d                  # run without cloning
npx github:pantalok/caliper3d ~/parts/part.step
```

or from a clone:

```sh
npm install        # once
npm start          # opens http://localhost:8377
node server.js ~/path/to/part.step     # open a file directly
node server.js ~/path/to/folder        # start the file list in a folder
```

Options: `--port 9000`, `--no-open`. The local server only listens on `127.0.0.1`.

The **Sample** button opens a 60 x 40 x 10 mm plate with a 12 mm hole for trying the tools.

Press `H` (or the **Help** button) in the page for a searchable reference of every tool and shortcut.

## Navigate

| Action | Mouse | Keys |
| --- | --- | --- |
| Rotate | drag | |
| Pan | right-drag or middle-drag | |
| Zoom (towards the cursor) | wheel | |
| Fit | | `Z` |
| Iso / Front / Right / Top | | `0` `1` `3` `7` |
| Orthographic, Edges, Wireframe, X-ray | | `O` `E` `W` `X` |

## Measure (3D model)

| Tool | Key | Clicks | Result |
| --- | --- | --- | --- |
| Distance | `D` | 2 points | length plus ΔX, ΔY, ΔZ |
| Angle | `A` | arm, corner, arm | angle, both arm lengths, end-to-end distance |
| Circle | `C` | 3 points on a rim | diameter, radius, centre |
| Face / Hole | `F` | 1 face | length × width and area of a flat face; diameter and depth of a hole or cylinder; radius of a fillet |
| Face to face | `G` | 2 faces | gap between parallel faces, hole-to-hole and hole-to-face spacing, or the angle |
| Thickness | `T` | 1 point | wall thickness straight through the material |

Point clicks snap to corners and sharp edges (`S` toggles snapping). `Esc` cancels, `Delete` removes the selected
measurement, **Copy** puts all results on the clipboard. The section cut lets you reach inside faces.

**Keeping a distance straight.** With the Distance tool active, a bar under the hint chooses how it is measured:

- *Point to point*: the direct line.
- *Along X / Y / Z*: only the distance in that direction, wherever the second click lands.
- *Square to an edge*: click a reference edge, then a point or another edge. The result is the perpendicular gap,
  so two parallel edges give the same number wherever you click along them. Works on parts that are not lined up
  with the axes.
- *Along an edge*: click a reference edge, then a point; measured in the direction of that edge.

**Ruler grid** (`R`, bottom-right bar): graph paper over the part on whichever main plane faces you, numbered from
the part's corner; pick the spacing next to the button. Use it with **Ortho** and a Front / Right / Top view to read
sizes directly. **Size box** (`B`) shows the overall X, Y, Z dimensions.

## Measure on a picture (2D)

Switch to **2D picture** (or open / drop / paste a PNG or JPG). First tell it the scale:

- **Known length** (`K`): for a flat, straight-on picture. Draw along something whose size you know and type the length.
- **Angled photo** (`R`): for a picture taken from the side. Click the four corners of a real rectangle on the part,
  in order, and type `width x height`. Perspective is corrected for everything lying in that same flat plane.

Then **Line** (`L`, Shift keeps it straight) and **Angle** (`A`) measure in real units. **Scribble** (`P`) draws
freehand and **Note** (`T`) types text onto the picture. With no tool active, drag any point to adjust it, and
double-click a line to type what it really measures: it becomes a known length and all other lines update.
**Save PNG** exports the picture with everything drawn on it.

## Brief for a box or add-on (hand-off to an AI)

The numbered panel on the right of the 3D view collects what an AI needs to design an enclosure or mount:

1. **Set the zero point**: *Use part corner* makes the part's lowest left-front corner 0, 0, 0.
2. **Mounting holes**: *Find holes* groups every round hole by size; add only the group you need.
3. **Openings for ports**: *Mark an opening* (`M`) gives a flat, straight-on view; drag a box around each connector
   and name it. Switch side with Front / Right / Top / More….
4. **Say what you want**: wall thickness, clearance, lid, extra parts that must fit.
5. **Export**: *Brief for AI…* (text to copy or download) and *Save 6 views* (one picture of all sides).

Any measurement can be given a name in the box under it; named measurements go into the brief. On pictures,
**Write size** (`D`) lets you pick two points and type the size yourself. Work is saved in the browser per file.

## Notes

- STL files carry no units; set **File is in** if the part was not exported in millimetres. STEP is converted to mm.
- STEP surfaces are tessellated for display, so measurements on curved free-form surfaces are as accurate as the mesh.
  Flat faces, cylinders and holes are recognised and measured from their fitted geometry.
- Picture measurements are only right for things in the calibrated plane; anything nearer or farther reads wrong.
- `npm test` checks the measuring maths against the sample part. `npm run build` writes the hosted version to `dist/`.

## Credits

Built on [three.js](https://threejs.org), [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) and
[occt-import-js](https://github.com/kovacsv/occt-import-js) (OpenCascade). MIT licensed.
