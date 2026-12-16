# Subject only, take two: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Subject only's GrabCut with U2-Netp (an automatic guess) and SlimSAM (selection from Keep/Remove points), both running in a Web Worker.

**Architecture:** `subject-worker.js` hosts three ONNX sessions (U2-Netp, SlimSAM encoder, SlimSAM decoder) on single-threaded ONNX Runtime WASM and runs requests one at a time. `subject.js` holds pure, Node-tested helpers (model input, resampling, mask choice, tidy-up) plus a small client that talks to the worker and caches per-picture work. `drawing.js` replaces painted strokes with clicked points, starts downloads when Drawing mode first shows, and starts analysing each picture as soon as it's added.

**Tech Stack:** Plain ES modules, no build. ONNX Runtime Web (already vendored in `docs/vendor/ort/`), `node --test` for unit tests, `python tools/serve.py` for the browser check.

**Spec:** `design/2026-12-15-subject-select-design.md` (including the step-zero results: model I/O names and timings).

**Commits:** the user commits themselves. Do **not** commit, and don't add commit steps.

---

## Files

| File | Change |
|---|---|
| `docs/models/u2netp.onnx`, `slimsam-encoder.onnx`, `slimsam-decoder.onnx` | new model files |
| `docs/models/LICENSE-u2netp.txt`, `LICENSE-slimsam.txt` | new licence files |
| `docs/draw/loading.js` | `TOOL_FILES.subject` |
| `tests/loading.test.js` | expected size of `subject` |
| `docs/draw/subject.js` | GrabCut out; new pure helpers; worker client; new `findSubject` |
| `tests/subject.test.js` | rewritten for the new helpers |
| `docs/draw/subject-worker.js` | new |
| `docs/draw/drawing.js` | points instead of strokes; preload and analysis hooks |
| `docs/index.html` | button hints and labels |
| `README.md` | feature, folder and credits lines |

The app is broken between Task 2 (GrabCut removed from `subject.js`) and Task 4 (drawing.js
rewired). Do Tasks 2–4 together before trying the page.

---

### Task 1: Model files, licences and download sizes

**Files:**
- Create: `docs/models/u2netp.onnx`, `docs/models/slimsam-encoder.onnx`, `docs/models/slimsam-decoder.onnx`, `docs/models/LICENSE-u2netp.txt`, `docs/models/LICENSE-slimsam.txt`
- Modify: `docs/draw/loading.js:6-12`
- Test: `tests/loading.test.js:43`

- [ ] **Step 1: Download the models into `docs/models/`**

```bash
cd docs/models
curl -sSfLo u2netp.onnx https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx
curl -sSfLo slimsam-encoder.onnx https://huggingface.co/Xenova/slimsam-77-uniform/resolve/main/onnx/vision_encoder_quantized.onnx
curl -sSfLo slimsam-decoder.onnx https://huggingface.co/Xenova/slimsam-77-uniform/resolve/main/onnx/prompt_encoder_mask_decoder_quantized.onnx
curl -sSfLo apache-2.0.txt https://raw.githubusercontent.com/xuebinqin/U-2-Net/master/LICENSE
ls -l *.onnx
```
Expected sizes: `u2netp.onnx` 4574861, `slimsam-encoder.onnx` 8882165, `slimsam-decoder.onnx` 4903810 bytes.

- [ ] **Step 2: Write the licence files**

`LICENSE-u2netp.txt` = this header, a blank line, then the contents of `apache-2.0.txt`:
```
u2netp.onnx: U^2-Net (small), by Xuebin Qin et al., https://github.com/xuebinqin/U-2-Net
ONNX export from rembg, https://github.com/danielgatis/rembg (release v0.0.0). Apache License 2.0:
```
`LICENSE-slimsam.txt` = this header, a blank line, then the same Apache text:
```
slimsam-encoder.onnx, slimsam-decoder.onnx: SlimSAM-77 (uniform), by Zigeng Chen et al.,
https://github.com/czg1225/SlimSAM, a pruned Segment Anything (Meta AI). Quantized ONNX export
from https://huggingface.co/Xenova/slimsam-77-uniform. Apache License 2.0:
```
Then delete `apache-2.0.txt`.

- [ ] **Step 3: Update the size test so it fails**

In `tests/loading.test.js`, after line 43 (`assert.equal(toolBytes("sketch"), …)`), add:
```js
  assert.equal(toolBytes("subject"), 14848852 + 4574861 + 8882165 + 4903810);
```

- [ ] **Step 4: Run it and check that it fails**

Run: `npm test`
Expected: FAIL in "the expected download sizes match the files as committed" (`TOOL_FILES.subject` is undefined).

- [ ] **Step 5: Add `TOOL_FILES.subject`**

