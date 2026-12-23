# Caliper3D

Measure STL and STEP parts (also IGES and BREP) and photos in the browser, then export a clear brief
for designing a box, mount or add-on around them, for example with an AI assistant.

Everything runs in your browser. Files are never uploaded.

## Demo: from photos to a printable part

**[▶ Watch the 2-minute demo](https://pantalok.github.io/caliper3d/demo.html)** (plays in the browser, no sound; the file is [docs/demo.mp4](docs/demo.mp4)). It follows the sample job in
`samples/dustcollector`: a connector between a miter saw's dust port and a dust-collector hose.
The chat answer in the video is a scripted example, not a live conversation.

| | |
|---|---|
| **1. Notes.** Start a job on a folder of photos and write what you want made, in your own words. | ![Notes](docs/demo/1-notes.jpg) |
| **2. Photos.** Box each real part, name it, then drag across what you measured and type the size on the photo. | ![Sizes on a photo](docs/demo/2-photo-sizes.jpg) |
| **3. Other views.** On another photo pick the part you already named and reuse its sizes with a click. | ![Reusing parts and sizes](docs/demo/3-reuse.jpg) |
| **4. Tidy up.** Crop to what matters; turn and undo are next to it. | ![Crop](docs/demo/4-crop.jpg) |
| **5. Assembly.** Add the piece to make and show how it meets each part: over, inside or end to end. The cross-section sketch is your check. | ![Assembly](docs/demo/5-assembly.jpg) |
| **6. Chat.** Ask for the part. You choose what the chat may do: read only, edit notes, build CAD files, search the web. | ![Chat](docs/demo/6-chat.jpg) |
| **7. STL.** Open the STL it built in the 3D view, check the sizes, then slice and print it. | ![STL in the 3D view](docs/demo/7-stl.jpg) |

The details are under [Job: a folder of photos to a package for an AI](#job-a-folder-of-photos-to-a-package-for-an-ai-local-server-only).

## Use it

**Online:** https://pantalok.github.io/caliper3d/ (choose one or several files, or a whole folder; drag and drop them; or paste a picture. Several files become a list to click through. In Chrome or Edge, **Folder…** opens a folder to work in: a job with photos, named parts, sizes and the 3D layout can be started there and is saved into that folder, with nothing uploaded. Only the chat needs the app on your own machine).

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

### Install for the photo-to-STL workflow (chat and CAD)

Measuring needs nothing more than the above. To have the Chat tab design a part and build its STL, set these up once:

1. **A copy on your computer**, with Node.js 20 or newer:
   ```sh
   git clone https://github.com/pantalok/caliper3d.git
   cd caliper3d
   npm install
   ```
2. **The CAD engine**:
   ```sh
   npm run cad-engine
   ```
   This downloads the official OpenSCAD WebAssembly build from openscad.org (about 11 MB, one pinned version, verified
   against a pinned SHA-256) into `vendor/openscad/`. Nothing is installed on your system and you do not need the
   OpenSCAD app.
3. **Claude Code, signed in.** Install it from https://claude.com/claude-code. If you are not signed in yet, the Chat tab
   shows a **Sign in to Claude** button. The chat runs on your own Claude subscription; there is no API key to set up.
4. **Start it**:
   ```sh
   node server.js samples/dustcollector      # the finished example
   node server.js ~/photos/my-job            # or your own folder of photos
   ```
   In the page press **Open the job in this folder** (the sample) or **Start a job from N photos here** (a new folder).
5. **Make a part.** In the Chat tab set **Can** to **Edit + build CAD files** and ask, for example
   *"Make the two fit-test rings from my notes"*. The OpenSCAD source and the STL appear in the job's `design/` folder.
   Click the STL link under the answer to check it in the 3D view, then open the STL in your slicer (Cura and the like).

If *build CAD files* is greyed out, step 2 has not been run in this copy; if Chat says it needs Claude Code, step 3 is
missing. Restart the server after either. HEIC photos (iPhone) in a job or folder are converted
by the Mac; opened through **Choose files…** in a browser that cannot read them, the app asks once and then decodes them
in the browser. In a job on Windows or Linux, convert them to JPG first.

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

**Crop** (`C`) cuts the picture down to what matters, ⟲ ⟳ turn it a quarter, and **Uncrop** brings the full picture back;
everything drawn on it moves along.

Then **Line** (`L`, Shift keeps it straight) and **Angle** (`A`) measure in real units. **Scribble** (`P`) draws
freehand and **Note** (`T`) types text onto the picture. With no tool active, drag any point to adjust it, and
double-click a line to type what it really measures: it becomes a known length and all other lines update.
**Save PNG** exports the picture with everything drawn on it.

## Job: a folder of photos to a package for an AI (local server only)

For designing a part that has to fit real objects you photographed, for example a hose connector.

**Try it on the sample job:** `node server.js samples/dustcollector`, then **Open the job in this folder**: a finished example, a connector between a
miter saw's dust port and a dust-collector hose: ten photos with the parts boxed and sized, notes, the assembly, and in
`design/` the OpenSCAD files and STLs of the two fit-test rings that came out of it.

1. Start the server on the photo folder (`node server.js ~/photos/dust-hose`) or browse to it, then press
   **Start a job from N photos here**. Photos in sub-folders are included; HEIC photos open on a Mac.
2. **Parts bar** (top left of the photo): press **+ New part** (`G`), drag a box around one object and name it.
   On the next photos, click that name in the bar and drag a box around the same object: no typing, and that ties
   the views together. Marks drawn inside a part's box belong to that part.
   The list on the left only mirrors what you marked: ✎ renames a part, × removes it with its boxes and sizes.
   Say anything else you want in the box above it, in your own words.
3. **Sizes** go straight onto a photo: pick **Size** (`D`), drag across the thing you measured, and type the size and
   what it is, e.g. `58.4 mm outer diameter`. It is drawn as a double-headed arrow and added to that part's list.
   **Arrow** (`W`) and **Box** (`B`) point at or surround a feature, with your words for it.
   On another photo of the same part, drag the Size arrow and click one of the part's sizes offered under the text
   box to reuse it: the same size is then shown on both views. Double-click any mark to retype it; click a
   part's box to pick a different part for it, name a new one, rename the part everywhere, or remove the box. **Undo** (⌘Z) steps back through every change, crops included.
4. **Photos** (strip at the bottom, ← → to step): add a caption if it helps,
   **Crop** (`C`) and turn it, and mark it up with the picture tools. A photo with two parts asks which part each mark belongs to.
5. **Assembly** (second tab on the left): every part from the photos is a card. **+ Piece to make** adds a card for
   what you want designed. Drag from a card's ● to another card to connect the two, then pick how they meet: one
   goes over the other, one goes inside the other, or end to end. Any number of pieces and connections. Each part card has **⟳** to turn its picture and **n/N ▸** to show another photo of it, so
   the card can point the way the part sits. Put the cards in the order the pieces go, left to right: the **cross-section preview**
   at the bottom redraws to scale from the typed diameters (grey = existing, amber = piece to make) and says what fits over or inside what.
   The same drawing goes into the package as `assembly.png`.
   **Notes** tab: free notes for the designer in a small editor (headings, lists, bold; typing `# `, `- ` or `1. ` works too).
   This is the first tab and the place to say what you want made; it goes into `BRIEF.md` as "What I want".
   **⧉ Float** on Notes, Assembly or Chat opens it as a movable, resizable window over the photo; **Show all at once**
   under the tabs opens all three, and the same button collapses them back into tabs.
   **Chat** tab: ask Claude what is missing or unclear. The server starts the Claude Code program on this computer for each
   question, so it uses the sign-in you already have there (your own Claude subscription; no API key). It gets a copy of the
   brief and the marked photos. If you are not signed in, the tab shows a **Sign in to Claude** button.
   Under the message box: **Model** (Default follows your Claude Code setting) and **Can**, which sets what the chat may do.
   *Read only* is the default. *Edit notes and folder* lets it rewrite your Notes (**Undo notes change** under the answer
   puts them back) and create files in a `design` folder inside the job's folder, for example an OpenSCAD file; it can
   also read the rest of that folder. *Edit + search the web* adds web search. *Edit + build CAD files* (and the same with web search) lets it
   make the part: it writes an OpenSCAD design in the `design` folder and builds it into an STL there, which you can open
   from the link under the answer and then slice (Cura and the like). This level needs the CAD engine once:
   `npm run cad-engine` downloads the official OpenSCAD WebAssembly build from openscad.org (one pinned version, checked
   against a pinned SHA-256) into `vendor/openscad/`. The engine runs in its own process that can read only its own
   files, write nothing and start nothing; the design text is handed to it in memory and the STL is taken back the same
   way, so a design cannot reach your files or the network. Building is the one thing the chat can run. These limits are set by the server when it
   starts Claude, not left to the model: it can never change your photos or the job file, write anywhere else, or run programs.
6. **Build package for the AI…** writes `<job>-cad-package.zip` into the folder: `BRIEF.md` (goal, parts, sizes, how the
   parts join, open questions, instructions for the AI), `job.json`, and the cropped photos, marked and clean.

The job is saved as `caliper-job.json` in the photo folder, so it reopens where you left off. The *Still to do* list
shows what the AI would otherwise have to guess.

## 3D layout: design a box or mount around parts you have (local server only)

For a part that has to fit real things you have 3D files of, for example a case for a dev board and an antenna.
It is the **3D** tab of a job; a folder holding only 3D files can be a job too.

1. **Add the parts.** Drop STL or STEP files on the layout. They are copied into the job's `components` folder.
   No 3D file of a part? *A block from its sizes* makes a plain box or cylinder of the measured size stand in for it.
   A part you boxed on the photos and its 3D shape are one part: the same name ties them, they share one colour,
   and the sizes you measured by hand show next to the 3D part, ticked where the model agrees.
2. **Place them.** Click a part and drag it; Shift-drag lifts it; the panel on the left turns it a quarter, slides it
   until it touches the next part, or takes typed positions. Everything is in millimetres, Z up, floor at Z = 0.
   Parts that sink into each other turn red and the overlap is given in mm. Undo covers every change.
3. **Look inside.** *Cut open* slices the 3D view on the top (XY), front (XZ) or side (YZ) plane. *Flat slices* adds
   one or all three flat drawings of the cut; point at a gap or a wall to read its size.
4. **Measure and mark.** *Measurements* lists every part's size and how each two parts sit together; gaps tighter
   than the clearance you set are red. Pick a part for the room on each of its sides. *Caliper* measures between any
   two points and follows the parts when they move. *X-ray* keeps the picked part solid and the rest see-through.
   *Mark* names a spot on a part (a plug that needs an opening, a screw hole, an area to keep clear) for the chat.
5. **Ask the chat for the part.** *Ask the chat to design a part…* opens the chat next to the layout. With *Can* set to
   *Edit + build CAD files* it designs in the layout's own coordinates, and every build comes back with a fit report
   (overlaps, and the room left around each of your parts) that it has to act on. The result appears in the layout
   where it belongs. Ask for changes in the same chat and it updates in place.
   *How it got there* under each answer shows its steps and fit reports; the same record is kept in
   `design/chat-log.md` next to the `.scad` design.
6. **Check before printing.** Pick the built part for its *Print check* (fits the bed, rests flat, overhangs,
   thinnest wall) and its *Versions*: every build is kept in `design/versions`, can be looked at in place of the
   newest, and can be continued from.

The chat is told where each part sits and the box it takes up (`LAYOUT.md`, `layout.png` and `design/layout.scad`),
not the fine detail of a model, so mark what must stay reachable: plugs, cables, buttons. The fit checks are in
`public/js/fit.js` and are tested against parts with known answers (`npm test`).

## Brief for a box or add-on (hand-off to an AI)

The numbered panel on the right of the 3D view collects what an AI needs to design an enclosure or mount:

1. **Set the zero point**: *Use part corner* makes the part's lowest left-front corner 0, 0, 0.
2. **Mounting holes**: *Find holes* groups every round hole by size; add only the group you need.
3. **Openings for ports**: *Mark an opening* (`M`) gives a flat, straight-on view; drag a box around each connector
   and name it. Switch side with Front / Right / Top / More….
4. **Say what you want**: wall thickness, clearance, lid, extra parts that must fit.
5. **Export**: *Brief for AI…* (text to copy or download) and *Save 6 views* (one picture of all sides).

Any measurement can be given a name in the box under it; named measurements go into the brief. On pictures,
**Size** (`D`) lets you pick two points and type the size yourself; **Arrow** (`W`) and **Box** (`B`) point out features. Work is saved in the browser per file.

## Notes

- STL files carry no units; set **File is in** if the part was not exported in millimetres. STEP is converted to mm.
- STEP surfaces are tessellated for display, so measurements on curved free-form surfaces are as accurate as the mesh.
  Flat faces, cylinders and holes are recognised and measured from their fitted geometry.
- Picture measurements are only right for things in the calibrated plane; anything nearer or farther reads wrong.
- `npm test` checks the measuring maths against the sample part. `npm run build` writes the hosted version to `dist/`.

## Credits

Built on [three.js](https://threejs.org), [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) and
[occt-import-js](https://github.com/kovacsv/occt-import-js) (OpenCascade). MIT licensed.
HEIC photos are decoded by [libheif-js](https://github.com/catdad-experiments/libheif-js) (libheif, LGPL-3.0),
loaded unchanged as its own file and only when a HEIC photo needs it.
