# Drawing mode: pictures as multi-row line art

Date: 2026-12-13
Status: approved in conversation, ready for an implementation plan

## Goal

Turn any picture into outline line art and print it on the label maker as a few
strips of masking tape that the user stacks to form the drawing. The pen draws on
the outer layer of tape while it is still on the spool, so after each row the
user tears the strip off and the machine waits before starting the next row.

Imperfect alignment between strips is acceptable, and is part of the look.

## Constraints

- **Uno:** 32 KB flash, 2 KB RAM. The current sketch uses 27,628 B flash (84%)
  and 798 B RAM. The board never stores a drawing. The page sends one command
  at a time.
- **Roll geometry:** the X motor turns the spool. The core is 3" inside, so the
  roll is never smaller than about 3.2" across (about 10" around). A row is
  capped at **7"**, so it never wraps onto its own start mark.
- **Steps to inches:** X distance per step grows with the roll's diameter. The
  user enters the diameter once per job, pre-filled at 3.2". The roll shrinks
  too little across a job (three rows or so) to matter, so it isn't tracked
  between rows.
- **Hosting:** static GitHub Pages site in `docs/`, Web Serial, Chrome or Edge.
  No server.

## Firmware (`Label_fonts/Label_fonts.ino`)

New lines in `handleCommand`. Text printing and the joystick are unchanged.

| Send | Effect | Reply |
|---|---|---|
| `M x y` | Pen up, straight move to absolute steps (x, y) | `OK` |
| `D x y` | Pen down, straight draw to (x, y) | `OK` |
| `MARK` | Pen up, then a full-height vertical line (y 0 to `Y_TRAVEL`) at current x, ending pen up | `OK` |
| `ROWEND n total` | Pen up, release motors, LCD `ROW n/total DONE` / `TEAR,PRESS BTN`, wait | `WAIT`, then `RESUMED` |
| `CONTINUE` | Ends a `ROWEND` wait, same as the joystick button. Outside a wait it does nothing | (the `RESUMED` above); `IGNORED` outside a wait |
| `DRAWEND` | Pen up, release motors, LCD back to the main menu | `OK` |
| `STOP` | Pen up, release motors. Accepted at any time, including during a `ROWEND` wait | `STOPPED` |

- y is clamped to `0..Y_TRAVEL` and x is a `long`. Bad arguments get `ERR <reason>`.
- On `RESUMED` the board re-homes Y and sets `xpos = ypos = 0`: the new tape
  position is the next row's origin.
- While waiting in `ROWEND` the loop keeps polling serial, so `CONTINUE` and
  `STOP` still work.
- `STOP` is only noticed between commands. One command is a single short line
  segment, so it takes effect quickly.
- Reuses the existing `line()` (two motors moving together) and `plot()` (servo).
  Flash must stay under 100%. Check the compiler's size report.

## Web app (`docs/`)

A new **Drawing** mode in `index.html`, reusing the existing connection code
(`send`, `command`, `waitFor`, status and log). The new code goes in its own
files:

- `docs/draw/trace.js`: picture to strokes in pixel coordinates.
- `docs/draw/layout.js`: rotate, scale, cut into rows, order strokes, convert
  to steps, estimate time. Pure functions with no browser APIs, so they can be
  tested.
- `docs/draw/plot.js`: sends rows, handles the row wait, Stop and progress.
- `docs/draw/calibrate.js`: test box and saved scale.
- `docs/vendor/` and `docs/models/`: OpenCV.js (pinned version) and the ML line
  model, both served by Pages.

### Page layout

The first choice on the page is a large **Label | Drawing** switch, above
everything else.

- **Label** shows one card. At the top, side by side and with equal weight (they
  wrap onto two lines on a phone): **Font**, three buttons that each show the
  font's name drawn in that font, and **Labels: One | List**. Below them is the
  single label's text box and preview, or the list box and its queue.
- **Drawing** shows the Drawing card described below.

The mode and the One/List choice are saved in `localStorage` (wrapped in
try/catch), defaulting to Label and One.

### Drawing card

1. **Picture:** drop, choose a file, or paste (PNG, JPG, WebP). The file input
   itself covers the drop zone, invisible, so clicking, the keyboard and
   dropping all work natively.
2. **Line style:** *Sharp edges* / *Sketch* toggle, **Detail** slider, **Clean
   up** slider (minimum stroke length). The preview updates live. The Sketch
   model loads the first time Sketch is chosen.