In `docs/draw/loading.js`, change `TOOL_FILES` to:
```js
export const TOOL_FILES = {
  sharp: [{ path: "../vendor/opencv.js", bytes: 10378211 }],
  sketch: [
    { path: "../vendor/ort/ort-wasm-simd-threaded.wasm", bytes: 14848852 },
    { path: "../models/informative-drawings-contour.onnx", bytes: 17217765 },
  ],
  // Subject only (subject-worker.js): the runtime, then U2-Netp, SlimSAM's encoder and decoder,
  // in the order the worker expects them.
  subject: [
    { path: "../vendor/ort/ort-wasm-simd-threaded.wasm", bytes: 14848852 },
    { path: "../models/u2netp.onnx", bytes: 4574861 },
    { path: "../models/slimsam-encoder.onnx", bytes: 8882165 },
    { path: "../models/slimsam-decoder.onnx", bytes: 4903810 },
  ],
};
```
Also update the comment at the top of the file: "(OpenCV.js, the Sketch model and its runtime)" becomes "(OpenCV.js, the Sketch and Subject only models and their runtime)".

- [ ] **Step 6: Run the tests and check that they pass**

Run: `npm test`
Expected: all pass. The size test falls back to `statSync` for files git doesn't have yet.

---

### Task 2: Pure helpers in `subject.js`

**Files:**
- Modify: `docs/draw/subject.js` (the whole section above `// ---- browser only`)
- Test: `tests/subject.test.js` (rewrite)

- [ ] **Step 1: Rewrite `tests/subject.test.js`**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  workSize, toPlanar, samSize, stretch, resample, pointsInCrop, samPrompt, cropInSamMask,
  iou, pickMask, pointPixels, tidyMask, subjectBounds,
} from "../docs/draw/subject.js";

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, `${a} is not ${b}`);
const bits = (rows) => Uint8Array.from(rows.join(""), Number);
const show = (mask, w) => Array.from({ length: mask.length / w }, (_, y) => [...mask.slice(y * w, y * w + w)].join(""));

test("workSize scales the long side down, never up", () => {
  assert.deepEqual(workSize(800, 400, 400), [400, 200]);
  assert.deepEqual(workSize(300, 900, 400), [133, 400]);
  assert.deepEqual(workSize(100, 50, 400), [100, 50]);
  assert.deepEqual(workSize(4000, 1, 400), [400, 1]);
});

test("toPlanar normalises RGB planes and pads with 0", () => {
  const out = toPlanar(new Uint8Array([255, 0, 128, 255]), 1, 1, 2, 1);
  assert.equal(out.length, 6);
  close(out[0], (1 - 0.485) / 0.229);
  close(out[2], (0 - 0.456) / 0.224);
  close(out[4], (128 / 255 - 0.406) / 0.225);
  assert.deepEqual([out[1], out[3], out[5]], [0, 0, 0]);
});

test("samSize gives the long side 1024", () => {
  assert.deepEqual(samSize(2000, 1000), [1024, 512]);
  assert.deepEqual(samSize(300, 900), [341, 1024]);
});

test("stretch maps the map's range to 0..1", () => {
  assert.deepEqual([...stretch(new Float32Array([2, 4, 6]))], [0, 0.5, 1]);
  assert.deepEqual([...stretch(new Float32Array([3, 3]))], [0, 0]);
});

test("resample scales a map up and thresholds it", () => {
  const m = new Float32Array([0, 1, 0, 1]);   // 2 x 2, left 0, right 1
  assert.deepEqual([...resample(m, 2, 2, { x: 0, y: 0, w: 2, h: 2 }, 4, 1, 0.5)], [0, 0, 1, 1]);
});

test("resample reads only the part of the map in rect", () => {
  const m = new Float32Array([0, 0, 1, 1]);   // 4 x 1
  assert.deepEqual([...resample(m, 4, 1, { x: 2, y: 0, w: 2, h: 1 }, 2, 1, 0.5)], [1, 1]);
  assert.deepEqual([...resample(m, 4, 1, { x: 0, y: 0, w: 2, h: 1 }, 2, 1, 0.5)], [0, 0]);
});

test("pointsInCrop keeps the points inside the crop box, edges included", () => {
  const crop = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
  const pts = [{ kind: "keep", u: 0.5, v: 0.5 }, { kind: "keep", u: 0.1, v: 0.5 }, { kind: "remove", u: 0.75, v: 0.75 }];
  assert.deepEqual(pointsInCrop(pts, crop), [pts[0], pts[2]]);
});

test("samPrompt puts points in SlimSAM's frame, keep 1 and remove 0", () => {
  const p = samPrompt([{ kind: "keep", u: 0.5, v: 0.25 }, { kind: "remove", u: 1, v: 0 }], 1024, 512);
  assert.deepEqual([...p.coords], [512, 128, 1024, 0]);
  assert.deepEqual(p.labels, [1, 0]);
});

test("cropInSamMask finds the crop box in the 256-pixel masks", () => {
  assert.deepEqual(cropInSamMask({ x: 0.5, y: 0, w: 0.5, h: 1 }, 1024, 512), { x: 128, y: 0, w: 128, h: 128 });
});

test("iou is overlap over union, 0 for two empty masks", () => {
  close(iou(bits(["1100"]), bits(["0110"])), 1 / 3);
  assert.equal(iou(bits(["00"]), bits(["00"])), 0);
});

