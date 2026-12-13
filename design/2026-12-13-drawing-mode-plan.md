# Drawing Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Drawing tab that turns a picture into outline strokes, previews them as strips of tape, and prints them row by row, pausing between rows while the user tears off each strip.

**Architecture:** Everything heavy runs in the browser. OpenCV.js finds the edges, and pure ES modules thin, trace, simplify, cut into rows and convert to motor steps; Node tests those modules. The page streams one `M`/`D`/`MARK`/`ROWEND` command at a time to the Uno, which gets a few new USB commands built on its existing `line()` and `plot()`.

**Tech Stack:** Plain HTML/JS (ES modules, no bundler) on GitHub Pages, Web Serial, OpenCV.js 4.10.0 (vendored), Node 22 `node:test`, Arduino C++ (ATmega328P).

**Spec:** `design/2026-12-13-drawing-mode-design.md`

**Scope:** Everything in the spec. Tasks 1–8 build the Sharp edges style end to end; Task 8b adds the ML **Sketch** style (its model is already in `docs/models/`).

**About commits:** the user commits their own work. Don't run `git commit` or `git push`. Each task ends with a checkpoint: stop and report what changed.

**Repo:** `C:\dev\label-maker`. All paths below are relative to it. Run commands from the repo root.

---

## File map

| File | Status | Responsibility |
|---|---|---|
| `package.json` | new | Marks `.js` files as ES modules for Node; `npm test` |
| `docs/draw/strokes.js` | new | Edge mask → strokes: thinning, tracing, simplifying (pure) |
| `docs/draw/layout.js` | new | Strokes → rotated, scaled, row-cut, ordered motor commands and time estimate (pure) |
| `docs/draw/calibrate.js` | new | Test box commands, calibration maths, saved calibration |
| `docs/draw/plot.js` | new | Streams a job to the board; Stop, row-end wait, progress |
| `docs/draw/trace.js` | new | Loads OpenCV.js; picture → edge mask → `strokes.js` (browser only) |
| `docs/draw/preview.js` | new | Strips and Assembled canvas previews (browser only) |
| `docs/draw/drawing.js` | new | The Drawing tab's controller: settings, events, print and calibrate flows |
| `docs/vendor/opencv.js`, `docs/vendor/LICENSE-opencv.txt` | new | OpenCV.js 4.10.0 and its Apache-2.0 license |
| `docs/draw/sketch.js`, `docs/draw/sketch-worker.js` | new | Sketch style: model input/output helpers (pure) and the worker that runs the model |
| `docs/vendor/ort/` | new | ONNX Runtime Web 1.31.1, WebAssembly build, MIT |
| `docs/models/` | present | The informative-drawings contour model (MIT) |
| `tests/*.test.js` | new | Node tests for the four pure modules |
| `tools/serve.py` | new | Local test server with correct types for `.mjs` and `.wasm` |
| `docs/index.html` | modify | Drawing tab markup and CSS, `window.labelMaker` API, three-way tabs, module script |
| `Label_fonts/Label_fonts.ino` | modify | `M`, `D`, `MARK`, `ROWEND`, `CONTINUE`, `DRAWEND`, `STOP` |
| `README.md` | modify | Drawing tab, new USB commands, tests, OpenCV credit |

---

### Task 1: Node test setup

**Files:**
- Create: `package.json`

- [ ] **Step 1: Create `package.json`**

```json
{ "private": true, "type": "module", "scripts": { "test": "node --test tests/*.test.js" } }
```

`"type": "module"` makes Node read `docs/draw/*.js` as ES modules, the same way the browser does. Nothing else in the repo is JavaScript run by Node, so nothing else is affected.

- [ ] **Step 2: Check Node**

Run: `node --version`
Expected: `v22.x` or later (glob patterns in `node --test` need 21+).

- [ ] **Step 3: Checkpoint.** Report that `package.json` was added.

---

### Task 2: Strokes from an edge mask (`strokes.js`)

**Files:**
- Create: `docs/draw/strokes.js`
- Test: `tests/strokes.test.js`

- [ ] **Step 1: Write the failing tests** in `tests/strokes.test.js`:

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { thin, trace, simplify, strokeLength, maskToStrokes } from "../docs/draw/strokes.js";

// "#" is a line pixel, anything else is background.
function mask(rows) {
  const h = rows.length, w = rows[0].length, data = new Uint8Array(w * h);
  rows.forEach((r, y) => [...r].forEach((c, x) => { data[y * w + x] = c === "#" ? 1 : 0; }));
  return { w, h, data };
}

test("thin reduces a 3-pixel-thick bar to a 1-pixel line", () => {
  const m = thin(mask([
    "..............",
    ".############.",
    ".############.",
    ".############.",
    "..............",
  ]));
  for (let x = 3; x <= 10; x++) {
    let col = 0;
    for (let y = 0; y < m.h; y++) col += m.data[y * m.w + x];
    assert.equal(col, 1, `column ${x}`);
  }
});

test("thin leaves a 1-pixel line alone", () => {
  const m = mask([".......", ".#####.", "......."]);
  assert.deepEqual(thin(m).data, m.data);
});

test("trace follows a straight line from end to end", () => {
  const s = trace(mask([".......", ".#####.", "......."]));
  assert.equal(s.length, 1);
  assert.equal(s[0].length, 5);
  assert.deepEqual([s[0][0], s[0].at(-1)].map((p) => p.join()).sort(), ["1,1", "5,1"]);
});

test("trace closes a loop", () => {
  const s = trace(mask([".....", ".###.", ".#.#.", ".###.", "....."]));
  assert.equal(s.length, 1);
  assert.equal(s[0].length, 9);
  assert.deepEqual(s[0][0], s[0].at(-1));
});

test("simplify drops points on a straight line and keeps corners", () => {
  assert.deepEqual(simplify([[0, 0], [1, 0], [2, 0], [3, 0]], 0.5), [[0, 0], [3, 0]]);
  assert.deepEqual(simplify([[0, 0], [1, 0], [2, 0], [2, 1], [2, 2]], 0.5), [[0, 0], [2, 0], [2, 2]]);
});

test("maskToStrokes drops strokes shorter than minLength", () => {
  const s = maskToStrokes(mask([
    "..........",
    ".########.",
    "..........",
    "...#......",
    "..........",
  ]), { minLength: 3, epsilon: 0.5 });
  assert.equal(s.length, 1);
  assert.equal(strokeLength(s[0]), 7);
});

