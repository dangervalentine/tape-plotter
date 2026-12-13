import { test } from "node:test";
import assert from "node:assert/strict";
import { otsu, classify, inkMask, toGray } from "../docs/draw/lineart.js";
import { maskToStrokes } from "../docs/draw/strokes.js";

// A w x h grey picture: paper everywhere, with ink where ink(x, y) says.
function picture(w, h, ink, inkLevel = 20, paper = 245) {
  const g = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) g[y * w + x] = ink(x, y) ? inkLevel : paper;
  return g;
}

test("toGray weights the channels like the eye", () => {
  assert.deepEqual([...toGray(new Uint8Array([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255]), 3)], [255, 0, 76]);
});

test("otsu splits ink from paper", () => {
  const t = otsu(picture(50, 50, (x) => x < 5));
  assert.ok(t >= 20 && t < 245, `threshold ${t}`);
});

test("a pen line is traced once, down its middle", () => {
  // A horizontal line 5 px thick: edges would give two lines, the ink gives one.
  const w = 80, h = 40, grey = picture(w, h, (x, y) => x >= 10 && x < 70 && y >= 18 && y < 23);
  const { lineArt, threshold } = classify(grey);
  assert.equal(lineArt, true);
  const strokes = maskToStrokes({ w, h, data: inkMask(grey, threshold) }, { minLength: 8, epsilon: 1 });
  assert.equal(strokes.length, 1);
  for (const [, y] of strokes[0]) assert.ok(Math.abs(y - 20) <= 1, `y ${y} is off the centre line`);
});

test("photos and heavy shading are not line art", () => {
  const w = 60, h = 60;
  // A smooth gradient: no paper, no ink.
  const gradient = new Uint8Array(w * h).map((_, i) => Math.round((i % w) * 255 / (w - 1)));
  assert.equal(classify(gradient).lineArt, false);
  // Half the picture dark: a silhouette or a photo, not lines.
  assert.equal(classify(picture(w, h, (x) => x < 30)).lineArt, false);
  // Grey lines on grey paper: too little contrast to trust.
  assert.equal(classify(picture(w, h, (x) => x % 10 === 0, 110, 180)).lineArt, false);
  // Blank paper.
  assert.equal(classify(picture(w, h, () => false)).lineArt, false);
});