test("pickMask takes the candidate closest to the guess", () => {
  const cands = [bits(["1000"]), bits(["1100"]), bits(["1111"])];
  assert.equal(pickMask(cands, [0.9, 0.5, 0.7], bits(["1100"])), 1);
});

test("with no guess, pickMask takes SlimSAM's best-rated candidate", () => {
  const cands = [bits(["1000"]), bits(["1100"]), bits(["1111"])];
  assert.equal(pickMask(cands, [0.5, 0.9, 0.7], bits(["0000"])), 1);
});

test("pointPixels finds each point's pixel in the crop's mask", () => {
  const crop = { x: 0.5, y: 0, w: 0.5, h: 1 };
  assert.deepEqual([...pointPixels([{ u: 0.75, v: 0.75 }, { u: 1, v: 1 }], crop, 4, 2)], [6, 7]);
});

test("tidyMask drops small islands", () => {
  const w = 8, m = bits(["00000000", "01110000", "01110010", "01110000"]);
  assert.deepEqual(show(tidyMask(m, w, 4, 3), w), ["00000000", "01110000", "01110000", "01110000"]);
});

test("tidyMask fills small holes", () => {
  const w = 5, m = bits(["11111", "11011", "11111"]);
  assert.deepEqual(show(tidyMask(m, w, 3, 2), w), ["11111", "11111", "11111"]);
});

test("an island or hole with a point in it is the user's choice and stays", () => {
  const w = 10, m = bits(["1111100000", "1101100010", "1111100000"]);
  const marked = new Set([1 * w + 2, 1 * w + 8]);
  assert.deepEqual(show(tidyMask(m, w, 3, 2, marked), w), ["1111100000", "1101100010", "1111100000"]);
});

test("tidyMask leaves its input alone", () => {
  const m = bits(["010"]);
  tidyMask(m, 3, 1, 2);
  assert.deepEqual([...m], [0, 1, 0]);
});

test("subjectBounds boxes the subject with a margin, inside the picture", () => {
  const w = 10, h = 10, mask = new Uint8Array(w * h);
  mask[3 * w + 4] = 1; mask[6 * w + 7] = 1;
  assert.deepEqual(subjectBounds(mask, w, h, 0), { x: 4, y: 3, w: 4, h: 4 });
  assert.deepEqual(subjectBounds(mask, w, h, 0.1), { x: 3, y: 2, w: 6, h: 6 });
  assert.deepEqual(subjectBounds(mask, w, h, 0.5), { x: 0, y: 0, w: 10, h: 10 });
  assert.equal(subjectBounds(new Uint8Array(4), 2, 2), null);
});
```

- [ ] **Step 2: Run them and check that they fail**

Run: `npm test`
Expected: FAIL. `subject.test.js` can't import `toPlanar` and the other new names.

- [ ] **Step 3: Replace the top of `docs/draw/subject.js`**

Replace everything from line 1 down to (not including) `// ---- browser only` with the following. This removes the `trace.js` import, the GrabCut constants, `initialLabels`, `applyMarks`, `subjectMask`, `marksFromPixels` and `MARK_COLOR`, and keeps `workSize` and `subjectBounds` unchanged:

