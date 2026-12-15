import { test } from "node:test";
import assert from "node:assert/strict";
import { dotPitchIn, cellGrid, toneGrid, dither, imageDots, toneBands, inkLines, PAPER, INK, DOT_SPACING } from "../docs/draw/stipple.js";

const flat = (w, h, v) => ({ w, h, gray: new Uint8Array(w * h).fill(v) });
const count = (cells) => cells.reduce((a, v) => a + v, 0);

test("dotPitchIn: dots sit about one pen tip apart", () => {
  assert.ok(Math.abs(dotPitchIn(0.5) - (0.5 / 25.4) * DOT_SPACING) < 1e-12);
  assert.ok(dotPitchIn(1) > dotPitchIn(0.3));   // a thicker pen, fewer and wider-spaced dots
});

test("cellGrid fits whole cells of one pitch across the long side", () => {
  // 2" long side at 0.1" pitch: 20 cells along a 200 px side, 10 cells along a 100 px side.
  assert.deepEqual(cellGrid(200, 100, 2, 0.1), { cols: 20, rows: 10, cellPx: 10 });
  assert.deepEqual(cellGrid(100, 200, 2, 0.1), { cols: 10, rows: 20, cellPx: 10 });
  assert.equal(cellGrid(10, 10, 0.01, 1).cols, 1);   // never fewer than one cell
});

test("toneGrid averages the darkness inside each cell", () => {
  // 4 x 2 px: the left half black, the right half white; 2 x 1 cells.
  const tone = { w: 4, h: 2, gray: Uint8Array.from([0, 0, 255, 255, 0, 0, 255, 255]) };
  assert.deepEqual([...toneGrid(tone, 2, 1)], [1, 0]);
  // More cells than pixels: each cell takes the pixel under its centre.
  assert.deepEqual([...toneGrid(tone, 8, 2)].slice(0, 8), [1, 1, 1, 1, 0, 0, 0, 0]);
});

test("dither: black is solid, white is empty, grey is in between", () => {
  const n = 40 * 40;
  assert.equal(count(dither(new Float32Array(n).fill(1), 40, 40)), n);
  assert.equal(count(dither(new Float32Array(n).fill(0), 40, 40)), 0);
  const half = count(dither(new Float32Array(n).fill(0.5), 40, 40));
  assert.ok(Math.abs(half - n / 2) < n * 0.02, `${half} dots for 50% grey`);
  const quarter = count(dither(new Float32Array(n).fill(0.25), 40, 40));
  assert.ok(Math.abs(quarter - n / 4) < n * 0.02, `${quarter} dots for 25% grey`);
});

test("dither spreads a flat grey evenly: no row is much darker than another", () => {
  const cells = dither(new Float32Array(50 * 50).fill(0.3), 50, 50);
  for (let y = 1; y < 50; y++) {   // the first row settles the error, so skip it
    const row = count(cells.slice(y * 50, y * 50 + 50));
    assert.ok(row >= 10 && row <= 20, `row ${y}: ${row}`);
  }
});

test("imageDots: no shading, no dots; paper-light tones get none", () => {
  const opts = { longSideIn: 1, penMm: 0.5, shading: 100 };
  assert.deepEqual(imageDots(flat(100, 100, 0), { ...opts, shading: 0 }), []);
  assert.deepEqual(imageDots(flat(100, 100, 255), opts), []);
  const light = Math.round(255 * (1 - PAPER * 0.9));   // just lighter than paper
  assert.deepEqual(imageDots(flat(100, 100, light), opts), []);
});

test("imageDots: full shading of black fills every cell, at cell centres in picture pixels", () => {
  // 1" at 0.1" pitch on a 100 x 50 px picture: 10 x 5 cells of 10 px.
  const dots = imageDots(flat(100, 50, 0), { longSideIn: 1, pitchIn: 0.1, shading: 100 });
  assert.equal(dots.length, 50);
  assert.deepEqual(dots[0], [5, 5]);
  assert.ok(dots.every(([x, y]) => (x - 5) % 10 === 0 && (y - 5) % 10 === 0));
});

test("imageDots: less shading, fewer dots; a thicker pen, fewer dots", () => {
  const grey = flat(200, 200, 100), base = { longSideIn: 2 };
  const full = imageDots(grey, { ...base, penMm: 0.5, shading: 100 }).length;
  const half = imageDots(grey, { ...base, penMm: 0.5, shading: 50 }).length;
  const thick = imageDots(grey, { ...base, penMm: 1, shading: 100 }).length;
  assert.ok(half < full * 0.6 && half > full * 0.4, `${half} of ${full}`);
  assert.ok(thick < full / 3, `${thick} with a 1 mm tip, ${full} with 0.5 mm`);
});

