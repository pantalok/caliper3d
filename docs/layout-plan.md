# From photos to a printed part: plan and progress

The aim: a hobbyist with a 3D printer can go from a few photos and caliper readings to a part that fits, and can
see with their own eyes that it will fit before printing. Every step uses the same part names, colours, caliper and
chat, so nothing is entered twice.

## The pipeline

1. **Capture**: photos and notes.
2. **Measure in 2D**: box a part on a photo, type the sizes measured by hand.
3. **Get a 3D shape**: attach an STL/STEP file, or make a stand-in block from the measured sizes.
4. **Arrange**: place the parts in the 3D layout as they sit in the finished thing.
5. **Design**: the chat builds the box or mount around them.
6. **Check**: X-ray, tight gaps, slices, print check.
7. **Print and test-fit**, then correct.

## Rules for every change (product view)

- One new idea per screen. A feature that needs explaining gets a line of plain words next to it, not a manual.
- Nothing is entered twice: a name, a colour or a size typed once is used everywhere.
- The view shows only what is asked for. Numbers appear for the picked part, problems appear on their own.
- Every number says what it is (size, gap, caliper) and what it is measured to.
- Each step is saved as a commit with a tag `layout-save-N-…`, so any step can be undone.

## Steps

| # | Step | State | Tag |
|---|---|---|---|
| – | Measurements panel and hand caliper | done | `layout-save-1-measure` |
| – | X-ray, tight gaps in red, how parts sit together | done | `layout-save-2-xray` |
| 1 | One part list: a part on the photos and its 3D shape are the same part | done | `layout-save-3-one-list` |
| 2 | Stand-in block from sizes, for a part with no 3D file | done | `layout-save-4-blocks` |
| 3 | Measured by hand versus the 3D model | done | `layout-save-5-hand-vs-model` |
| 4 | Marks on parts: openings, holes, keep-clear | done | `layout-save-6-marks` |
| 5 | Print check: fits the bed, lies flat, overhangs, thinnest wall | done | `layout-save-7-print-check` |
| 6 | Versions of each part the chat builds | done | `layout-save-8-versions` |
| 7 | Caliper follows a moved part; measurements panel beside the view | done | `layout-save-9-follow-dock` |
| 8 | Calmer part list; hint how to move a part; warning when the cut hides the picked part | done | `layout-save-11-calmer-list`, `layout-save-12-cut-hint` |
| 9 | Fold each panel away at its edge; Focus (F) leaves only the 3D view | done | `layout-save-13-fold` |
| 10 | Online and local: choose several files or a folder at once; HEIC photos decoded in the browser after asking once | done | `layout-save-15-files-heic` |
| 11 | Online jobs in Chrome and Edge: a picked folder stands in for the local server (browse, start a job, save, 3D layout); chat stays local | done | `layout-save-16-online-jobs` |
| 12 | Online version: the chat and what depends on it are greyed out, with a note and quick setup for running it locally | done | `layout-save-17-online-notes` |
| 13 | Only what applies at each stage: tools, bars and side panels wait for a file; a job hides the single-file switch and the empty right panel; extras fold | done | `layout-save-18-fold-right`, `layout-save-19-stages` |

## Ideas kept for later

- Exploded view (left out for now: the gaps on screen would stop being true).
- Sizes panel for the variables of a built part (change wall or clearance without the chat).
- The chat proposes a move of a part and shows it before it is applied.
- A sample job (board + antenna + tray) to learn on.
- The 3D layout in the online version, without the local server.
- After a test print: type what was tight or loose, and the next build corrects the clearance.

## What was tested, and what was not

Each step was checked in a headless browser on made-up jobs (a board, an antenna, a tray, one drawn photo) and by
`npm test` (the fit and print-check maths against shapes with known answers).

Not yet tried: a real downloaded board model with many triangles, STEP files as layout parts, a live chat run that
rebuilds a part (versions were checked by swapping the file by hand), and the layout as a floating window.

## Known rough edges

- The print check judges the part as it stands in the layout, not the print copy (`NAME.print.stl`).
- The thinnest wall is an estimate from a sample of the surface; sharp edges and chamfers can read thinner than they are.
- Going back to an earlier version does not rebuild the print copy: ask the chat for a new one.
- Marks are placed where clicked, without snapping; type the size to get an outline.
- With the measurements open on a narrow window the bottom bar wraps to two rows.