```js
// "Subject only": cut the subject out of the picture, so the background isn't traced.
// Two small models do it, in a worker (subject-worker.js): U2-Netp guesses the subject with no
// help, and SlimSAM selects it from the user's points (keep: this is the subject; remove: this
// isn't). SlimSAM looks at the whole picture once (about 7 s), then answers each set of points
// in a fraction of a second, so moving the crop never makes it look again. With points, of
// SlimSAM's three candidate masks the one closest to U2-Netp's guess is used.
// The cut-out has a transparent background, which every tracer already draws against white.
// The helpers at the top are pure and tested in Node.

export const MASK_SIDE = 512;   // the mask's long side; cutOut scales it up smoothly
export const SPECK = 0.002;     // islands under this fraction of the mask are tidied away
export const U2_SIDE = 320;     // U2-Netp's input and output size
export const SAM_SIDE = 1024;   // SlimSAM's input size; its masks cover the same frame...
export const SAM_MASK = 256;    // ...at this size
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];   // both models' (ImageNet)

// w x h scaled so the long side is at most max, at least 1 x 1.
export function workSize(w, h, max = MASK_SIDE) {
  const k = Math.min(1, max / Math.max(w, h));
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

// RGBA bytes (w x h) -> the models' input: planar R, G, B, normalised with ImageNet's mean and
// std, in a padW x padH frame whose extra right and bottom is 0 (SlimSAM's padding).
export function toPlanar(rgba, w, h, padW = w, padH = h) {
  const n = padW * padH, out = new Float32Array(3 * n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, o = y * padW + x;
      for (let c = 0; c < 3; c++) out[c * n + o] = (rgba[4 * i + c] / 255 - MEAN[c]) / STD[c];
    }
  }
  return out;
}

// The size SlimSAM sees a w x h picture at: the long side SAM_SIDE, top-left of its frame.
export function samSize(w, h) {
  const k = SAM_SIDE / Math.max(w, h);
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

// U2-Netp's map stretched to fill 0..1, as rembg does. A flat map comes out all 0.
export function stretch(values) {
  let lo = Infinity, hi = -Infinity;
  for (const v of values) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const span = hi - lo;
  return values.map((v) => (span > 0 ? (v - lo) / span : 0));
}

// The part `rect` of a vw x vh map (in its pixels, fractions allowed) scaled to W x H,
// bilinear, then 1 where the value is above `cut`.
export function resample(values, vw, vh, rect, W, H, cut) {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const fy = Math.min(vh - 1, Math.max(0, rect.y + ((y + 0.5) * rect.h) / H - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(vh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = Math.min(vw - 1, Math.max(0, rect.x + ((x + 0.5) * rect.w) / W - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(vw - 1, x0 + 1), tx = fx - x0;
      const top = values[y0 * vw + x0] * (1 - tx) + values[y0 * vw + x1] * tx;
      const bottom = values[y1 * vw + x0] * (1 - tx) + values[y1 * vw + x1] * tx;
      out[y * W + x] = top * (1 - ty) + bottom * ty > cut ? 1 : 0;
    }
  }
  return out;
}

// Points ({ kind, u, v }, u and v in fractions of the source picture) inside the crop box.
export function pointsInCrop(points, crop) {
  return points.filter((p) => p.u >= crop.x && p.u <= crop.x + crop.w && p.v >= crop.y && p.v <= crop.y + crop.h);
}

// Points -> SlimSAM's prompt: x, y pairs in its frame (the picture at rw x rh), 1 keep, 0 remove.
export function samPrompt(points, rw, rh) {
  return {
    coords: Float32Array.from(points.flatMap((p) => [p.u * rw, p.v * rh])),
    labels: points.map((p) => (p.kind === "keep" ? 1 : 0)),
  };
}

// Where the crop box lies in SlimSAM's SAM_MASK x SAM_MASK masks, in their pixels.
export function cropInSamMask(crop, rw, rh) {
  const k = SAM_MASK / SAM_SIDE;
  return { x: crop.x * rw * k, y: crop.y * rh * k, w: crop.w * rw * k, h: crop.h * rh * k };
}

// Overlap over union of two masks the same size; 0 when both are empty.
export function iou(a, b) {
  let both = 0, either = 0;
  for (let i = 0; i < a.length; i++) { both += a[i] & b[i]; either += a[i] | b[i]; }
  return either ? both / either : 0;
}

// Which of SlimSAM's candidate masks to use: the one closest to U2-Netp's guess, or, if the
// guess is empty, the one SlimSAM rates best.
export function pickMask(candidates, scores, guess) {
  const noGuess = !guess.some((v) => v);
  const score = (j) => (noGuess ? scores[j] : iou(candidates[j], guess));
  let best = 0;
  for (let j = 1; j < candidates.length; j++) if (score(j) > score(best)) best = j;
  return best;
}

// The pixels of a w x h mask of the crop box that the points fall on.
export function pointPixels(points, crop, w, h) {
  return new Set(points.map((p) => {
    const x = Math.min(w - 1, Math.floor(((p.u - crop.x) / crop.w) * w));
    const y = Math.min(h - 1, Math.floor(((p.v - crop.y) / crop.h) * h));
    return y * w + x;
  }));
}

// The mask tidied: islands of subject smaller than minPx are dropped and holes in it smaller
// than minPx are filled, unless a point is in them (the `marked` pixels): then they're the
// user's choice and stay. Returns a new mask.
export function tidyMask(mask, w, h, minPx = Math.round(SPECK * w * h), marked = new Set()) {
  const out = Uint8Array.from(mask);
  const seen = new Uint8Array(w * h), stack = new Int32Array(w * h), part = [];
  for (let start = 0; start < out.length; start++) {
    if (seen[start]) continue;
    const value = out[start];
    let hasPoint = false, top = 0;
    part.length = 0;
    stack[top++] = start;
    seen[start] = 1;
    while (top) {
      const i = stack[--top], x = i % w;
      part.push(i);
      if (marked.has(i)) hasPoint = true;
      const near = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w];
      for (const j of near) {
        if (j >= 0 && j < out.length && !seen[j] && out[j] === value) { seen[j] = 1; stack[top++] = j; }
      }
    }
    if (part.length < minPx && !hasPoint) for (const i of part) out[i] = 1 - value;
  }
  return out;
}

// The box round the subject (mask 1s), grown by margin of the picture's longer side on each
// side and kept inside the picture: { x, y, w, h } in mask pixels, or null if there is none.
export function subjectBounds(mask, w, h, margin = 0.02) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  const m = Math.round(margin * Math.max(w, h));
  x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m);
  x1 = Math.min(w - 1, x1 + m); y1 = Math.min(h - 1, y1 + m);
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
```