3. **Size:** **Width × Height** in inches, describing the drawing as it looks
   (upright). They are linked to the picture's proportions: editing one updates
   the other. Both come from one saved setting, `longSideIn`, the drawing's
   longest side: by default the drawing fits in a **4"** box (the usual use is a
   small cartoon or logo, and a smaller drawing needs fewer, shorter strips),
   from 0.5" up to a **7"** maximum. With the longest side at most 7", whichever
   side runs along the tape is at most 7". Until a picture is loaded the two boxes
   are greyed out. **Rotate: Auto / Off / 90°**: Auto picks whichever orientation
   needs fewer rows (a tie stays upright). A summary line shows something like
   `3" × 4" · rotated · 6 rows (unrotated: 8 rows) · strips 4.5" long`. **Fit
   to 1 row / 2 rows / 3 rows** buttons under Width × Height set the size to the
   largest that fills exactly that many rows, keeping the Rotate setting (greyed
   out when no size from 0.5" to 7" gives that count). When the drawing would fit
   one row fewer by shrinking at most 15%, a link-style button after the summary
   line offers it (`Shrink 6% to fit 1 row`). **Row overlap** 0-30% (default 0).
   **Position in the rows**: a slider from Up through centre (the default, with a
   **Centre** reset) to Down, placing the drawing within the blank tape its rows
   leave over. **Roll diameter** (default 3.2").
4. **Preview:** *Strips* view (each row on its own, with marks and a per-row time)
   and *Assembled* view (rows stacked with overlap, turned back if the drawing was
   rotated). Shows stroke count and total time, and warns if a row is over ~30 min.
5. **Print:** confirmation shown in the page (no `alert`/`confirm`). Progress
   shows `Row 2/3 · 40%` with the current stroke highlighted. **Stop** is always
   available. Between rows: "Tear off the strip, put the roll back, then press
   Continue or the joystick button" with a **Continue** button.
6. **Calibration** (folded away): **Draw test box**, then enter the measured height
   and width (in or mm, with the roll diameter at the time) and **Save**. Without
   calibration the app uses estimated values and says so.

Everything except the picture is saved in `localStorage` (wrapped in try/catch).

### Picture to strokes (`trace.js`)

1. Shrink to about 1000 px on the long side, convert to grey, even out contrast
   (CLAHE).
2. Find lines:
   - *Sharp edges:* Gaussian blur, then OpenCV Canny. Detail sets the thresholds.
   - *Sketch:* ML line-drawing model through ONNX Runtime Web, then threshold.
     Detail sets the threshold.
3. Thin to one pixel wide, then trace the thinned pixels into polylines. One
   edge becomes one pen pass, not a double outline.
4. Ramer-Douglas-Peucker simplification. Drop strokes shorter than Clean up.

Model choice: use the "informative drawings" line model (Chan, Durand, Isola,
2022) if its weight license allows redistribution and it converts to ONNX at a
sensible size. Otherwise use an HED-style edge model. Checking this is the first
task of the Sketch work. Sharp edges ships first and does not depend on it.

### Strokes to rows (`layout.js`)

1. Scale so the picture's longest side is `longSideIn` inches:
   `k = longSideIn / max(imgW, imgH)` inches per pixel. Upright, the side along
   the tape is `imgW·k` and the drawing's height `imgH·k`; rotated 90°, they swap.
   Rotate if the setting (or Auto, by fewer rows) calls for it. Each strip is only
   as long as the drawing plus a margin at each end, the same for every row.
2. Row height `h` comes from calibration. Row `i` covers
   `[i·h·(1-overlap), i·h·(1-overlap) + h]`. Clip each stroke to each band and
   split it where it leaves. The `n` rows span `S = (n-1)·h·(1-overlap) + h`,
   usually a little more than the drawing's height `H`. Before cutting, the
   drawing moves down by `(S - H)·(1 + vAlign)/2`: `vAlign` -1 pins it to the top
   of the first row, 0 (default) centres it, so a drawing slightly taller than a
   row splits evenly across two rows instead of leaving a sliver in the second,
   and 1 pins it to the bottom. The number of rows doesn't change.
   `fitToRows(n, …)` finds the largest `longSideIn` (0.5" to 7") whose job has
   exactly `n` rows, sizing the drawing a hair (0.1%) under the `n`-row span and
   checking each candidate with the same orientation choice buildJob makes (Auto
   may turn the picture at that size); if no size gives exactly `n`, the largest
   giving fewer, or none.
3. In each row, order strokes greedily by nearest end, reversing a stroke when
   its far end is closer.
4. Convert to steps. X steps per inch = calibrated X steps per inch × (roll
   diameter during calibration / current diameter). Y steps per inch =
   `Y_TRAVEL / h`. Merge consecutive points that land on the same step.
5. Commands for a row: `M 0 0`, `MARK`, then for each stroke `M` to its start and
   `D` for each following point. Then `M rowEnd 0` (`rowEnd` is the fixed row
   length plus margin, the same for every row), `MARK`, and `ROWEND i n`, or
   `DRAWEND` after the last row.
6. Time estimate: same speeds as the current text preview (`X_SPS`, `Y_SPS`) plus
   a cost per pen lift.

### Plotting (`plot.js`)

- Send a command, wait for `OK` (time out after a generous per-move limit), then
  send the next.
- `ERR` or a timeout stops the job and shows the error and the row it happened in.
- Disconnecting mid-job shows "Disconnected during row N". Reconnecting resets the
  board, so the job doesn't resume automatically. The user can reprint from any
  row with **Start at row N**.
- Stop sends `STOP` and ends the job.

## Testing

- `layout.js`: unit tests run with Node (no browser) for clipping at band edges,
  overlap, rotate choice, stroke ordering, step conversion and the command list
  for a small synthetic drawing.
- `trace.js`: check by eye in the page against a set of sample pictures (logo,
  cartoon, photo, portrait) in `art/samples/`.
- Firmware: compile size report. On the machine: calibration box, then a
  two-row test drawing, including Continue from both the button and the page,
  and Stop part-way through.

## Out of scope

Hatching or shading, correcting for the roll shrinking between rows, uploading
firmware from the page, editing strokes by hand.

Multi-colour printing (white tape and three coloured markers, layered like screen
printing) is planned for a later pass.