test("maskToStrokes keeps a stroke exactly minLength long and drops lone pixels even at 0", () => {
  const m = mask([".......", ".####..", ".......", ".....#.", "......."]);
  assert.equal(maskToStrokes(m, { minLength: 3, epsilon: 0.5 }).length, 1);
  assert.equal(maskToStrokes(m, { minLength: 3.5, epsilon: 0.5 }).length, 0);
  assert.equal(maskToStrokes(m, { minLength: 0, epsilon: 0.5 }).length, 1);
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `npm test`
Expected: FAIL, `Cannot find module ... docs/draw/strokes.js`.

- [ ] **Step 3: Write `docs/draw/strokes.js`**

```js
// Edge pixels -> pen strokes. Pure functions, no browser APIs, so Node can test them.
// A mask is { w, h, data } where data is a Uint8Array with 1 for a line pixel.
// A stroke is an array of [x, y] points.

// Neighbour offsets, 4-connected first so traced lines prefer straight steps.
const N8 = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]];

// Zhang-Suen thinning: shrink every line to one pixel wide, so one edge becomes one pen pass.
export function thin({ w, h, data }) {
  const img = Uint8Array.from(data);
  for (let x = 0; x < w; x++) { img[x] = 0; img[(h - 1) * w + x] = 0; }
  for (let y = 0; y < h; y++) { img[y * w] = 0; img[y * w + w - 1] = 0; }
  const del = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      del.length = 0;
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          if (!img[i]) continue;
          const p2 = img[i - w], p3 = img[i - w + 1], p4 = img[i + 1], p5 = img[i + w + 1];
          const p6 = img[i + w], p7 = img[i + w - 1], p8 = img[i - 1], p9 = img[i - w - 1];
          const b = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (b < 2 || b > 6) continue;
          const a = (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6) +
                    (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2);
          if (a !== 1) continue;
          const ok = pass === 0 ? (p2 * p4 * p6 === 0 && p4 * p6 * p8 === 0)
                                : (p2 * p4 * p8 === 0 && p2 * p6 * p8 === 0);
          if (ok) del.push(i);
        }
      }
      for (const i of del) img[i] = 0;
      if (del.length) changed = true;
    }
  }
  return { w, h, data: img };
}

// Walk one-pixel-wide lines into strokes: open lines from their ends, then closed loops.
export function trace({ w, h, data }) {
  const seen = new Uint8Array(w * h);
  const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && data[y * w + x] === 1;
  const degree = (x, y) => N8.reduce((n, [dx, dy]) => n + (on(x + dx, y + dy) ? 1 : 0), 0);
  const walk = (x, y) => {
    const pts = [[x, y]];
    seen[y * w + x] = 1;
    for (;;) {
      let next = null;
      for (const [dx, dy] of N8) {
        const nx = x + dx, ny = y + dy;
        if (on(nx, ny) && !seen[ny * w + nx]) { next = [nx, ny]; break; }
      }
      if (!next) return pts;
      [x, y] = next;
      seen[y * w + x] = 1;
      pts.push([x, y]);
    }
  };
  const strokes = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (on(x, y) && !seen[y * w + x] && degree(x, y) === 1) strokes.push(walk(x, y));
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (on(x, y) && !seen[y * w + x]) {
        const s = walk(x, y);
        const [ex, ey] = s[s.length - 1];
        if (s.length > 2 && Math.abs(ex - x) <= 1 && Math.abs(ey - y) <= 1) s.push([x, y]);
        strokes.push(s);
      }
  return strokes;
}

// Ramer-Douglas-Peucker: drop points that sit within eps of the line through their neighbours.
export function simplify(pts, eps) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      const d = len ? Math.abs(dy * px - dx * py + bx * ay - by * ax) / len : Math.hypot(px - ax, py - ay);
      if (d > best) { best = d; bi = i; }
    }
    if (best > eps) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

export function strokeLength(pts) {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return len;
}

// The whole pipeline: thin, trace, drop short strokes (and lone pixels), simplify.
export function maskToStrokes(mask, { minLength = 8, epsilon = 1 } = {}) {
  return trace(thin(mask))
    .filter((s) => s.length >= 2 && strokeLength(s) >= minLength)
    .map((s) => simplify(s, epsilon));
}
```

- [ ] **Step 4: Run the tests**

Run: `npm test`
Expected: all 7 strokes tests pass.

- [ ] **Step 5: Checkpoint.** Report the files added and the test result.

---

### Task 3: Rows and motor commands (`layout.js`)

**Files:**
- Create: `docs/draw/layout.js`
- Test: `tests/layout.test.js`

- [ ] **Step 1: Write the failing tests** in `tests/layout.test.js`:

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  rowCount, rotateQuarter, clipToBand, orderStrokes, toSteps, rowCommands, estimateSeconds, buildJob, moveSeconds,
  Y_TRAVEL, ROW_MARGIN_IN, X_SPS, Y_SPS, PEN_SECONDS, COMMAND_SECONDS, MAX_WIDTH_IN, MAX_OVERLAP,
} from "../docs/draw/layout.js";

test("rowCount", () => {
  assert.equal(rowCount(0.3, 0.5, 0), 1);
  assert.equal(rowCount(0.5, 0.5, 0), 1);
  assert.equal(rowCount(1.0, 0.5, 0), 2);
  assert.equal(rowCount(1.01, 0.5, 0), 3);
  assert.equal(rowCount(1.3, 0.5, 0.2), 3);   // rows start at 0, 0.4 and 0.8; the last reaches 1.3
});

test("rotateQuarter turns a picture a quarter turn clockwise", () => {
  // In a 4 x 2 picture, the top-left corner becomes the top-right corner of the 2 x 4 result.
  assert.deepEqual(rotateQuarter([[[0, 0], [4, 2]]], 2), [[[2, 0], [0, 4]]]);
});

test("clipToBand keeps the part of a stroke inside the band", () => {
  assert.deepEqual(clipToBand([[[1, 0], [1, 2]]], 0.5, 1.5), [[[1, 0.5], [1, 1.5]]]);
});

test("clipToBand splits a stroke that leaves the band and comes back", () => {
  const zig = [[[0, 0.2], [1, 0.2], [1, 2], [2, 2], [2, 0.2], [3, 0.2]]];
  assert.deepEqual(clipToBand(zig, 0, 1), [
    [[0, 0.2], [1, 0.2], [1, 1]],
    [[2, 1], [2, 0.2], [3, 0.2]],
  ]);
});

test("clipToBand keeps the middle of a segment that crosses the whole band", () => {
  assert.deepEqual(clipToBand([[[0, 0], [4, 4]]], 1, 3), [[[1, 1], [3, 3]]]);
});

test("clipToBand drops pieces that only touch the band edge", () => {
  assert.deepEqual(clipToBand([[[0, 0.5], [1, 2]]], 0, 0.5), []);
});

test("orderStrokes goes to the nearest stroke end, reversing a stroke when that is closer", () => {
  const a = [[5, 0], [6, 0]], b = [[2, 0], [1, 0]];
  assert.deepEqual(orderStrokes([a, b], [0, 0]), [[[1, 0], [2, 0]], [[5, 0], [6, 0]]]);
});

test("orderStrokes measures nearness with the cost function it is given", () => {
  const right = [[3, 0], [4, 0]], up = [[0, 1], [0, 2]];
  const slowY = (a, b) => Math.max(Math.abs(b[0] - a[0]), 10 * Math.abs(b[1] - a[1]));
  assert.deepEqual(orderStrokes([up, right], [0, 0], slowY)[0], right);
});

test("toSteps maps the band's top to the top of the pen travel and merges repeats", () => {
  const s = { rowHeightIn: 0.5, xStepsPerInch: 1000 };
  assert.deepEqual(toSteps([[0, 1], [1, 1.5], [1, 1.5]], 1, s), [
    [ROW_MARGIN_IN * 1000, Y_TRAVEL],
    [(1 + ROW_MARGIN_IN) * 1000, 0],
  ]);
});

test("rowCommands draws a mark at both ends and waits between rows", () => {
  const { commands, strokeStarts } = rowCommands([[[100, 200], [300, 400], [300, 500]]], 1000, 0, 2);
  assert.deepEqual(commands, ["M 0 0", "MARK", "M 100 200", "D 300 400", "D 300 500", "M 1000 0", "MARK", "ROWEND 1 2"]);
  assert.deepEqual(strokeStarts, [2]);
  assert.equal(rowCommands([], 1000, 1, 2).commands.at(-1), "DRAWEND");
});

const close = (a, b) => Math.abs(a - b) < 1e-9;

test("estimateSeconds adds motor time, pen changes and USB round trips", () => {
  assert.ok(close(estimateSeconds(["M 0 0", "D 1000 0"]), 1000 / X_SPS + PEN_SECONDS + 2 * COMMAND_SECONDS));
});

test("a diagonal move takes as long as its slower motor, not both added", () => {
  assert.ok(close(moveSeconds(1000, 1000), 1000 / X_SPS));
  assert.ok(close(moveSeconds(10, 2000), 2000 / Y_SPS));
  assert.ok(close(estimateSeconds(["M 1000 1000"]), 1000 / X_SPS + COMMAND_SECONDS));
});

test("estimateSeconds counts a MARK as a full-height pen-down line", () => {
  assert.ok(close(estimateSeconds(["MARK"]), Y_TRAVEL / Y_SPS + 2 * PEN_SECONDS + COMMAND_SECONDS));
});

test("buildJob: a wide picture stays unrotated and is cut into rows", () => {
  // 100 x 50 px picture, 1" wide, so 0.5" tall: two 0.25" rows. One stroke across row 1's middle.
  const job = buildJob([[[0, 12.5], [100, 12.5]]], 100, 50,
    { widthIn: 1, rotate: "auto", overlap: 0, rowHeightIn: 0.25, xStepsPerInch: 1000 });
  assert.equal(job.rotated, false);
  assert.equal(job.heightIn, 0.5);
  assert.equal(job.rows.length, 2);
  assert.equal(job.rowEndX, 1500);
  assert.deepEqual(job.rows[0].commands, ["M 0 0", "MARK", "M 250 1610", "D 1250 1610", "M 1500 0", "MARK", "ROWEND 1 2"]);
  assert.deepEqual(job.rows[1].commands, ["M 0 0", "MARK", "M 1500 0", "MARK", "DRAWEND"]);
  assert.equal(job.strokeCount, 1);
});

test("buildJob: rotated strokes come out turned a quarter clockwise", () => {
  // 50 x 200 px, 2" along the tape after turning: 0.5" tall, one row. A vertical stroke down
  // the picture's left edge becomes a horizontal stroke along the top of the tape.
  const job = buildJob([[[0, 0], [0, 200]]], 50, 200,
    { widthIn: 2, rotate: "auto", overlap: 0, rowHeightIn: 0.5, xStepsPerInch: 1000 });
  assert.equal(job.rotated, true);
  assert.deepEqual(job.rows[0].stepStrokes, [[[250, Y_TRAVEL], [2250, Y_TRAVEL]]]);
});

test("buildJob: overlap makes the rows step down by less than a row", () => {
  const job = buildJob([], 100, 50, { widthIn: 1, rotate: "off", overlap: 0.2, rowHeightIn: 0.25, xStepsPerInch: 1000 });
  assert.deepEqual(job.rows.map((r) => r.top), [0, 0.2, 0.4]);   // 0.5" tall
});

test("buildJob clamps width and overlap and rejects an empty picture", () => {
  const job = buildJob([], 100, 10, { widthIn: 99, rotate: "off", overlap: 5, rowHeightIn: 0.5, xStepsPerInch: 1000 });
  assert.equal(job.widthIn, MAX_WIDTH_IN);
  assert.equal(job.rows.length, 2);   // 0.7" tall with 30% overlap: rows at 0 and 0.35
  assert.ok(MAX_OVERLAP < 1);
  assert.throws(() => buildJob([], 0, 10, { widthIn: 1, rotate: "off", overlap: 0, rowHeightIn: 0.5, xStepsPerInch: 1000 }));
  assert.throws(() => buildJob([], 10, 10, { widthIn: 1, rotate: "off", overlap: NaN, rowHeightIn: 0.5, xStepsPerInch: 1000 }), /overlap/);
  assert.throws(() => buildJob([], 10, 10, { widthIn: "2", rotate: "off", overlap: 0, rowHeightIn: 0.5, xStepsPerInch: 1000 }), /widthIn/);
});

test("buildJob: a tall picture is turned when that needs fewer rows", () => {
  const s = { widthIn: 2, rotate: "auto", overlap: 0, rowHeightIn: 0.5, xStepsPerInch: 1000 };
  const job = buildJob([], 50, 200, s);
  assert.equal(job.rotated, true);
  assert.equal(job.rows.length, 1);          // 2" x 0.5"
  assert.equal(job.rowsUnrotated, 16);       // 2" x 8"
  assert.equal(buildJob([], 50, 200, { ...s, rotate: "off" }).rows.length, 16);
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `npm test`
Expected: FAIL, `Cannot find module ... docs/draw/layout.js`.

- [ ] **Step 3: Write `docs/draw/layout.js`**

```js
// Strokes -> rows of tape -> motor commands. Pure functions, no browser APIs, so Node can test them.
// Drawing coordinates are inches with y pointing down; motor steps have y = 0 at the bottom
// of the tape and Y_TRAVEL at the top. A stroke is an array of [x, y] points.

export const Y_TRAVEL = 3220;          // must match Y_TRAVEL in Label_fonts.ino
export const MAX_WIDTH_IN = 7;         // a row must fit inside one turn of the smallest roll
export const ROW_MARGIN_IN = 0.25;     // blank tape between each alignment mark and the drawing
export const X_SPS = 2048 * 10 / 60;   // motor steps per second (stepper speeds in the sketch)
export const Y_SPS = 2048 * 12 / 60;
export const PEN_SECONDS = 0.05;       // plot() waits 50 ms for the servo
export const COMMAND_SECONDS = 0.03;   // one USB round trip
export const RESUME_SECONDS = 6;       // re-homing Y after a row
export const MAX_OVERLAP = 0.3;

// Seconds for one straight move. line() interleaves the two motors and Stepper::step only
// waits on each motor's own step timer, so the slower axis sets the time, not the sum.
export const moveSeconds = (dx, dy) => Math.max(Math.abs(dx) / X_SPS, Math.abs(dy) / Y_SPS);

// Rows needed for a drawing heightIn tall. Rows step down by rowHeightIn * (1 - overlap).
export function rowCount(heightIn, rowHeightIn, overlap) {
  if (heightIn <= rowHeightIn) return 1;
  return 1 + Math.ceil((heightIn - rowHeightIn) / (rowHeightIn * (1 - overlap)) - 1e-9);
}

// A quarter turn clockwise of a picture imgH pixels tall: (x, y) -> (imgH - y, x).
export function rotateQuarter(strokes, imgH) {
  return strokes.map((s) => s.map(([x, y]) => [imgH - y, x]));
}

// The part of segment a-b with y0 <= y <= y1, or null.
function clipSegment(a, b, y0, y1) {
  const [ax, ay] = a, [bx, by] = b, dy = by - ay;
  if (dy === 0) return ay >= y0 && ay <= y1 ? [a, b] : null;
  if (Math.max(ay, by) < y0 || Math.min(ay, by) > y1) return null;
  const at = (y) => [ax + (bx - ax) * (y - ay) / dy, y];
  const p = ay < y0 ? at(y0) : ay > y1 ? at(y1) : a;
  const q = by < y0 ? at(y0) : by > y1 ? at(y1) : b;
  return [p, q];
}
const samePoint = (a, b) => a[0] === b[0] && a[1] === b[1];

// Cut strokes to the band y0..y1. A stroke that leaves and re-enters becomes several strokes.
// Pieces with no length (a stroke only touching the band edge) are dropped.
export function clipToBand(strokes, y0, y1) {
  const out = [];
  for (const s of strokes) {
    let cur = null;
    for (let i = 1; i < s.length; i++) {
      const seg = clipSegment(s[i - 1], s[i], y0, y1);
      if (!seg) { if (cur) out.push(cur); cur = null; continue; }
      const [a, b] = seg;
      if (cur && samePoint(cur[cur.length - 1], a)) cur.push(b);
      else { if (cur) out.push(cur); cur = [a, b]; }
      if (!samePoint(b, s[i])) { out.push(cur); cur = null; }   // left the band
    }
    if (cur) out.push(cur);
  }
  return out.filter((p) => p.some((q) => !samePoint(q, p[0])));
}

const squaredDistance = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

// Greedy pen path: always draw the stroke with the nearest end next, from that end.
// cost(from, to) measures "near"; buildJob passes the motors' travel time.
export function orderStrokes(strokes, start, cost = squaredDistance) {
  const left = strokes.slice(), out = [];
  let at = start;
  while (left.length) {
    let bi = 0, rev = false, bd = Infinity;
    left.forEach((s, i) => {
      const da = cost(at, s[0]), db = cost(at, s[s.length - 1]);
      if (da < bd) { bd = da; bi = i; rev = false; }
      if (db < bd) { bd = db; bi = i; rev = true; }
    });
    const s = left.splice(bi, 1)[0], o = rev ? s.slice().reverse() : s;
    out.push(o);
    at = o[o.length - 1];
  }
  return out;
}

// One stroke in a row whose band starts at `top` -> motor steps, with repeated points merged.
export function toSteps(stroke, top, s) {
  const ySteps = Y_TRAVEL / s.rowHeightIn, out = [];
  for (const [x, y] of stroke) {
    const X = Math.round((x + ROW_MARGIN_IN) * s.xStepsPerInch);
    const Y = Math.min(Y_TRAVEL, Math.max(0, Math.round((top + s.rowHeightIn - y) * ySteps)));
    const last = out[out.length - 1];
    if (!last || last[0] !== X || last[1] !== Y) out.push([X, Y]);
  }
  return out;
}

// Commands for row i of n. strokeStarts[j] is the index of stroke j's first command.
export function rowCommands(stepStrokes, rowEndX, i, n) {
  const commands = ["M 0 0", "MARK"], strokeStarts = [];
  for (const p of stepStrokes) {
    strokeStarts.push(commands.length);
    commands.push(`M ${p[0][0]} ${p[0][1]}`);
    for (let k = 1; k < p.length; k++) commands.push(`D ${p[k][0]} ${p[k][1]}`);
  }
  commands.push(`M ${rowEndX} 0`, "MARK", i < n - 1 ? `ROWEND ${i + 1} ${n}` : "DRAWEND");
  return { commands, strokeStarts };
}

// Seconds to run a command list, following the sketch's line() and plot() timing.
export function estimateSeconds(commands) {
  let x = 0, y = 0, pen = false, t = 0;
  const go = (nx, ny, down) => {
    t += moveSeconds(nx - x, ny - y);
    if (down !== pen) { t += PEN_SECONDS; pen = down; }
    x = nx; y = ny;
  };
  for (const c of commands) {
    t += COMMAND_SECONDS;
    const [op, a, b] = c.split(" ");
    if (op === "M" || op === "D") go(+a, +b, op === "D");
    else if (op === "MARK") { go(x, 0, false); go(x, Y_TRAVEL, true); go(x, Y_TRAVEL, false); }
    else if (op === "ROWEND") { go(x, 0, false); t += RESUME_SECONDS; }
    else if (op === "DRAWEND") go(x, 0, false);
  }
  return t;
}

// Everything the page needs to preview and print a picture's strokes (in picture pixels).
// settings = { widthIn, rotate: "auto" | "off" | "90", overlap (0..MAX_OVERLAP), rowHeightIn, xStepsPerInch }.
// widthIn is the side along the tape (after any rotation); widthIn and overlap are clamped.
export function buildJob(strokes, imgW, imgH, settings) {
  if (!(imgW > 0 && imgH > 0)) throw new Error("the picture has no size");
  for (const key of ["widthIn", "overlap", "rowHeightIn", "xStepsPerInch"]) {
    if (!Number.isFinite(settings[key])) throw new Error(`${key} must be a number`);
  }
  const s = {
    ...settings,
    widthIn: Math.min(MAX_WIDTH_IN, Math.max(0.1, settings.widthIn)),
    overlap: Math.min(MAX_OVERLAP, Math.max(0, settings.overlap)),
  };
  const rowsFor = (w, h) => rowCount(s.widthIn * h / w, s.rowHeightIn, s.overlap);
  const rowsUnrotated = rowsFor(imgW, imgH), rowsRotated = rowsFor(imgH, imgW);
  const rotated = s.rotate === "90" || (s.rotate === "auto" && rowsRotated < rowsUnrotated);
  const [w, h, turned] = rotated ? [imgH, imgW, rotateQuarter(strokes, imgH)] : [imgW, imgH, strokes];
  const k = s.widthIn / w;
  const inches = turned.map((p) => p.map(([x, y]) => [x * k, y * k]));
  const n = rotated ? rowsRotated : rowsUnrotated;
  const pitch = s.rowHeightIn * (1 - s.overlap);
  const rowEndX = Math.round((s.widthIn + 2 * ROW_MARGIN_IN) * s.xStepsPerInch);
  const ySteps = Y_TRAVEL / s.rowHeightIn;
  const travel = (a, b) => moveSeconds((b[0] - a[0]) * s.xStepsPerInch, (b[1] - a[1]) * ySteps);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const top = i * pitch;
    // The start MARK leaves the pen at the top of the tape, ROW_MARGIN_IN before the drawing.
    const ordered = orderStrokes(clipToBand(inches, top, top + s.rowHeightIn), [-ROW_MARGIN_IN, top], travel);
    const kept = [], stepStrokes = [];
    for (const p of ordered) {
      const q = toSteps(p, top, s);
      if (q.length >= 2) { kept.push(p); stepStrokes.push(q); }
    }
    const { commands, strokeStarts } = rowCommands(stepStrokes, rowEndX, i, n);
    rows.push({ top, strokes: kept, stepStrokes, commands, strokeStarts, seconds: estimateSeconds(commands) });
  }
  return {
    rotated, rowsRotated, rowsUnrotated,
    widthIn: s.widthIn, heightIn: h * k, rowHeightIn: s.rowHeightIn, marginIn: ROW_MARGIN_IN, rowEndX, rows,
    totalSeconds: rows.reduce((a, r) => a + r.seconds, 0),
    strokeCount: rows.reduce((a, r) => a + r.strokes.length, 0),
  };
}
```

Things to know:
- Image y points down; motor y = 0 is the **bottom** of the tape, so `toSteps` flips it.
- Every row starts at motor x = 0. `rowEndX` is the same for every row, so all strips come out the same length.
- `clipSegment` sets y to exactly the band edge, so tests can compare points with `deepEqual`.
- Travel time uses `moveSeconds`: `line()` interleaves the motors and `Stepper::step` only waits on each motor's own timer, so a move takes as long as its slower axis, not the sum. Stroke ordering uses the same travel time and starts where the opening `MARK` leaves the pen (top of the tape, `-ROW_MARGIN_IN`).
- `buildJob` clamps `widthIn` to `MAX_WIDTH_IN` and `overlap` to `MAX_OVERLAP`, and throws on a picture with no size.

- [ ] **Step 4: Run the tests**

Run: `npm test`
Expected: all strokes and layout tests pass (25 total).

- [ ] **Step 5: Checkpoint.** Report files and test result.

---

### Task 4: Calibration maths (`calibrate.js`)

**Files:**
- Create: `docs/draw/calibrate.js`
- Test: `tests/calibrate.test.js`

- [ ] **Step 1: Write the failing tests** in `tests/calibrate.test.js`:

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  boxCommands, calibrationFrom, effectiveXStepsPerInch, toInches, loadCalibration, saveCalibration,
  TEST_BOX_X, DEFAULT_CAL, CAL_KEY,
} from "../docs/draw/calibrate.js";
import { Y_TRAVEL } from "../docs/draw/layout.js";

const memory = (value = null) => ({ value, getItem() { return this.value; }, setItem(k, v) { this.value = v; } });

test("boxCommands draws a closed box and ends the drawing", () => {
  const c = boxCommands();
  assert.equal(c[0], "M 0 0");
  assert.ok(c.includes(`D ${TEST_BOX_X} ${Y_TRAVEL}`));
  assert.equal(c.at(-2), "D 0 0");
  assert.equal(c.at(-1), "DRAWEND");
});

test("calibrationFrom turns the measured box into a scale", () => {
  assert.deepEqual(calibrationFrom({ heightIn: 0.5, widthIn: 2, diameterIn: 3.5 }),
    { rowHeightIn: 0.5, xStepsPerInch: TEST_BOX_X / 2, diameterIn: 3.5, measured: true });
});

test("calibrationFrom rejects measurements that aren't above zero", () => {
  assert.throws(() => calibrationFrom({ heightIn: 0.5, widthIn: 0, diameterIn: 3.5 }));
  assert.throws(() => calibrationFrom({ heightIn: NaN, widthIn: 2, diameterIn: 3.5 }));
});

test("a fatter roll needs fewer steps per inch", () => {
  assert.equal(effectiveXStepsPerInch({ xStepsPerInch: 1000, diameterIn: 3 }, 4), 750);
});

test("toInches", () => {
  assert.equal(toInches(25.4, "mm"), 1);
  assert.equal(toInches(2, "in"), 2);
});

test("loadCalibration falls back to the estimate when nothing valid is saved", () => {
  assert.deepEqual(loadCalibration(memory(null)), DEFAULT_CAL);
  assert.deepEqual(loadCalibration(memory("not json")), DEFAULT_CAL);
  assert.deepEqual(loadCalibration(undefined), DEFAULT_CAL);
  assert.deepEqual(loadCalibration(memory(JSON.stringify({ rowHeightIn: -1, xStepsPerInch: 1900, diameterIn: 3.4 }))), DEFAULT_CAL);
});

test("saveCalibration then loadCalibration round-trips", () => {
  const store = memory();
  const cal = { rowHeightIn: 0.6, xStepsPerInch: 1900, diameterIn: 3.4, measured: true };
  saveCalibration(cal, store);
  assert.equal(JSON.parse(store.value).rowHeightIn, 0.6);
  assert.deepEqual(loadCalibration(store), cal);
  assert.equal(typeof CAL_KEY, "string");
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `npm test`
Expected: FAIL, `Cannot find module ... docs/draw/calibrate.js`.

- [ ] **Step 3: Write `docs/draw/calibrate.js`**

```js
// Calibration: a test box of known motor steps, measured with a ruler, gives the real scale.
import { Y_TRAVEL } from "./layout.js";

export const CAL_KEY = "lm-calibration";
export const TEST_BOX_X = 3680;   // X steps across the test box (about 2" by the estimate below)
// Until the user calibrates: rows assumed 0.5" tall; X moves ~3.5x further per step than Y.
export const DEFAULT_CAL = { rowHeightIn: 0.5, xStepsPerInch: 1840, diameterIn: 3.2, measured: false };

export function boxCommands() {
  return ["M 0 0", `D ${TEST_BOX_X} 0`, `D ${TEST_BOX_X} ${Y_TRAVEL}`, `D 0 ${Y_TRAVEL}`, "D 0 0", "DRAWEND"];
}

export function calibrationFrom({ heightIn, widthIn, diameterIn }) {
  const ok = (v) => Number.isFinite(v) && v > 0;
  if (!(ok(heightIn) && ok(widthIn) && ok(diameterIn))) throw new Error("height, width and roll diameter must be above zero");
  return { rowHeightIn: heightIn, xStepsPerInch: TEST_BOX_X / widthIn, diameterIn, measured: true };
}

// The X motor turns the spool, so a fatter roll moves more tape per step.
export function effectiveXStepsPerInch(cal, diameterIn) {
  return cal.xStepsPerInch * cal.diameterIn / diameterIn;
}

export const toInches = (value, unit) => (unit === "mm" ? value / 25.4 : value);

export function loadCalibration(storage = globalThis.localStorage) {
  try {
    const c = JSON.parse(storage.getItem(CAL_KEY));
    if (c && c.rowHeightIn > 0 && c.xStepsPerInch > 0 && c.diameterIn > 0) return c;
  } catch {}
  return { ...DEFAULT_CAL };
}

export function saveCalibration(cal, storage = globalThis.localStorage) {
  try { storage.setItem(CAL_KEY, JSON.stringify(cal)); } catch {}
}
```

- [ ] **Step 4: Run the tests**

Run: `npm test`
Expected: 32 tests pass.

- [ ] **Step 5: Checkpoint.**

---

### Task 5: Streaming a job (`plot.js`)

**Files:**
- Create: `docs/draw/plot.js`
- Test: `tests/plot.test.js`

- [ ] **Step 1: Write the failing tests** in `tests/plot.test.js`:

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { runJob } from "../docs/draw/plot.js";

// Stands in for window.labelMaker: records what was sent and answers with replyFor(line).
// replyFor may return an Error to simulate a timeout or disconnect.
function fakeLabelMaker(replyFor) {
  const sent = [], timeouts = [];
  return {
    sent,
    timeouts,
    async command(line, accepts, ms) {
      sent.push(line);
      timeouts.push(ms);
      const reply = replyFor(line);
      if (reply instanceof Error) throw reply;
      assert.ok(accepts(reply), `"${reply}" should answer "${line}"`);
      return reply;
    },
    async send(line) { sent.push(line); },
  };
}
const normalReply = (l) => (l.startsWith("ROWEND") ? "RESUMED" : "OK");

// Shaped like layout.js's rowCommands output: one stroke in row 1, none in row 2.
const job = {
  rows: [
    { commands: ["M 0 0", "MARK", "M 5 5", "D 6 6", "M 10 0", "MARK", "ROWEND 1 2"], strokeStarts: [2] },
    { commands: ["M 0 0", "MARK", "M 10 0", "MARK", "DRAWEND"], strokeStarts: [] },
  ],
};
const all = job.rows.flatMap((r) => r.commands);

test("runJob sends every command in order and waits at row ends", async () => {
  const lm = fakeLabelMaker(normalReply);
  const seen = [];
  assert.equal(await runJob(job, lm, { onProgress: (p) => seen.push(p) }), "done");
  assert.deepEqual(lm.sent, all);
  assert.ok(seen.some((p) => p.waiting && p.row === 0));
  assert.equal(seen.at(-1).done, all.length);
  assert.equal(seen.at(-1).grand, all.length);
});

test("runJob counts a stroke as done only after its last command", async () => {
  const lm = fakeLabelMaker(normalReply);
  const seen = [];
  await runJob(job, lm, { onProgress: (p) => seen.push(p) });
  // Progress is reported before each command; row 1's commands are indexes 0..6.
  assert.deepEqual(seen.slice(0, 7).map((p) => p.strokesDone), [0, 0, 0, 0, 1, 1, 1]);
  assert.ok(seen.slice(7, 12).every((p) => p.strokesDone === 0));   // row 2 has no strokes
});

test("runJob gives moves a short timeout and the row-end wait a long one", async () => {
  const lm = fakeLabelMaker(normalReply);
  await runJob(job, lm);
  assert.ok(lm.timeouts[0] <= 5 * 60 * 1000);
  assert.ok(lm.timeouts[all.indexOf("ROWEND 1 2")] >= 60 * 60 * 1000);
});

test("runJob can start at a later row", async () => {
  const lm = fakeLabelMaker(() => "OK");
  assert.equal(await runJob(job, lm, { fromRow: 1 }), "done");
  assert.deepEqual(lm.sent, job.rows[1].commands);
});

test("runJob stops before the next command when asked", async () => {
  let stop = false;
  const lm = fakeLabelMaker(() => { stop = true; return "OK"; });
  assert.equal(await runJob(job, lm, { isStopped: () => stop }), "stopped");
  assert.deepEqual(lm.sent, ["M 0 0"]);
});

test("runJob ends when the board reports STOPPED during a row-end wait", async () => {
  const lm = fakeLabelMaker((l) => (l.startsWith("ROWEND") ? "STOPPED" : "OK"));
  assert.equal(await runJob(job, lm), "stopped");
  assert.equal(lm.sent.at(-1), "ROWEND 1 2");
});

test("runJob sends STOP and names the row when the board answers ERR", async () => {
  const lm = fakeLabelMaker((l) => (l === "M 10 0" ? "ERR usage: M|D x y" : "OK"));
  await assert.rejects(runJob(job, lm), /^Error: row 1: .*usage: M\|D x y/);
  assert.equal(lm.sent.at(-1), "STOP");
});

test("runJob sends STOP when a reply never comes", async () => {
  const lm = fakeLabelMaker((l) => (l === "D 6 6" ? new Error("No reply from the label maker") : "OK"));
  await assert.rejects(runJob(job, lm), /row 1: No reply/);
  assert.equal(lm.sent.at(-1), "STOP");
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `npm test`
Expected: FAIL, `Cannot find module ... docs/draw/plot.js`.

- [ ] **Step 3: Write `docs/draw/plot.js`**

```js
// Sends a drawing job to the label maker one command at a time.
// lm is window.labelMaker from index.html (lm.command, and lm.send for the safety STOP).

const MOVE_TIMEOUT_MS = 120000;              // longest single move is well under a minute
const WAIT_TIMEOUT_MS = 24 * 60 * 60 * 1000; // the row-end wait lasts as long as the user needs

const isMoveReply = (l) => l === "OK" || l === "STOPPED" || l.startsWith("ERR");
const isWaitReply = (l) => l === "RESUMED" || l === "STOPPED" || l.startsWith("ERR");

// Resolves "done" or "stopped". On an ERR reply, a timeout or a disconnect it sends STOP
// (so the pen lifts and the motors switch off) and throws an error naming the row.
// onProgress gets { row, strokesDone, done, grand, waiting }: strokesDone counts strokes
// already finished, so stroke number strokesDone is the one being drawn.
export async function runJob(job, lm, options = {}) {
  let row = options.fromRow ?? 0;
  try {
    return await sendRows(job, lm, options, (i) => { row = i; });
  } catch (e) {
    try { await lm.send("STOP"); } catch {}
    throw new Error(`row ${row + 1}: ${e.message}`);
  }
}

async function sendRows(job, lm, { fromRow = 0, isStopped = () => false, onProgress = () => {} }, atRow) {
  const grand = job.rows.slice(fromRow).reduce((a, r) => a + r.commands.length, 0);
  let done = 0;
  for (let i = fromRow; i < job.rows.length; i++) {
    atRow(i);
    const { commands, strokeStarts } = job.rows[i];
    // Stroke j ends where stroke j+1 starts; the last one where the row's closing
    // "M rowEnd 0", "MARK", "ROWEND/DRAWEND" begin.
    const strokeEnds = strokeStarts.length ? [...strokeStarts.slice(1), commands.length - 3] : [];
    let strokesDone = 0;
    for (let k = 0; k < commands.length; k++) {
      if (isStopped()) return "stopped";
      while (strokesDone < strokeEnds.length && strokeEnds[strokesDone] <= k) strokesDone++;
      const cmd = commands[k], waiting = cmd.startsWith("ROWEND");
      onProgress({ row: i, strokesDone, done, grand, waiting });
      const reply = await lm.command(cmd, waiting ? isWaitReply : isMoveReply, waiting ? WAIT_TIMEOUT_MS : MOVE_TIMEOUT_MS);
      if (reply.startsWith("ERR")) throw new Error(`label maker said "${reply.slice(4)}"`);
      if (reply === "STOPPED") return "stopped";
      done++;
    }
  }
  onProgress({ row: job.rows.length - 1, strokesDone: Infinity, done, grand, waiting: false });
  return "done";
}
```

How Stop works end to end: the page sets `stopRequested` and sends `STOP` straight away. The board finishes the move it's on (replying `OK`), then handles `STOP` (pen up, motors off, replying `STOPPED`). `runJob` sees `isStopped()` before its next command and returns `"stopped"`. During a row-end wait the board answers `STOPPED` instead of `RESUMED`, which ends the wait.

If anything goes wrong (an `ERR` reply, a timeout, a disconnect), `runJob` sends `STOP` itself so the pen lifts and the motors switch off, then throws an error starting `row N:`.

- [ ] **Step 4: Run the tests**

Run: `npm test`
Expected: 40 tests pass, 0 fail.

- [ ] **Step 5: Checkpoint.**

---

### Task 6: OpenCV.js and tracing (`trace.js`)

**Files:**
- Create: `docs/vendor/opencv.js`, `docs/vendor/LICENSE-opencv.txt`, `docs/draw/trace.js`

- [ ] **Step 1: Vendor OpenCV.js 4.10.0 and its license**

```sh
mkdir -p docs/vendor
curl -L -o docs/vendor/opencv.js https://docs.opencv.org/4.10.0/opencv.js
curl -L -o docs/vendor/LICENSE-opencv.txt https://raw.githubusercontent.com/opencv/opencv/4.10.0/LICENSE
ls -l docs/vendor
```

Expected: `opencv.js` is 10,378,211 bytes and `LICENSE-opencv.txt` is 11,358 bytes (both sizes checked on 2026-12-13). It's vendored rather than loaded from a CDN so GitHub Pages serves everything and a pinned file can't change under us.

- [ ] **Step 2: Write `docs/draw/trace.js`**

```js
// Picture -> outline strokes. OpenCV.js finds the edges; strokes.js turns them into pen paths.
import { maskToStrokes } from "./strokes.js";

const MAX_SIDE = 1000;   // pixels on the long side: finer than the pen can draw at 7"
let opencv = null;

// OpenCV.js is about 10 MB, so it loads the first time a picture is traced. This resolves to
// { cv } rather than cv itself: the OpenCV module has a then() method, and passing it straight
// to resolve() would make the promise wait on it forever.
function loadOpenCV() {
  if (!opencv) {
    opencv = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = new URL("../vendor/opencv.js", import.meta.url).href;
      script.onerror = () => { opencv = null; reject(new Error("couldn't load OpenCV.js")); };
      script.onload = () => {
        const cv = window.cv;
        if (cv instanceof Promise) cv.then((m) => resolve({ cv: m }));
        else if (cv.Mat) resolve({ cv });
        else cv.onRuntimeInitialized = () => resolve({ cv });
      };
      document.head.appendChild(script);
    });
  }
  return opencv;
}

// picture: anything drawImage accepts (an ImageBitmap here). detail 0..100, cleanup in pixels.
// Returns { w, h, strokes } with strokes in the scaled picture's pixels.
export async function imageToStrokes(picture, { detail, cleanup }) {
  const { cv } = await loadOpenCV();
  const k = Math.min(1, MAX_SIDE / Math.max(picture.width, picture.height));
  const w = Math.max(1, Math.round(picture.width * k)), h = Math.max(1, Math.round(picture.height * k));
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);   // transparent PNGs trace against white
  g.drawImage(picture, 0, 0, w, h);

  const src = cv.imread(canvas), gray = new cv.Mat(), even = new cv.Mat(), edges = new cv.Mat();
  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    if (cv.CLAHE) {                                 // even out contrast, locally
      const clahe = new cv.CLAHE(2.0, new cv.Size(8, 8));
      clahe.apply(gray, even);
      clahe.delete();
    } else {
      cv.equalizeHist(gray, even);
    }
    cv.GaussianBlur(even, even, new cv.Size(5, 5), 0);
    const high = 220 - 1.9 * detail;                // Detail 0..100 -> Canny threshold 220..30
    cv.Canny(even, edges, high / 2.5, high);
    const data = new Uint8Array(w * h);
    for (let i = 0; i < data.length; i++) data[i] = edges.data[i] ? 1 : 0;
    return { w, h, strokes: maskToStrokes({ w, h, data }, { minLength: cleanup, epsilon: 1 }) };
  } finally {
    src.delete(); gray.delete(); even.delete(); edges.delete();
  }
}
```

This module only runs in a browser. Task 8 checks it in Chrome.

- [ ] **Step 3: Checkpoint.**

---

### Task 7: Page changes in `docs/index.html`

**Files:**
- Modify: `docs/index.html`

- [ ] **Step 1: Give the Font card an id** so the Drawing tab can hide it (fonts don't apply to drawings).

Replace:
```html
  <section class="card">
    <h2>Font</h2>
```
with:
```html
  <section class="card" id="fontCard">
    <h2>Font</h2>
```

- [ ] **Step 2: Add the Drawing tab button.** Replace:
```html
      <button role="tab" aria-selected="false" id="tabBatch">List of labels</button>
    </div>
```
with:
```html
      <button role="tab" aria-selected="false" id="tabBatch">List of labels</button>
      <button role="tab" aria-selected="false" id="tabDrawing">Drawing</button>
    </div>
```

- [ ] **Step 3: Add the Drawing panel** directly after the closing `</div>` of `<div id="batch" hidden>` (just before `</section>` of that card). Replace:
```html
      <ul class="queue" id="queue"></ul>
    </div>
  </section>
```
with:
```html
      <ul class="queue" id="queue"></ul>
    </div>

    <div id="drawing" hidden>
      <div class="drop" id="drop" tabindex="0" role="button" aria-label="Choose a picture to draw">
        <span id="dropText">Drop a picture here, click to choose one, or paste it with Ctrl+V</span>
      </div>
      <input type="file" id="pictureFile" accept="image/*" hidden>

      <div class="controls">
        <div class="ctl"><span>Line style</span>
          <div class="seg" role="radiogroup" aria-label="Line style">
            <button role="radio" aria-checked="true">Sharp edges</button>
            <button role="radio" aria-checked="false" disabled title="Coming soon">Sketch</button>
          </div>
        </div>
        <label class="ctl">Detail <input type="range" id="detail" min="0" max="100"></label>
        <label class="ctl">Clean up <input type="range" id="cleanup" min="0" max="60"></label>
        <label class="ctl">Width along the tape (inches, up to 7) <input type="number" id="widthIn" min="0.5" max="7" step="0.25"></label>
        <div class="ctl"><span>Rotate</span>
          <div class="seg" role="radiogroup" aria-label="Rotate" id="rotateSeg">
            <button role="radio" data-value="auto">Auto</button><button role="radio" data-value="off">Off</button><button role="radio" data-value="90">90°</button>
          </div>
        </div>
        <label class="ctl">Row overlap <span id="overlapVal"></span><input type="range" id="overlap" min="0" max="30"></label>
        <label class="ctl">Roll diameter (inches) <input type="number" id="diameterIn" min="3.1" max="12" step="0.1"></label>
      </div>
      <p class="hint" id="sizeLine"></p>

      <div class="seg" role="radiogroup" aria-label="Preview" id="viewSeg">
        <button role="radio" data-value="strips">Strips</button><button role="radio" data-value="assembled">Assembled</button>
      </div>
      <div class="draw-wrap"><canvas id="drawPreview" hidden aria-label="Preview of the drawing on tape"></canvas></div>

      <div class="row">
        <button class="primary" id="drawPrintBtn" disabled>Print drawing</button>
        <label class="hint">Start at row <select id="startRow"></select></label>
        <span class="hint" id="drawEstimate"></span>
      </div>
      <div class="confirm" id="drawConfirm" hidden>
        <p id="confirmText"></p>
        <div class="row"><button class="primary" id="confirmGo">Start printing</button><button id="confirmCancel">Cancel</button></div>
      </div>
      <div class="progress" id="drawProgress" hidden>
        <div class="bar"><span id="progressBar"></span></div>
        <p class="hint" id="progressText"></p>
        <div id="waitBox" hidden>
          <p>Tear off the strip, put the roll back, then press <b>Continue</b> or the joystick button.</p>
          <button class="primary" id="continueBtn">Continue</button>
        </div>
        <button id="drawStopBtn" hidden>Stop</button>
      </div>

      <details class="calib">
        <summary>Calibration</summary>
        <p class="hint" id="calStatus"></p>
        <p class="hint" id="calHint">Draw the test box, measure its outside height and width, and enter them with the roll diameter it was drawn on.</p>
        <div class="row"><button id="calBoxBtn" disabled>Draw test box</button></div>
        <div class="controls">
          <label class="ctl">Height <input type="number" id="calH" min="0" step="0.01"></label>
          <label class="ctl">Width <input type="number" id="calW" min="0" step="0.01"></label>
          <label class="ctl">Units <select id="calUnit"><option value="in">inches</option><option value="mm">mm</option></select></label>
          <label class="ctl">Roll diameter (inches) <input type="number" id="calD" min="3.1" step="0.1"></label>
        </div>
        <button id="calSaveBtn">Save</button>
      </details>
    </div>
  </section>
```

- [ ] **Step 4: Add the CSS.** Insert just before the line `  [hidden] { display: none !important; }`:

```css
  /* Drawing tab */
  .drop { display: grid; place-items: center; min-height: 96px; padding: 16px; border: 1px dashed var(--edge-strong); border-radius: 12px;
          background: var(--band); color: var(--muted); text-align: center; cursor: pointer; font: 13px/1.5 var(--mono); }
  .drop:hover, .drop.over { border-color: var(--accent); color: var(--foreground); }
  .controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px 20px; margin: 16px 0 8px; }
  .ctl { display: grid; gap: 6px; align-content: start; min-width: 0; font: 500 12px/1.3 var(--mono); color: var(--muted); letter-spacing: .04em; }
  .ctl input[type=range] { width: 100%; accent-color: var(--accent); }
  input[type=number], select { font: 14px var(--mono); color: var(--heading); background: var(--background); border: 1px solid var(--edge);
                               border-radius: 8px; padding: 8px 10px; }
  .ctl input[type=number], .ctl select { width: 100%; }
  .seg { display: inline-flex; gap: 4px; padding: 3px; background: var(--band); border: 1px solid var(--edge); border-radius: 10px; justify-self: start; }
  .seg button { box-shadow: none; background: transparent; border-color: transparent; padding: 7px 10px; font-size: 13px; color: var(--muted); }
  .seg button:hover:not(:disabled) { box-shadow: none; background: var(--raised); color: var(--foreground); }
  .seg button[aria-checked="true"] { background: var(--raised); border-color: var(--edge); color: var(--heading); box-shadow: var(--shadow-control); }
  .draw-wrap { margin: 12px 0; min-width: 0; }
  .draw-wrap canvas { display: block; }
  .confirm, .progress { margin-top: 12px; padding: 14px; border-radius: 12px; background: var(--band); border: 1px solid var(--edge); display: grid; gap: 10px; }
  .confirm p, .progress p { margin: 0; }
  .bar { height: 8px; border-radius: 999px; background: var(--background); border: 1px solid var(--edge); overflow: hidden; }
  .bar span { display: block; height: 100%; width: 0; background: var(--accent); transition: width .2s; }
  #waitBox { display: grid; gap: 10px; justify-items: start; }
  #waitBox[hidden] { display: none; }
  .calib { margin-top: 18px; }
  .calib summary { cursor: pointer; font: 500 12px/1 var(--mono); letter-spacing: .24em; text-transform: uppercase; color: var(--muted); }
  .calib[open] summary { margin-bottom: 12px; }
```

- [ ] **Step 5: Reject pending replies on disconnect.** A job waiting on a reply should fail at once when the cable is pulled, not after a two-minute timeout. Replace:
```js
function disconnected() {
  connected = false; busy = false; writer = null; port = null;
```
with:
```js
function disconnected() {
  for (const w of waiters) { clearTimeout(w.timer); w.reject(new Error("Disconnected")); }
  waiters = [];
  connected = false; busy = false; writer = null; port = null;
```

- [ ] **Step 6: Announce state changes.** In `updateButtons()`, replace:
```js
  $("batchHint").textContent = labels.length ? `${labels.length} label${labels.length > 1 ? "s" : ""} · about ${fmtTime(secs)}` : "";
}
```
with:
```js
  $("batchHint").textContent = labels.length ? `${labels.length} label${labels.length > 1 ? "s" : ""} · about ${fmtTime(secs)}` : "";
  window.dispatchEvent(new Event("labelmaker:state"));   // the Drawing tab updates its own buttons
}
```

- [ ] **Step 7: Three-way tabs.** Replace:
```js
function setTab(batch) {
  $("tabSingle").setAttribute("aria-selected", !batch); $("tabBatch").setAttribute("aria-selected", batch);
  $("single").hidden = batch; $("batch").hidden = !batch;
  if (!batch) renderPreview();
}
$("tabSingle").onclick = () => setTab(false);
$("tabBatch").onclick = () => setTab(true);
```
with:
```js
function setTab(name) {
  for (const [tab, panel] of [["tabSingle", "single"], ["tabBatch", "batch"], ["tabDrawing", "drawing"]]) {
    $(tab).setAttribute("aria-selected", panel === name);
    $(panel).hidden = panel !== name;
  }
  $("fontCard").hidden = name === "drawing";
  if (name === "single") renderPreview();
  window.dispatchEvent(new Event("labelmaker:tab"));
}
$("tabSingle").onclick = () => setTab("single");
$("tabBatch").onclick = () => setTab("batch");
$("tabDrawing").onclick = () => setTab("drawing");
```

- [ ] **Step 8: Expose the connection to the module.** Insert just before the line `if (!("serial" in navigator)) {` near the end of the script:

```js
// The Drawing tab (draw/drawing.js, an ES module) uses the connection through this.
window.labelMaker = {
  command, send, log, setStatus, fmtTime,
  get connected() { return connected; },
  get busy() { return busy; },
  setBusy(b) { busy = b; updateButtons(); },
};
```

- [ ] **Step 9: Load the module.** Replace:
```html
renderPreview();
</script>
</body>
```
with:
```html
renderPreview();
</script>
<script type="module" src="draw/drawing.js"></script>
</body>
```

Module scripts run after the page's classic script, so `window.labelMaker` already exists when `drawing.js` starts.

- [ ] **Step 10: Checkpoint.** The page will log a 404 for `draw/drawing.js` until Task 8. That's expected.

---

### Task 8: Preview and controller (`preview.js`, `drawing.js`), then try real pictures

**Files:**
- Create: `docs/draw/preview.js`, `docs/draw/drawing.js`

- [ ] **Step 1: Write `docs/draw/preview.js`**

```js
// Canvas previews of a drawing job: each row as its own strip of tape, or all rows stacked.
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// Size the canvas to its container's width and cssH tall, sharp on high-DPI screens.
function setup(canvas, cssH) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.parentElement.clientWidth;
  canvas.style.width = w + "px";
  canvas.style.height = cssH + "px";
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(cssH * dpr);
  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, cssH);
  g.lineCap = "round";
  g.lineJoin = "round";
  return g;
}

function path(g, strokes, map) {
  g.beginPath();
  for (const s of strokes) {
    s.forEach((p, i) => {
      const [X, Y] = map(p);
      if (i) g.lineTo(X, Y); else g.moveTo(X, Y);
    });
  }
  g.stroke();
}

// One strip per row, at true proportions, with both alignment marks. While printing,
// progress = { row, strokesDone }: finished strokes glow, the one being drawn is
// highlighted, and the rest are dimmed.
export function drawStrips(canvas, job, progress, fmtTime) {
  const pad = 12, label = 22, gap = 16;
  const tapeIn = job.widthIn + 2 * job.marginIn;
  const s = (canvas.parentElement.clientWidth - pad * 2) / tapeIn;   // pixels per inch
  const rowH = job.rowHeightIn * s, block = label + rowH + gap;
  const g = setup(canvas, Math.ceil(pad * 2 + job.rows.length * block - gap));
  g.font = `12px ${css("--mono")}`;
  job.rows.forEach((row, i) => {
    const y0 = pad + i * block, ty = y0 + label, len = tapeIn * s;
    g.fillStyle = css("--muted");
    g.fillText(`Row ${i + 1} · about ${fmtTime(row.seconds)}`, pad, y0 + 13);
    g.fillStyle = css("--tape");
    g.fillRect(pad, ty, len, rowH);
    g.strokeStyle = css("--tape-edge"); g.lineWidth = 1;
    g.strokeRect(pad + 0.5, ty + 0.5, len - 1, rowH - 1);
    g.strokeStyle = css("--accent-alt"); g.lineWidth = 1.5;               // alignment marks
    g.beginPath();
    g.moveTo(pad + 1, ty); g.lineTo(pad + 1, ty + rowH);
    g.moveTo(pad + len - 1, ty); g.lineTo(pad + len - 1, ty + rowH);
    g.stroke();
    const map = ([x, y]) => [pad + (x + job.marginIn) * s, ty + (y - row.top) * s];
    const done = !progress || progress.row > i ? row.strokes.length : progress.row < i ? 0 : progress.strokesDone;
    g.lineWidth = 1.4; g.strokeStyle = css("--pen");
    g.shadowColor = css("--pen-glow"); g.shadowBlur = 6;
    path(g, row.strokes.slice(0, done), map);
    g.shadowBlur = 0;
    const drawing = !!progress && progress.row === i && done < row.strokes.length;
    if (drawing) {
      g.strokeStyle = css("--warn"); g.lineWidth = 2.2;
      path(g, [row.strokes[done]], map);
      g.strokeStyle = css("--pen"); g.lineWidth = 1.4;
    }
    g.globalAlpha = 0.35;
    path(g, row.strokes.slice(drawing ? done + 1 : done), map);
    g.globalAlpha = 1;
  });
}

// The rows stacked as they will hang, overlaps included, turned back upright if rotated.
export function drawAssembled(canvas, job) {
  const pad = 12, m = job.marginIn, W = job.widthIn;
  // Rotation sent (x, y) to (H - y, x) with H = W in inches, so this turns it back.
  const turn = job.rotated ? ([x, y]) => [y, W - x] : (p) => p;
  const bottom = job.rows.length ? job.rows[job.rows.length - 1].top + job.rowHeightIn : 0;
  const box = job.rotated ? { x0: 0, y0: -m, x1: bottom, y1: W + m } : { x0: -m, y0: 0, x1: W + m, y1: bottom };
  const avail = canvas.parentElement.clientWidth - pad * 2;
  const s = Math.min(avail / (box.x1 - box.x0), 520 / (box.y1 - box.y0));
  const g = setup(canvas, Math.ceil((box.y1 - box.y0) * s + pad * 2));
  const map = (p) => { const [x, y] = turn(p); return [pad + (x - box.x0) * s, pad + (y - box.y0) * s]; };
  for (const row of job.rows) {
    const t = row.top, b = row.top + job.rowHeightIn;
    const corners = [[-m, t], [W + m, t], [W + m, b], [-m, b]].map(map);
    g.beginPath();
    corners.forEach(([X, Y], i) => (i ? g.lineTo(X, Y) : g.moveTo(X, Y)));
    g.closePath();
    g.globalAlpha = 0.7; g.fillStyle = css("--tape"); g.fill();
    g.globalAlpha = 1; g.strokeStyle = css("--tape-edge"); g.lineWidth = 1; g.stroke();
  }
  g.strokeStyle = css("--pen"); g.lineWidth = 1.4;
  for (const row of job.rows) path(g, row.strokes, map);
}
```

- [ ] **Step 2: Write `docs/draw/drawing.js`**

```js
// The Drawing tab: picture -> outline strokes -> rows of tape -> label maker.
// index.html owns the USB connection and exposes it as window.labelMaker.
import { imageToStrokes } from "./trace.js";
import { buildJob, MAX_WIDTH_IN } from "./layout.js";
import { drawStrips, drawAssembled } from "./preview.js";
import { runJob } from "./plot.js";
import {
  loadCalibration, saveCalibration, calibrationFrom, effectiveXStepsPerInch, boxCommands, toInches,
} from "./calibrate.js";

const lm = window.labelMaker;
const $ = (id) => document.getElementById(id);
const SETTINGS_KEY = "lm-drawing";
const DEFAULTS = { detail: 50, cleanup: 12, widthIn: 6, rotate: "auto", overlap: 0, diameterIn: 3.2, view: "strips" };
const LONG_ROW_SECONDS = 30 * 60;

let settings = loadSettings();
let cal = loadCalibration();
let picture = null;   // ImageBitmap
let traced = null;    // { w, h, strokes } in picture pixels
let job = null;       // from buildJob
let printing = false, stopRequested = false, progress = null;

function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") }; }
  catch { return { ...DEFAULTS }; }
}
function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {}
}
const inch = (v) => `${+v.toFixed(2)}"`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// ------------------------------------------------------------------ picture -> job
async function loadPicture(file) {
  if (!file || !file.type.startsWith("image/")) return;
  try { picture = await createImageBitmap(file); }
  catch { $("dropText").textContent = "Couldn't read that picture. Try a PNG or JPG."; return; }
  $("dropText").textContent = `${file.name || "Pasted picture"} · drop, choose or paste another to replace it`;
  retrace();
}

let traceTimer = null, traceRun = 0;
function retrace() {
  clearTimeout(traceTimer);
  traceTimer = setTimeout(async () => {
    if (!picture) return;
    const run = ++traceRun;
    $("sizeLine").textContent = "Finding lines…";
    try {
      const t = await imageToStrokes(picture, { detail: settings.detail, cleanup: settings.cleanup });
      if (run !== traceRun) return;   // a newer slider position has started
      traced = t;
      replan();
    } catch (e) {
      $("sizeLine").textContent = "Couldn't process the picture: " + e.message;
      lm.log("! " + e.message);
    }
  }, 150);
}

// Slider drags fire many input events and a busy photo takes a moment to lay out.
let replanTimer = null;
function replanSoon() {
  clearTimeout(replanTimer);
  replanTimer = setTimeout(replan, 60);
}

function replan() {
  try {
    job = traced && buildJob(traced.strokes, traced.w, traced.h, {
      widthIn: settings.widthIn,
      rotate: settings.rotate,
      overlap: settings.overlap / 100,
      rowHeightIn: cal.rowHeightIn,
      xStepsPerInch: effectiveXStepsPerInch(cal, settings.diameterIn),
    });
  } catch (e) {
    job = null;
    lm.log("! " + e.message);
    render();
    $("sizeLine").textContent = "Couldn't lay out the drawing: " + e.message;
    return;
  }
  render();
}

// ------------------------------------------------------------------ display
function render() {
  if (job) {
    const n = job.rows.length;
    let line = `${job.rotated ? "Rotated → " : ""}${inch(job.widthIn)} × ${inch(job.heightIn)} → ${plural(n, "row")}`;
    if (job.rotated) line += ` (unrotated: ${plural(job.rowsUnrotated, "row")})`;
    else if (job.rowsRotated < n) line += ` (rotated: ${plural(job.rowsRotated, "row")})`;
    $("sizeLine").textContent = line;
    const slow = job.rows.some((r) => r.seconds > LONG_ROW_SECONDS);
    $("drawEstimate").textContent = `${plural(job.strokeCount, "stroke")} · about ${lm.fmtTime(job.totalSeconds)}`
      + (slow ? " · a row takes over 30 min: try less Detail or more Clean up" : "");
    $("drawEstimate").className = "hint" + (slow ? " warn" : "");
    const sel = $("startRow"), keep = Math.min(+sel.value || 0, n - 1);
    sel.innerHTML = job.rows.map((_, i) => `<option value="${i}">${i + 1}</option>`).join("");
    sel.value = String(keep);
  } else {
    $("drawEstimate").textContent = "";
    $("startRow").innerHTML = "";
  }
  $("calStatus").textContent = cal.measured
    ? `Calibrated: rows are ${inch(cal.rowHeightIn)} tall, measured on a ${inch(cal.diameterIn)} roll.`
    : "Using an estimated scale, so sizes are approximate until you calibrate.";
  drawPreview();
  updateDrawButtons();
}

let previewQueued = false;
function drawPreview() {
  if (previewQueued) return;
  previewQueued = true;
  requestAnimationFrame(() => {
    previewQueued = false;
    const canvas = $("drawPreview");
    if ($("drawing").hidden) return;   // no width to measure while the tab is hidden
    canvas.hidden = !job;
    if (!job) return;
    if (settings.view === "assembled") drawAssembled(canvas, job);
    else drawStrips(canvas, job, progress, lm.fmtTime);
  });
}

function updateDrawButtons() {
  const can = lm.connected && !lm.busy;
  $("drawPrintBtn").disabled = !can || !job;
  $("calBoxBtn").disabled = !can;
  $("drawStopBtn").hidden = !printing;
}

// ------------------------------------------------------------------ printing
function askToPrint() {
  const from = +$("startRow").value || 0, n = job.rows.length;
  const secs = job.rows.slice(from).reduce((a, r) => a + r.seconds, 0);
  const which = from ? `rows ${from + 1} to ${n}` : plural(n, "row");
  $("confirmText").textContent = `Print ${which}, ${inch(job.widthIn)} of drawing each, about ${lm.fmtTime(secs)} `
    + "plus the time to tear off each strip. Put fresh tape under the pen first.";
  $("drawConfirm").hidden = false;
}

function showProgress(p) {
  progress = p;
  const pct = p.grand ? Math.round(100 * p.done / p.grand) : 100;
  $("progressBar").style.width = pct + "%";
  $("waitBox").hidden = !p.waiting;
  $("progressText").textContent = p.waiting
    ? `Row ${p.row + 1} of ${job.rows.length} done.`
    : `Row ${p.row + 1} of ${job.rows.length} · ${pct}%`;
  drawPreview();
}

async function startPrint() {
  $("drawConfirm").hidden = true;
  const fromRow = +$("startRow").value || 0;
  printing = true; stopRequested = false; progress = null;
  lm.setBusy(true);
  lm.setStatus("busy", "Drawing");
  $("drawProgress").hidden = false;
  $("progressText").textContent = "";
  let stoppedAt = null;
  try {
    const result = await runJob(job, lm, { fromRow, isStopped: () => stopRequested, onProgress: showProgress });
    if (result === "stopped") {
      stoppedAt = progress?.row ?? fromRow;
      $("progressText").textContent = `Stopped in row ${stoppedAt + 1}. Use Start at row to print from there.`;
    } else {
      $("progressText").textContent = "Done. Tear off the last strip.";
    }
    lm.setStatus("ok", "Ready");
  } catch (e) {
    stoppedAt = progress?.row ?? fromRow;
    $("progressText").textContent = `Stopped at ${e.message}. Use Start at row to print from there.`;
    if (lm.connected) lm.setStatus("err", "Error");
    lm.log("! " + e.message);
  }
  printing = false;
  progress = null;
  $("waitBox").hidden = true;
  lm.setBusy(false);
  if (stoppedAt !== null) $("startRow").value = String(stoppedAt);
  drawPreview();
  updateDrawButtons();
}

// ------------------------------------------------------------------ calibration
async function drawTestBox() {
  lm.setBusy(true);
  lm.setStatus("busy", "Drawing test box");
  try {
    for (const c of boxCommands()) {
      const r = await lm.command(c, (l) => l === "OK" || l === "STOPPED" || l.startsWith("ERR"), 120000);
      if (r !== "OK") throw new Error(r === "STOPPED" ? "stopped" : r.slice(4));
    }
    lm.setStatus("ok", "Ready");
    $("calHint").textContent = "Measure the box's outside height and width, then enter them below.";
  } catch (e) {
    if (lm.connected) lm.setStatus("err", "Error");
    lm.log("! " + e.message);
    $("calHint").textContent = "The test box didn't finish: " + e.message;
  }
  lm.setBusy(false);
}

function saveCal() {
  const unit = $("calUnit").value;
  const heightIn = toInches(parseFloat($("calH").value), unit);
  const widthIn = toInches(parseFloat($("calW").value), unit);
  const diameterIn = parseFloat($("calD").value);
  if (!(heightIn > 0 && widthIn > 0 && diameterIn > 0)) {
    $("calHint").textContent = "Enter the height, width and roll diameter as numbers above zero.";
    return;
  }
  cal = calibrationFrom({ heightIn, widthIn, diameterIn });
  saveCalibration(cal);
  $("calHint").textContent = "Saved.";
  replan();
}

// ------------------------------------------------------------------ wiring
function bindRange(id, key, after) {
  const el = $(id);
  el.value = settings[key];
  el.addEventListener("input", () => { settings[key] = +el.value; saveSettings(); after(); });
}
function bindNumber(id, key, min, max) {
  const el = $(id);
  el.value = settings[key];
  el.addEventListener("change", () => {
    const v = Math.min(max, Math.max(min, parseFloat(el.value) || settings[key]));
    settings[key] = v; el.value = v; saveSettings(); replan();
  });
}
function bindSeg(id, key, after) {
  const buttons = [...$(id).querySelectorAll("button[data-value]")];
  const show = () => buttons.forEach((b) => b.setAttribute("aria-checked", b.dataset.value === settings[key]));
  buttons.forEach((b) => { b.onclick = () => { settings[key] = b.dataset.value; saveSettings(); show(); after(); }; });
  show();
}

bindRange("detail", "detail", retrace);
bindRange("cleanup", "cleanup", retrace);
bindRange("overlap", "overlap", () => { $("overlapVal").textContent = settings.overlap + "%"; replanSoon(); });
$("overlapVal").textContent = settings.overlap + "%";
bindNumber("widthIn", "widthIn", 0.5, MAX_WIDTH_IN);
bindNumber("diameterIn", "diameterIn", 3.1, 12);
bindSeg("rotateSeg", "rotate", replan);
bindSeg("viewSeg", "view", drawPreview);

const drop = $("drop");
drop.onclick = () => $("pictureFile").click();
drop.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("pictureFile").click(); } };
$("pictureFile").onchange = (e) => loadPicture(e.target.files[0]);
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); loadPicture(e.dataTransfer.files[0]); });
document.addEventListener("paste", (e) => {
  if ($("drawing").hidden) return;
  const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith("image/"));
  if (item) loadPicture(item.getAsFile());
});

$("drawPrintBtn").onclick = askToPrint;
$("confirmGo").onclick = startPrint;
$("confirmCancel").onclick = () => { $("drawConfirm").hidden = true; };
$("continueBtn").onclick = () => lm.send("CONTINUE").catch(() => {});
$("drawStopBtn").onclick = () => { stopRequested = true; lm.send("STOP").catch(() => {}); };
$("calBoxBtn").onclick = drawTestBox;
$("calSaveBtn").onclick = saveCal;
$("calD").value = settings.diameterIn;

window.addEventListener("labelmaker:state", updateDrawButtons);
window.addEventListener("labelmaker:tab", drawPreview);
window.addEventListener("resize", drawPreview);
render();
```

- [ ] **Step 3: Serve the page locally.** ES modules don't load from `file://`. Create `tools/serve.py`:

```python
"""Serve docs/ on http://localhost:8765 for trying the web app locally.

    python tools/serve.py [port]

`python -m http.server` won't do on Windows: it takes file types from the registry, which
often maps .mjs to text/plain, and browsers refuse to run module scripts served that way
(the Sketch style's worker needs them). GitHub Pages serves them correctly.
Only reachable from this computer. Ctrl+C to stop.
"""
import functools
import http.server
import pathlib
import sys

DOCS = pathlib.Path(__file__).resolve().parent.parent / "docs"
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".wasm": "application/wasm",
        ".onnx": "application/octet-stream",
    }


server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), functools.partial(Handler, directory=str(DOCS)))
print(f"Serving {DOCS} at http://localhost:{PORT}/  (Ctrl+C to stop)")
try:
    server.serve_forever()
except KeyboardInterrupt:
    pass
```

and run it:

```sh
python tools/serve.py
```

`python -m http.server` isn't enough on Windows: it takes file types from the registry, which can map `.mjs` to `text/plain`, and then the Sketch worker won't load.

Open `http://localhost:8765/` in Chrome (Web Serial works on localhost).

- [ ] **Step 4: Check it in the browser** with no label maker connected:
1. The **One label** and **List of labels** tabs work as before, and the Font card shows on both.
2. **Drawing** hides the Font card and shows the drop zone and controls. The DevTools console has no errors.
3. Drop a PNG or JPG. "Finding lines…" appears, then a size line like `6" × 3.9" → 8 rows`, and the Strips preview draws each row with a mark at both ends.
4. Move **Detail** and **Clean up**: the preview redraws after a short pause, and more Detail gives more lines.
5. Use a portrait picture: with **Rotate: Auto** the size line starts `Rotated →` and lists the unrotated row count. **Off** gives more rows.
6. **Assembled** shows the picture upright, including when rotated.
7. **Row overlap** at 20% reduces the row count and the Assembled view shows the strips overlapping.
8. Paste a picture with Ctrl+V while on the Drawing tab: it loads.
9. Reload the page: the slider and setting values are kept.

If OpenCV fails to start, look at `window.cv` in the console and fix `loadOpenCV()` to match how this build initialises. It handles a Promise, a ready module, and `onRuntimeInitialized`.

- [ ] **Step 5: Checkpoint with the user (the main review point).** Ask them to try 3–4 of their own pictures (a logo, a cartoon, a photo, a portrait) and say whether the lines look right. Tune the Detail mapping in `trace.js` (`high = 220 - 1.9 * detail`), the blur size, or the default Clean up from what they say. Save the pictures they want to keep in `art/samples/` for later comparisons.

---

### Task 8b: Sketch style (ML line-drawing model)

**Files:**
- Create: `docs/draw/sketch.js`, `docs/draw/sketch-worker.js`, `tests/sketch.test.js`, `docs/vendor/ort/` (ONNX Runtime Web 1.31.1, WebAssembly build)
- Already present: `docs/models/informative-drawings-contour.onnx` (17.2 MB) and `docs/models/LICENSE-informative-drawings.txt`. See `design/sketch-model-notes.md` for where they came from and the tensor details: input `input` float32 [1,3,H,W] RGB 0..1 with H and W multiples of 4; output `output` float32 [1,1,H,W], dark lines (near 0) on white.
- Modify: `docs/index.html` (Line style buttons), `docs/draw/drawing.js`

- [ ] **Step 1: Write the failing tests** in `tests/sketch.test.js`:

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { detailToLongSide, sketchSize, rgbaToInput, outputToMask } from "../docs/draw/sketch.js";

test("detailToLongSide runs from 384 to 768 px in multiples of 4", () => {
  assert.equal(detailToLongSide(0), 384);
  assert.equal(detailToLongSide(50), 576);
  assert.equal(detailToLongSide(100), 768);
  for (let d = 0; d <= 100; d++) assert.equal(detailToLongSide(d) % 4, 0);
});

test("sketchSize scales the long side and keeps both sides multiples of 4", () => {
  assert.deepEqual(sketchSize(1000, 500, 512), [512, 256]);
  assert.deepEqual(sketchSize(300, 1001, 512), [152, 512]);
  assert.deepEqual(sketchSize(10000, 10, 512), [512, 4]);   // never below 4
});

test("rgbaToInput makes planar RGB floats and drops alpha", () => {
  const rgba = new Uint8ClampedArray([255, 0, 51, 7, 0, 255, 102, 9]);
  const expected = [1, 0, 0, 1, 0.2, 0.4];   // R plane, G plane, B plane
  [...rgbaToInput(rgba, 2, 1)].forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 1e-6, `value ${i}`));
});