In the browser-only section, delete `const ITERATIONS = 5;` and the whole old `findSubject`. Task 3 replaces it. Keep `maskCanvas` and `cutOut` as they are.

- [ ] **Step 4: Run the tests and check that they pass**

Run: `npm test`
Expected: all pass.

---

### Task 3: The worker and its client

**Files:**
- Create: `docs/draw/subject-worker.js`
- Modify: `docs/draw/subject.js` (browser-only section, above `maskCanvas`)

No unit tests here: these are browser-only (Worker, canvas). Task 6 checks them in the browser.

- [ ] **Step 1: Write `docs/draw/subject-worker.js`**

```js
// Runs Subject only's models off the main thread (module worker, see subject.js): U2-Netp,
// which guesses the subject, and SlimSAM (encoder + decoder), which selects it from points.
// ONNX Runtime Web, WebAssembly, single-threaded like sketch-worker.js. Requests run one at a
// time, in the order they arrive, so the page decides what goes first.
import * as ort from "../vendor/ort/ort.wasm.bundle.min.mjs";
import { fetchTool } from "./loading.js";

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL("../vendor/ort/", import.meta.url).href;

let sessions = null;   // Promise of { u2, encoder, decoder }
let picture = null;    // { pid, embedding: Promise of the encoder's outputs }

// Downloaded here, not by ONNX Runtime, so the page can show progress (see sketch-worker.js).
async function createSessions() {
  const [wasm, u2, encoder, decoder] = await fetchTool("subject", import.meta.url, (s) => self.postMessage({ status: s }));
  self.postMessage({ status: { stage: "start" } });
  ort.env.wasm.wasmBinary = wasm;
  const make = (bytes) => ort.InferenceSession.create(new Uint8Array(bytes), { executionProviders: ["wasm"] });
  return { u2: await make(u2), encoder: await make(encoder), decoder: await make(decoder) };
}
function getSessions() {
  if (!sessions) {
    const p = createSessions();
    sessions = p;
    p.catch(() => { if (sessions === p) sessions = null; });   // the next request tries again
  }
  return sessions;
}

const handlers = {
  // { type: "load" }: download and start the models.
  async load() {
    await getSessions();
    return {};
  },
  // { type: "picture", pid, input }: SlimSAM looks at the whole picture (input: planar,
  // 3 x 1024 x 1024). Kept for this pid's "select" requests.
  async picture({ pid, input }) {
    const s = await getSessions();
    const embedding = s.encoder.run({ pixel_values: new ort.Tensor("float32", input, [1, 3, 1024, 1024]) });
    picture = { pid, embedding };
    embedding.catch(() => { if (picture?.pid === pid) picture = null; });
    await embedding;
    return {};
  },
  // { type: "guess", input }: U2-Netp's guess (input: planar, 3 x 320 x 320).
  // Out: { prob } 320 x 320, not yet stretched.
  async guess({ input }) {
    const s = await getSessions();
    const out = await s.u2.run({ [s.u2.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, 320, 320]) });
    return { prob: out[s.u2.outputNames[0]].data };
  },
  // { type: "select", pid, coords, labels }: SlimSAM's masks for the points.
  // Out: { masks } 3 x 256 x 256 logits (subject above 0), { scores } its 3 ratings.
  async select({ pid, coords, labels }) {
    const s = await getSessions();
    if (picture?.pid !== pid) throw new Error("SlimSAM hasn't looked at this picture");
    const e = await picture.embedding, n = labels.length;
    const out = await s.decoder.run({
      input_points: new ort.Tensor("float32", coords, [1, 1, n, 2]),
      input_labels: new ort.Tensor("int64", BigInt64Array.from(labels, BigInt), [1, 1, n]),
      image_embeddings: e.image_embeddings,
      image_positional_embeddings: e.image_positional_embeddings,
    });
    return { masks: out.pred_masks.data, scores: out.iou_scores.data };
  },
};

// Messages in: { id, type, ... } as above. Out: { status } while loading, then { id, ...result }
// or { id, error }.
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      self.postMessage({ id: data.id, ...(await handlers[data.type](data)) });
    } catch (e) {
      self.postMessage({ id: data.id, error: e.message || String(e) });
    }
  });
};
```

- [ ] **Step 2: Add the client and the new `findSubject` to `subject.js`**

Put this in the browser-only section, after the `// ---- browser only` line and before `maskCanvas`:

```js
// How long the worker may go quiet. Download progress counts as news (see sketch.js).
const MODEL_TIMEOUT_MS = 120000;
let worker = null, nextId = 0, nextPid = 0;
const pending = new Map();   // id -> { resolve, reject, timer }
let onStatus = null;         // the latest findSubject caller's status callback
let analysed = null;         // { source, pid, rw, rh, ready, done }: SlimSAM's current picture
let guesses = new WeakMap(); // cropped picture -> Promise of U2-Netp's stretched map
const quietTimer = () => setTimeout(() => resetWorker("the subject finder took too long"), MODEL_TIMEOUT_MS);

// Fails everything in flight and throws the worker away, so the next request starts afresh.
function resetWorker(message) {
  worker?.terminate();
  worker = null;
  analysed = null;
  guesses = new WeakMap();
  for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error(message)); }
  pending.clear();
}

function ask(message, transfer = []) {
  if (!worker) {
    worker = new Worker(new URL("./subject-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      if (data.status) {
        for (const p of pending.values()) { clearTimeout(p.timer); p.timer = quietTimer(); }
        onStatus?.(data.status);
        return;
      }
      const p = pending.get(data.id);
      if (!p) return;
      pending.delete(data.id);
      clearTimeout(p.timer);
      if (data.error) p.reject(new Error(data.error)); else p.resolve(data);
    };
    worker.onerror = (e) => resetWorker(e.message || "the subject finder failed");
  }
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject, timer: quietTimer() });
    worker.postMessage({ ...message, id }, transfer);
  });
}

// The picture drawn at w x h over white, as model input in a padW x padH frame.
function modelInput(picture, w, h, padW = w, padH = h) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);
  g.imageSmoothingQuality = "high";
  g.drawImage(picture, 0, 0, w, h);
  return toPlanar(g.getImageData(0, 0, w, h).data, w, h, padW, padH);
}

// Starts downloading and starting the models, so Subject only is ready when it's wanted.
export const preloadSubject = () => ask({ type: "load" });

// SlimSAM looks at the whole source picture, once per picture. Reads the picture at once.
export function analyseSubject(source) {
  if (analysed?.source === source) return analysed.done;
  const [rw, rh] = samSize(source.width, source.height);
  const input = modelInput(source, rw, rh, SAM_SIDE, SAM_SIDE);
  const a = { source, pid: ++nextPid, rw, rh, ready: false };
  a.done = ask({ type: "picture", pid: a.pid, input }, [input.buffer]).then(() => { a.ready = true; });
  a.done.catch(() => { if (analysed === a) analysed = null; });
  analysed = a;
  return a.done;
}

// U2-Netp's guess for a cropped picture (320 x 320, 0..1), once per cropped picture.
// Reads the picture at once.
export function guessSubject(cropped) {
  if (!guesses.has(cropped)) {
    const input = modelInput(cropped, U2_SIDE, U2_SIDE);
    const p = ask({ type: "guess", input }, [input.buffer]).then((d) => stretch(d.prob));
    p.catch(() => guesses.delete(cropped));
    guesses.set(cropped, p);
  }
  return guesses.get(cropped);
}

// Finds the subject in `cropped`, cut from `source` with crop box `crop`, given the user's
// points (source fractions). Resolves { w, h, mask } at workSize, 1 for subject. status hears
// { stage: "download", loaded, total }, { stage: "start" }, { stage: "wait" } while SlimSAM is
// still looking at the picture, and { stage: "trace" } while a model runs.
export async function findSubject(source, cropped, crop, points, status) {
  onStatus = status;
  const inside = pointsInCrop(points, crop);
  const [w, h] = workSize(cropped.width, cropped.height);
  // Both read their pictures before anything awaits: drawing.js may close them later.
  const guessing = guessSubject(cropped);
  if (inside.length) analyseSubject(source);
  const full = { x: 0, y: 0, w: U2_SIDE, h: U2_SIDE };
  const guess = resample(await guessing, U2_SIDE, U2_SIDE, full, w, h, 0.5);
  let mask = guess;
  if (inside.length) {
    const a = analysed;
    if (!a) throw new Error("SlimSAM couldn't look at the picture");
    if (!a.ready) status?.({ stage: "wait" });
    await a.done;
    status?.({ stage: "trace" });
    const { coords, labels } = samPrompt(inside, a.rw, a.rh);
    const { masks, scores } = await ask({ type: "select", pid: a.pid, coords, labels });
    const rect = cropInSamMask(crop, a.rw, a.rh), n = SAM_MASK * SAM_MASK;
    const candidates = [0, 1, 2].map((j) => resample(masks.subarray(j * n, (j + 1) * n), SAM_MASK, SAM_MASK, rect, w, h, 0));
    mask = candidates[pickMask(candidates, scores, guess)];
  }
  return { w, h, mask: tidyMask(mask, w, h, undefined, pointPixels(inside, crop, w, h)) };
}
```

- [ ] **Step 3: Check that the module still loads in Node**

Run: `npm test`
Expected: all pass. The tests import `subject.js`, so a syntax error here would fail them.

---

### Task 4: Points, preloading and analysis in `drawing.js`

**Files:**
- Modify: `docs/draw/drawing.js` (lines 11, 48–51, 103, 153–278, 361, 396–414, 1086–1088, `loadPicture`)

- [ ] **Step 1: Import**

Line 11 becomes:
```js
import { findSubject, cutOut, maskCanvas, preloadSubject, analyseSubject, guessSubject } from "./subject.js";
```

- [ ] **Step 2: State**