const bands = (values, tones) => [...toneBands(Float32Array.from(values), tones)].map((v) => +v.toFixed(6));

test("toneBands: paper is bare and ink is solid, whatever the bands", () => {
  assert.deepEqual(bands([0, PAPER, 0.95, 1], 4), [0, 0, 1, 1]);
});

test("toneBands spreads the picture's own tones from bare to solid", () => {
  // Three fills: lightest bare, middle half, darkest solid.
  assert.deepEqual(bands([0.3, 0.3, 0.45, 0.45, 0.6, 0.6], 3), [0, 0, 0.5, 0.5, 1, 1]);
});

test("toneBands: fills only a little apart still get clearly different densities", () => {
  assert.deepEqual(bands([0.40, 0.40, 0.43, 0.43, 0.46, 0.46], 3), [0, 0, 0.5, 0.5, 1, 1]);
});

test("toneBands: fewer distinct tones than asked for still span bare to solid", () => {
  assert.deepEqual(bands([0.3, 0.3, 0.6, 0.6], 4), [0, 0, 1, 1]);
});

test("toneBands: two tones splits the in-between tones into bare and solid", () => {
  assert.deepEqual(bands([0.3, 0.33, 0.62, 0.65], 2), [0, 0, 1, 1]);
});

test("toneBands: in-between tones that barely differ keep their own darkness", () => {
  assert.deepEqual(bands([0.5, 0.5, 0.505], 4), [0.5, 0.5, 0.505]);
  assert.ok(INK > 0.5 && PAPER < 0.5);
});

test("imageDots: each band prints as its own even density", () => {
  // White, three close greys and black, in five vertical bands of 40 px.
  const w = 200, h = 100, gray = new Uint8Array(w * h), levels = [255, 150, 140, 130, 0];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) gray[y * w + x] = levels[Math.floor(x / 40)];
  const dots = imageDots({ w, h, gray }, { longSideIn: 2, pitchIn: 0.02, shading: 100, tones: 3 });
  // 100 x 50 cells of 2 px: each band is 20 columns.
  const share = (b) => dots.filter(([x]) => x >= b * 40 && x < b * 40 + 40).length / (20 * 50);
  const got = [0, 1, 2, 3, 4].map(share);
  // Black is solid, less the thin rim where it meets grey (inkLines takes that for a line).
  assert.ok(got[0] === 0 && got[4] > 0.85, `${got}`);
  assert.ok(got[1] < 0.05 && Math.abs(got[2] - 0.5) < 0.05 && got[3] > 0.95, `${got}`);
});

test("inkLines marks thin near-black lines but not the inside of a big dark area", () => {
  // 60 x 30: a 3 px black line at x 5..7, a 30 px black block at x 25..54.
  const w = 60, h = 30, dark = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x >= 5 && x < 8) || (x >= 25 && x < 55)) dark[y * w + x] = 1;
  const m = inkLines(dark, w, h, 3);
  const at = (x, y) => m[y * w + x];
  for (const x of [5, 6, 7]) assert.equal(at(x, 15), 1, `line x ${x}`);
  assert.equal(at(25, 15), 1);   // the block's edge
  assert.equal(at(40, 15), 0);   // its middle
  assert.equal(at(15, 15), 0);   // not ink at all
});

test("imageDots leaves black outlines to the pen lines but fills a big black area", () => {
  // White picture with a 4 px black outline ring and, apart from it, a 60 px black square.
  const w = 200, h = 100, gray = new Uint8Array(w * h).fill(255);
  for (let y = 10; y < 90; y++) for (let x = 10; x < 90; x++) {
    if (x < 14 || x >= 86 || y < 14 || y >= 86) gray[y * w + x] = 0;
  }
  for (let y = 20; y < 80; y++) for (let x = 120; x < 180; x++) gray[y * w + x] = 0;
  const dots = imageDots({ w, h, gray }, { longSideIn: 2, pitchIn: 0.02, shading: 100, tones: 4 });
  assert.equal(dots.filter(([x]) => x < 100).length, 0, "no dots on the outline");
  assert.ok(dots.some(([x, y]) => Math.abs(x - 150) < 5 && Math.abs(y - 50) < 5), "the square's middle is dotted");
});