test("outputToMask marks dark pixels as lines", () => {
  assert.deepEqual([...outputToMask(new Float32Array([0, 0.49, 0.5, 1]))], [1, 1, 0, 0]);
  assert.deepEqual([...outputToMask(new Float32Array([0.2, 0.4]), 0.3)], [1, 0]);
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `npm test`
Expected: FAIL, `Cannot find module ... docs/draw/sketch.js`.

- [ ] **Step 3: Write `docs/draw/sketch.js`**

```js
// Sketch style: the informative-drawings "contour" model draws the picture as line art, which
// strokes.js then traces like an edge mask. The model runs in a Web Worker (sketch-worker.js)
// so the page stays responsive. The helpers at the top are pure and tested in Node.
import { maskToStrokes } from "./strokes.js";

// Detail 0..100 -> the model's input size (long side, px). Bigger gives finer lines but is
// slower: single-threaded WebAssembly takes several seconds at 512 px.
export const detailToLongSide = (detail) => Math.round((384 + detail * 3.84) / 4) * 4;

// Scale w x h so the long side is longSide, both sides a multiple of 4 (the model needs that).
export function sketchSize(w, h, longSide) {
  const k = longSide / Math.max(w, h);
  const side = (v) => Math.max(4, Math.round((v * k) / 4) * 4);
  return [side(w), side(h)];
}

// Canvas RGBA bytes -> the model's input: planar R, G, B floats in 0..1.
export function rgbaToInput(rgba, w, h) {
  const n = w * h, out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    out[i] = rgba[4 * i] / 255;
    out[n + i] = rgba[4 * i + 1] / 255;
    out[2 * n + i] = rgba[4 * i + 2] / 255;
  }
  return out;
}

// The model draws dark lines (near 0) on white (near 1): below the threshold is a line pixel.
export function outputToMask(output, threshold = 0.5) {
  const mask = new Uint8Array(output.length);
  for (let i = 0; i < output.length; i++) mask[i] = output[i] < threshold ? 1 : 0;
  return mask;
}

// ------------------------------------------------------------------ browser only
let worker = null, nextId = 0;
const pending = new Map();

function runModel(input, w, h) {
  if (!worker) {
    worker = new Worker(new URL("./sketch-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      const p = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) p.reject(new Error(data.error)); else p.resolve(data);
    };
    worker.onerror = (e) => {
      for (const p of pending.values()) p.reject(new Error(e.message || "the Sketch model failed"));
      pending.clear();
      worker = null;
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, input, w, h }, [input.buffer]);
  });
}

// Model results for the current picture, by input size, so Clean up re-traces instantly.
let cachedPicture = null;
const cache = new Map();

// Same contract as trace.js's imageToStrokes: resolves { w, h, strokes } in model pixels.
export async function imageToSketchStrokes(picture, { detail, cleanup }) {
  if (picture !== cachedPicture) { cache.clear(); cachedPicture = picture; }
  const longSide = detailToLongSide(detail);
  if (!cache.has(longSide)) {
    const [w, h] = sketchSize(picture.width, picture.height, longSide);
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const g = canvas.getContext("2d", { willReadFrequently: true });
    g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);   // transparent PNGs draw against white
    g.drawImage(picture, 0, 0, w, h);
    const input = rgbaToInput(g.getImageData(0, 0, w, h).data, w, h);
    const { output, w: ow, h: oh } = await runModel(input, w, h);
    cache.set(longSide, { w: ow, h: oh, mask: outputToMask(output) });
  }
  const { w, h, mask } = cache.get(longSide);
  return { w, h, strokes: maskToStrokes({ w, h, data: mask }, { minLength: cleanup, epsilon: 1 }) };
}
```

- [ ] **Step 4: Run the tests**

Run: `npm test`
Expected: 44 pass, 0 fail.

- [ ] **Step 5: Vendor ONNX Runtime Web 1.31.1.** Use the WebAssembly-only build (about 15 MB). WebGPU would be faster but adds about 30 MB, so it can come later.

```sh
T="$(mktemp -d)" && (cd "$T" && npm pack onnxruntime-web@1.31.1 && tar xzf onnxruntime-web-1.31.1.tgz)
mkdir -p docs/vendor/ort
cp "$T/package/dist/ort.wasm.bundle.min.mjs" "$T/package/dist/ort-wasm-simd-threaded.mjs" "$T/package/dist/ort-wasm-simd-threaded.wasm" docs/vendor/ort/
curl -L -o docs/vendor/ort/LICENSE-onnxruntime.txt https://raw.githubusercontent.com/microsoft/onnxruntime/v1.31.1/LICENSE
ls -l docs/vendor/ort
```

Expected sizes: `ort.wasm.bundle.min.mjs` 77,024 bytes, `ort-wasm-simd-threaded.mjs` 24,738 bytes (the bundle doesn't include this loader; without it Sketch fails with "no available backend found"), `ort-wasm-simd-threaded.wasm` 14,848,852 bytes, and the license 1,073 bytes. The npm tarball has no LICENSE of its own, hence the download.

- [ ] **Step 6: Write `docs/draw/sketch-worker.js`**

```js
// Runs the Sketch line-drawing model off the main thread (module worker, see sketch.js).
// ONNX Runtime Web, WebAssembly build. GitHub Pages can't send the headers that multi-threaded
// WebAssembly needs, so it runs single-threaded.
import * as ort from "../vendor/ort/ort.wasm.bundle.min.mjs";

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL("../vendor/ort/", import.meta.url).href;
const MODEL_URL = new URL("../models/informative-drawings-contour.onnx", import.meta.url).href;

let session = null;

// Message in: { id, input: Float32Array (planar RGB 0..1), w, h }.
// Message out: { id, output: Float32Array (0..1, lines near 0), w, h } or { id, error }.
self.onmessage = async ({ data: { id, input, w, h } }) => {
  try {
    session ??= ort.InferenceSession.create(MODEL_URL, { executionProviders: ["wasm"] });
    const s = await session;
    const result = await s.run({ input: new ort.Tensor("float32", input, [1, 3, h, w]) });
    const out = result.output;
    self.postMessage({ id, output: out.data, w: out.dims[3], h: out.dims[2] }, [out.data.buffer]);
  } catch (e) {
    session = null;   // let the next picture try loading again
    self.postMessage({ id, error: e.message || String(e) });
  }
};
```

- [ ] **Step 7: Turn on the Sketch button** in `docs/index.html`. Replace:
```html
          <div class="seg" role="radiogroup" aria-label="Line style">
            <button role="radio" aria-checked="true">Sharp edges</button>
            <button role="radio" aria-checked="false" disabled title="Coming soon">Sketch</button>
          </div>
```
with:
```html
          <div class="seg" role="radiogroup" aria-label="Line style" id="styleSeg">
            <button role="radio" data-value="sharp" title="Traces the edges of shapes: best for logos and graphics">Sharp edges</button>
            <button role="radio" data-value="sketch" title="A line-drawing model redraws it as outlines: best for photos">Sketch</button>
          </div>
```

- [ ] **Step 8: Use it from `docs/draw/drawing.js`.** Make these replacements:

   1. Replace:
```js
import { imageToStrokes } from "./trace.js";
```
   with:
```js
import { imageToStrokes } from "./trace.js";
import { imageToSketchStrokes } from "./sketch.js";
```

   2. Replace:
```js
const DEFAULTS = { detail: 50, cleanup: 12, widthIn: 6, rotate: "auto", overlap: 0, diameterIn: 3.2, view: "strips" };
```
   with:
```js
const DEFAULTS = { style: "sharp", detail: 50, cleanup: 12, widthIn: 6, rotate: "auto", overlap: 0, diameterIn: 3.2, view: "strips" };
```

   3. Replace:
```js
let traceTimer = null, traceRun = 0;
function retrace() {
  clearTimeout(traceTimer);
  traceTimer = setTimeout(async () => {
    if (!picture) return;
    const run = ++traceRun;
    $("sizeLine").textContent = "Finding lines…";
    try {
      const t = await imageToStrokes(picture, { detail: settings.detail, cleanup: settings.cleanup });
```
   with:
```js
let traceTimer = null, traceRun = 0, sketchUsed = false;
function retrace() {
  clearTimeout(traceTimer);
  traceTimer = setTimeout(async () => {
    if (!picture) return;
    const run = ++traceRun;
    const sketch = settings.style === "sketch";
    $("sizeLine").textContent = !sketch ? "Finding lines…"
      : sketchUsed ? "Drawing lines with the Sketch model (a few seconds)…"
      : "Loading the Sketch model (about 30 MB, once) and drawing lines…";
    try {
      const options = { detail: settings.detail, cleanup: settings.cleanup };
      const t = await (sketch ? imageToSketchStrokes(picture, options) : imageToStrokes(picture, options));
      if (sketch) sketchUsed = true;
```

   4. Replace:
```js
bindRange("detail", "detail", retrace);
```
   with:
```js
// Sharp edges re-traces while the Detail slider moves. Sketch re-runs a slow model, so it
// waits for the slider to be let go.
bindRange("detail", "detail", () => { if (settings.style !== "sketch") retrace(); });
$("detail").addEventListener("change", () => { if (settings.style === "sketch") retrace(); });
```

   5. Replace:
```js
bindSeg("rotateSeg", "rotate", replan);
```
   with:
```js
bindSeg("rotateSeg", "rotate", replan);
bindSeg("styleSeg", "style", retrace);
```

- [ ] **Step 9: Check it in the browser** (same local server as Task 8):
1. Choose **Sketch** with a photo loaded. The size line says the model is loading, then the preview shows outline art. The page stays responsive while it works (the model runs in a worker).
2. The DevTools Network tab shows `informative-drawings-contour.onnx`, `ort.wasm.bundle.min.mjs` and `ort-wasm-simd-threaded.wasm` loading once, with no 404s. The console has no errors.
3. Moving **Clean up** re-traces straight away (the model's output is cached). Letting go of **Detail** re-runs the model; dragging it does not.
4. Switching back to **Sharp edges** works, and the choice is remembered after a reload.
5. Note how long the model takes at Detail 0, 50 and 100. If 50 takes much over 15 s, lower the top of `detailToLongSide` and update its test.

- [ ] **Step 10: Checkpoint with the user.** Have them compare Sharp edges and Sketch on the same photos.

---

### Task 9: Firmware commands (`Label_fonts.ino`)

**Files:**
- Modify: `Label_fonts/Label_fonts.ino`

- [ ] **Step 1: Note the change in the header.** Replace:
```cpp
   - Joystick LEFT on an empty label goes back to the font menu
*/
```
with:
```cpp
   - Joystick LEFT on an empty label goes back to the font menu
   - Drawing mode over USB: M / D / MARK / ROWEND / CONTINUE / DRAWEND / STOP
*/
```

- [ ] **Step 2: Add the drawing state.** Replace:
```cpp
char serialBuf[64];
uint8_t serialLen = 0;
```
with:
```cpp
char serialBuf[64];
uint8_t serialLen = 0;

// Drawing mode: the page drives the pen with M/D/MARK and the joystick is ignored,
// except for its button during a ROWEND wait.
bool drawMode = false;
bool rowWait = false;
```

- [ ] **Step 3: Let drawing mode take over the loop.** Replace:
```cpp
  pollSerial();
  button1.loop();

  joystickX = analogRead(joystickXPin);
```
with:
```cpp
  pollSerial();
  button1.loop();

  if (drawMode) {
    if (rowWait && button1.isPressed()) resumeRow();
    return;
  }

  joystickX = analogRead(joystickXPin);
```

- [ ] **Step 4: Document the commands.** Replace:
```cpp
//   PRINT <text>   -> BUSY ... DONE        (text up to 40 characters)
// Anything else    -> ERR <reason>
```
with:
```cpp
//   PRINT <text>   -> BUSY ... DONE        (text up to 40 characters)
// Drawing (positions are motor steps; y 0 = bottom of the tape, Y_TRAVEL = top):
//   M <x> <y>      -> OK                   pen up, move
//   D <x> <y>      -> OK                   pen down, draw
//   MARK           -> OK                   full-height alignment line at the current x
//   ROWEND <n> <t> -> WAIT ... RESUMED     row done: wait for the button or CONTINUE
//   CONTINUE       -> (RESUMED)            same as pressing the button during a ROWEND wait
//                  -> IGNORED              outside a wait (a second click of Continue is harmless)
//   DRAWEND        -> OK                   pen up, motors off, back to the menu
//   STOP           -> STOPPED              same as DRAWEND, at any time
// Anything else    -> ERR <reason>
```

- [ ] **Step 5: Handle the commands.** In `handleCommand`, replace the final branch:
```cpp
  } else {
    Serial.println(F("ERR unknown command"));
  }
}
```
with:
```cpp
  } else if ((cmd[0] == 'M' || cmd[0] == 'D') && cmd[1] == ' ') {
    char* end;
    long x = strtol(cmd + 2, &end, 10);
    if (end == cmd + 2 || *end != ' ') {
      Serial.println(F("ERR usage: M|D x y"));
      return;
    }
    char* yText = end + 1;
    long y = strtol(yText, &end, 10);
    if (end == yText || *end) {
      Serial.println(F("ERR usage: M|D x y"));
      return;
    }
    if (y < 0) y = 0;
    if (y > Y_TRAVEL) y = Y_TRAVEL;
    startDrawMode();
    line(x, y, cmd[0] == 'D');
    Serial.println(F("OK"));

  } else if (strcmp_P(cmd, PSTR("MARK")) == 0) {
    startDrawMode();
    line(xpos, 0, false);
    line(xpos, Y_TRAVEL, true);
    plot(false);
    Serial.println(F("OK"));

  } else if (strncmp_P(cmd, PSTR("ROWEND "), 7) == 0) {
    int n = atoi(cmd + 7);
    char* sp = strchr(cmd + 7, ' ');
    int total = sp ? atoi(sp + 1) : 0;
    line(xpos, 0, false);
    releaseMotors();
    lcd.clear();
    lcd.setCursor(0, 0);
    lcd.print(F("ROW "));
    lcd.print(n);
    lcd.print('/');
    lcd.print(total);
    lcd.print(F(" DONE"));
    lcd.setCursor(0, 1);
    lcd.print(F("TEAR, PRESS BTN"));
    drawMode = true;
    rowWait = true;
    Serial.println(F("WAIT"));

  } else if (strcmp_P(cmd, PSTR("CONTINUE")) == 0) {
    if (!rowWait) {
      // A double click on the page's Continue sends a second CONTINUE while the first resume
      // is still re-homing. Not ERR: the page's move waiters treat ERR as a failure and would
      // abort the job. Nothing waits for IGNORED.
      Serial.println(F("IGNORED"));
      return;
    }
    resumeRow();

  } else if (strcmp_P(cmd, PSTR("DRAWEND")) == 0) {
    endDrawMode();
    Serial.println(F("OK"));

  } else if (strcmp_P(cmd, PSTR("STOP")) == 0) {
    endDrawMode();
    Serial.println(F("STOPPED"));

  } else {
    Serial.println(F("ERR unknown command"));
  }
}
```

`M`/`D` need `cmd[1] == ' '` so that `MARK` and `DRAWEND` don't match them.

- [ ] **Step 6: Add the helper functions.** Insert directly after the closing `}` of `printLabel(...)`:

```cpp
// Drawing mode helpers ----------------------------------------------------------
void startDrawMode() {
  if (drawMode) return;
  drawMode = true;
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print(F("    DRAWING     "));
}

// The user has torn off the strip: the fresh tape under the pen is the next row's x = 0.
void resumeRow() {
  rowWait = false;
  yStepper.step(-2250);   // re-home Y against the bottom, as printLabel does
  xpos = 0;
  ypos = 0;
  releaseMotors();
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print(F("    DRAWING     "));
  Serial.println(F("RESUMED"));
}

void endDrawMode() {
  line(xpos, 0, false);
  xpos = 0;
  ypos = 0;
  releaseMotors();
  drawMode = false;
  rowWait = false;
  currentState = MainMenu;
  prevState = Printing;   // forces the menu to redraw
}
```

- [ ] **Step 7: Compile and check the size**

```sh
"/c/Program Files/Arduino CLI/arduino-cli.exe" compile --fqbn arduino:avr:uno Label_fonts
```

Expected: success, with `Sketch uses N bytes` where N is at most about 29,500 (it was 27,628), and global variables about 800 bytes. If N is over 32,256, stop and report.

- [ ] **Step 8: Checkpoint.** Report the size numbers. Uploading happens in Task 10 with the user there.

---

### Task 10: On the label maker (with the user)

The user needs to be at the machine for this task: it uses tape and needs someone to tear off strips.

- [ ] **Step 1: Upload the firmware.** Disconnect the web page first (only one program can hold the port).

```sh
"/c/Program Files/Arduino CLI/arduino-cli.exe" board list
"/c/Program Files/Arduino CLI/arduino-cli.exe" upload --fqbn arduino:avr:uno -p COM<n> Label_fonts
```

Use the CH340 port from `board list`.

- [ ] **Step 2: Check that text labels still work.** Connect the page, print "Test" from **One label**, and check the joystick menu.

- [ ] **Step 3: Calibrate.** Drawing tab, then **Calibration**, then **Draw test box**. The user measures the box and enters height, width and roll diameter, then **Save**. The size line stops mentioning an estimated scale.

- [ ] **Step 4: Print a two-row test.** Use a simple high-contrast picture at about 3" wide with Rotate set so it needs 2 rows. Check:
  - Row 1 draws a mark at both ends, and the LCD shows `ROW 1/2 DONE` / `TEAR, PRESS BTN`.
  - The page shows the Continue box. Resume with the **joystick button**.
  - Row 2 starts at the fresh tape and ends with `DRAWEND`. The LCD returns to the menu.
  - Print again and resume row 1 with the page's **Continue** button instead.

- [ ] **Step 5: Stop, then restart from a row.** Start a print and press **Stop** partway through row 1. The pen lifts and the page says `Stopped in row 1`. Set Start at row to 2 and print: only row 2 prints.

- [ ] **Step 6: Unplug partway through.** The page shows `Stopped in row N: Disconnected` straight away, not after a two-minute timeout.

- [ ] **Step 7: Checkpoint.** Report the results, including the calibrated row height and the time estimates compared with real times. If the estimates are off by more than about 25%, adjust `PEN_SECONDS` / `COMMAND_SECONDS` in `layout.js` (the tests use the constants, so they still pass).

---

### Task 11: README

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Add to "What it adds"** after the "The joystick still works." bullet:

```markdown
- **Drawings:** drop in a picture and the Drawing tab traces its outlines (Sharp edges for graphics, or Sketch, a line-drawing model, for photos), previews them as strips of tape, and prints them a row at a time. Each row gets an alignment mark at both ends; between rows the label maker waits while you tear off the strip, then carries on when you press the joystick button or Continue. Tall pictures are turned sideways automatically so they need fewer rows.
```

- [ ] **Step 2: Extend the USB commands table.** After the `PRINT <text>` row add:

```markdown
| `M <x> <y>` / `D <x> <y>` | `OK` after moving with the pen up / drawing with it down (motor steps; y 0 is the bottom of the tape, 3220 the top) |
| `MARK` | `OK` after a full-height alignment line at the current x |
| `ROWEND <n> <total>` | `WAIT`, then `RESUMED` when the joystick button is pressed or `CONTINUE` is sent |
| `CONTINUE` | ends a `ROWEND` wait; `IGNORED` at any other time |
| `DRAWEND` | `OK`; pen up, motors off, back to the menu |
| `STOP` | `STOPPED`; the same, at any time |
```

- [ ] **Step 3: Add a "Tests" section** before "## Layout":

~~~markdown
## Tests

The drawing code that doesn't need a browser (tracing, row layout, calibration, streaming) has Node tests:

```sh
npm test
```
~~~

- [ ] **Step 4: Update "Layout"** to:

```
Label_fonts/   Arduino sketch and the generated fonts.h
docs/          the web app, served by GitHub Pages (docs/draw/ is the Drawing tab, docs/vendor/ holds OpenCV.js and ONNX Runtime, docs/models/ the Sketch model)
tests/         Node tests for docs/draw/
design/        design notes and plans
tools/         font converter
art/           title art and its HTML source
```

- [ ] **Step 5: Add to "Credits":**

```markdown
- Edge detection by [OpenCV.js](https://docs.opencv.org/4.10.0/opencv.js) 4.10.0, Apache 2.0 licensed. See `docs/vendor/LICENSE-opencv.txt`.
- The Sketch style uses the contour model from [Learning to generate line drawings that convey geometry and semantics](https://github.com/carolineec/informative-drawings) (Chan, Durand, Isola, CVPR 2022), MIT licensed (see `docs/models/LICENSE-informative-drawings.txt`). [ONNX Runtime Web](https://onnxruntime.ai/) 1.31.1 runs it, MIT licensed (see `docs/vendor/ort/`).
```

- [ ] **Step 6: Final check**

Run: `npm test`
Expected: 44 pass, 0 fail.

- [ ] **Step 7: Checkpoint.** Summarise everything that changed so the user can review and commit.