Replace the comment and declaration at lines 48–51 with:
```js
// Subject only (subject.js). points are the user's clicks, { kind: "keep" | "remove", u, v },
// in fractions of source, so they survive a new crop. mask is the last subject found, for the
// thumbnail, with the crop box it was found in.
let subject = { on: false, mode: "crop", points: [], mask: null, maskAt: null };
```
In `loadPicture`, the reset line becomes:
```js
  subject = { on: false, mode: "crop", points: [], mask: null, maskAt: null };
```
Also in `loadPicture`, after `await applyCrop();   // the whole picture, for now`, add:
```js
  prepareSubject();
```

- [ ] **Step 3: Replace the subject section**

Replace everything from `// ---- subject only` down to the end of `bindSubject()` (the stroke-painting code, `marksDrawer`, `strokeMark` and `BRUSH_PX` all go) with:

```js
// ------------------------------------------------------------------ subject only
// The models run each time the cropped picture, the points or the toggle change. Points are
// clicked on the thumbnail in Keep or Remove mode; the crop box steps aside meanwhile.
// They download the first time Drawing mode shows, and each picture is looked at as soon as
// it's added there, so Subject only is usually ready by the time it's ticked.
let subjectRun = 0, subjectsRunning = 0, subjectPreloaded = false;

function prepareSubject() {
  if ($("drawing").hidden) return;
  if (!subjectPreloaded) {
    subjectPreloaded = true;
    preloadSubject().catch((e) => { subjectPreloaded = false; lm.log("! subject finder: " + (e.message || e)); });
  }
  // U2-Netp first: the worker runs requests in order, and SlimSAM's look takes several seconds.
  if (cropped) guessSubject(cropped).catch(() => {});
  if (source) analyseSubject(source).catch(() => {});
}

async function updatePicture() {
  const base = cropped, at = croppedAt;
  if (!base) return;
  const run = ++subjectRun;
  if (!subject.on) {
    subjectStatus("");
    usePicture(base);
    drawThumb();
    return;
  }
  subjectsRunning++;
  subjectStatus("Finding the subject…");
  try {
    const found = await findSubject(source, base, at, subject.points, (st) => { if (run === subjectRun) subjectLoading(st); });
    if (run !== subjectRun || base !== cropped) return;
    const cut = await cutOut(base, found);
    if (run !== subjectRun || base !== cropped || printing) { cut.close(); return; }
    subject.mask = found;
    subject.maskAt = at;
    subject.maskView = null;
    const kept = found.mask.reduce((a, v) => a + v, 0) / found.mask.length;
    subjectStatus(kept < 0.01 ? "Found almost nothing: click the subject in Keep mode." : "");
    usePicture(cut);
    drawThumb();
  } catch (e) {
    if (run !== subjectRun) return;
    subjectStatus("Couldn't find the subject: " + (e.message || e));
    lm.log("! subject: " + (e.message || e));
  } finally {
    subjectsRunning--;
    closeRetiredPictures();
  }
}

function subjectStatus(text) { $("subjectStatus").textContent = text; }
function subjectLoading(st) {
  if (st.stage === "download") subjectStatus(`Downloading the subject finder · ${fmtMB(st.loaded)} of ${fmtMB(st.total)} MB`);
  else if (st.stage === "start") subjectStatus("Starting the subject finder");
  else if (st.stage === "wait") subjectStatus("Getting ready to select…");
  else subjectStatus("Finding the subject…");
}

function showSubject() {
  $("subjectBox").hidden = !source;
  $("subjectOn").checked = subject.on;
  $("subjectTools").hidden = !subject.on;
  $("markSeg").querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.value === subject.mode)));
  $("crop").classList.toggle("paint", subject.on && subject.mode !== "crop");
  $("markUndo").disabled = printing || !subject.points.length;
  $("markClear").disabled = printing || !subject.points.length;
  if (!subject.on) subjectStatus("");
}

function bindSubject() {
  $("subjectOn").addEventListener("change", () => {
    if (printing) return;
    subject.on = $("subjectOn").checked;
    if (!subject.on) subject.mode = "crop";
    showSubject();
    updatePicture();
  });
  $("markSeg").querySelectorAll("button").forEach((b) => {
    b.onclick = () => { subject.mode = b.dataset.value; showSubject(); };
  });
  const pointsChanged = () => { showSubject(); drawThumb(); updatePicture(); };
  $("markUndo").onclick = () => { if (!printing) { subject.points.pop(); pointsChanged(); } };
  $("markClear").onclick = () => { if (!printing) { subject.points = []; pointsChanged(); } };

  // A click in Keep or Remove mode adds a point there.
  $("crop").addEventListener("pointerdown", (e) => {
    if (!subject.on || subject.mode === "crop" || printing || !source || e.button !== 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();   // not a crop drag
    const r = $("dropThumb").getBoundingClientRect();
    const u = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const v = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    subject.points.push({ kind: subject.mode, u, v });
    pointsChanged();
  }, true);
}
```

- [ ] **Step 4: Draw points on the thumbnail**

Line 361 becomes:
```js
const THUMB_KEEP = "#7fdbca", THUMB_REMOVE = "#ef5350";   // points on the thumbnail
const POINT_PX = 5;   // a point's radius on screen
```
In `drawThumb`, replace the block from `// The marks: keep in the pen's colour, remove in red` to the final `ctx.globalAlpha = 1;` with:
```js
  // The points: keep in the pen's colour, remove in red, ringed in white to show on any photo
  for (const p of subject.points) {
    ctx.beginPath();
    ctx.arc(p.u * cw, p.v * ch, POINT_PX * dpr, 0, 2 * Math.PI);
    ctx.fillStyle = p.kind === "keep" ? THUMB_KEEP : THUMB_REMOVE;
    ctx.fill();
    ctx.lineWidth = 1.5 * dpr;
    ctx.strokeStyle = "#fff";
    ctx.stroke();
  }
```

- [ ] **Step 5: Start loading when Drawing mode shows**

Change lines 1086–1088 to:
```js
bindSubject();
window.addEventListener("labelmaker:state", updateDrawButtons);
window.addEventListener("labelmaker:tab", () => { drawPreview(); drawThumb(); prepareSubject(); });
prepareSubject();   // the page may open in Drawing mode
```

- [ ] **Step 6: Check for leftovers**

Run: `grep -n "marks\|MARK_COLOR\|strokeMark\|marksDrawer\|BRUSH_PX\|subject.drawing" docs/draw/drawing.js`
Expected: no output.

Run: `npm test`
Expected: all pass.

---

### Task 5: Wording in `index.html` and `README.md`

**Files:**
- Modify: `docs/index.html:883, 1570-1580`
- Modify: `README.md:30, 116, 128`

- [ ] **Step 1: `index.html`**

- Line 883: `/* Painting keep / remove marks: the crop box steps aside */` becomes `/* Clicking keep / remove points: the crop box steps aside */`
- `aria-label="Dragging on the picture"` becomes `aria-label="Clicking on the picture"`
- `title="Paint over parts to keep"` becomes `title="Click the parts to keep"`
- `title="Paint over parts to leave out"` becomes `title="Click the parts to leave out"`
- `>Clear marks</button>` becomes `>Clear points</button>`

Then run `grep -n -i "paint over\|marks" docs/index.html` and fix any remaining user-facing text about painting marks.

- [ ] **Step 2: `README.md`**

- At the end of line 30 (the "Picture to line art" bullet), add: ` *Subject only* cuts the background away: [U2-Netp](https://github.com/xuebinqin/U-2-Net) guesses the subject, and [SlimSAM](https://github.com/czg1225/SlimSAM) selects it from clicks (about 33 MB, downloaded when Drawing mode first opens).`
- Line 116: if there's a `docs/models/` line next to it, add "U2-Netp and SlimSAM (Subject only)" to it. If there isn't, add `docs/models/   ONNX models: Sketch, and Subject only's U2-Netp and SlimSAM` below line 116, aligned to match.
- After the OpenCV credit on line 128, add:
```
- [U²-Net](https://github.com/xuebinqin/U-2-Net) (U2-Netp, ONNX export from [rembg](https://github.com/danielgatis/rembg)), Apache 2.0. See `docs/models/LICENSE-u2netp.txt`.
- [SlimSAM](https://github.com/czg1225/SlimSAM) (SlimSAM-77, [Xenova's quantized ONNX export](https://huggingface.co/Xenova/slimsam-77-uniform)), Apache 2.0. See `docs/models/LICENSE-slimsam.txt`.
```

---

### Task 6: Browser check

- [ ] **Step 1: Serve**

Run: `python tools/serve.py` (in the background) and open `http://localhost:8765` in Chrome.

- [ ] **Step 2: Loading**

- Open in Label mode, then reload. The network panel should show no `.onnx` requests.
- Switch to Drawing. `u2netp.onnx`, `slimsam-encoder.onnx` and `slimsam-decoder.onnx` should start downloading. The console should show no errors.

- [ ] **Step 3: Automatic guess**

Add a photo with a clear subject (e.g. OpenCV's `messi5.jpg` or `butterfly.jpg`, saved in the scratchpad's `photos/` folder). Tick Subject only. The thumbnail should dim the background, and the preview should trace only the subject. Changing the crop should redo the guess within about 2 s.

- [ ] **Step 4: Points**

- Choose Keep and click a part the guess missed. A teal dot should appear and the mask should grow to include that part.
- Choose Remove and click a background part that was kept. A red dot should appear and that part should be dimmed.
- Undo and Clear points should go back step by step, and with no points left the mask should be the guess again.
- Add a picture and click Keep straight away. The status should say "Getting ready to select…", then update by itself.

- [ ] **Step 5: Failure**

In DevTools, block the URL `*slimsam-encoder.onnx`, reload, open Drawing, add a picture, tick Subject only and click a Keep point. The status should say "Couldn't find the subject: …" and the page should keep working. Unblock it, untick and tick again: it should load.

- [ ] **Step 6: Report**

Tell the user what was checked and what was seen, including anything that didn't behave as written here.
