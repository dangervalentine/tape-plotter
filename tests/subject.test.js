import { test } from "node:test";
import assert from "node:assert/strict";
import {
  workSize, toPlanar, samSize, stretch, resample, pointsInCrop, samPrompt, cropInSamMask,
  iou, pickMask, pointPixels, tidyMask, subjectBounds, withAnchor,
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
  assert.equal(pickMask(cands, [0.9, 0.5, 0.7], bits(["1100"]), new Map()), 1);
});

test("with no guess, pickMask takes SlimSAM's best-rated candidate", () => {
  const cands = [bits(["1000"]), bits(["1100"]), bits(["1111"])];
  assert.equal(pickMask(cands, [0.5, 0.9, 0.7], bits(["0000"]), new Map()), 1);
});

test("pickMask follows the points before the guess", () => {
  // Only candidate 2 covers the keep point at pixel 3, though it doesn't touch the guess
  const cands = [bits(["1100"]), bits(["1000"]), bits(["0001"])];
  assert.equal(pickMask(cands, [0.9, 0.9, 0.1], bits(["1100"]), new Map([[3, 1]])), 2);
});

test("a remove point rules out the candidate closest to the guess", () => {
  const cands = [bits(["1100"]), bits(["1000"]), bits(["1111"])];
  assert.equal(pickMask(cands, [0.9, 0.5, 0.7], bits(["1100"]), new Map([[1, 0]])), 1);
});

test("when no tied candidate overlaps the guess, pickMask goes by SlimSAM's scores", () => {
  const cands = [bits(["0010"]), bits(["0011"]), bits(["0001"])];
  assert.equal(pickMask(cands, [0.2, 0.5, 0.9], bits(["1000"]), new Map([[3, 1]])), 2);
});

test("withAnchor adds a keep point at the middle of the guess when there is no keep point", () => {
  const crop = { x: 0.5, y: 0, w: 0.5, h: 1 };
  const guess = bits(["0000", "0110", "0110", "0000"]);   // 4 x 4, centre between pixels 1 and 2
  const remove = { kind: "remove", u: 0.6, v: 0.1 };
  const out = withAnchor([remove], guess, 4, 4, crop);
  assert.equal(out.length, 2);
  assert.equal(out[1], remove);
  assert.equal(out[0].kind, "keep");
  close(out[0].u, 0.5 + (1.5 / 4) * 0.5);   // pixel (1, 1)'s centre, in source fractions
  close(out[0].v, 1.5 / 4);
});

test("withAnchor's point is on the guess even when its centre isn't", () => {
  const guess = bits(["1001"]);   // a ring-like guess: the centre pixel is off it
  const [p] = withAnchor([], guess, 4, 1, { x: 0, y: 0, w: 1, h: 1 });
  assert.ok(p.u === 0.125 || p.u === 0.875, String(p.u));
});

test("withAnchor leaves the points alone if there's a keep point or no guess", () => {
  const keep = [{ kind: "keep", u: 0.5, v: 0.5 }];
  assert.equal(withAnchor(keep, bits(["11"]), 2, 1, { x: 0, y: 0, w: 1, h: 1 }), keep);
  const remove = [{ kind: "remove", u: 0.5, v: 0.5 }];
  assert.equal(withAnchor(remove, bits(["00"]), 2, 1, { x: 0, y: 0, w: 1, h: 1 }), remove);
});

test("pointPixels finds each point's pixel in the crop's mask, 1 keep and 0 remove", () => {
  const crop = { x: 0.5, y: 0, w: 0.5, h: 1 };
  const pts = [{ kind: "keep", u: 0.75, v: 0.75 }, { kind: "remove", u: 1, v: 1 }];
  assert.deepEqual([...pointPixels(pts, crop, 4, 2)], [[6, 1], [7, 0]]);
});

test("pointPixels: a later point on the same pixel wins", () => {
  const crop = { x: 0, y: 0, w: 1, h: 1 };
  const pts = [{ kind: "keep", u: 0.1, v: 0.1 }, { kind: "remove", u: 0.2, v: 0.2 }];
  assert.deepEqual([...pointPixels(pts, crop, 2, 2)], [[0, 0]]);
});

test("tidyMask drops small islands", () => {
  const w = 8, m = bits(["00000000", "01110000", "01110010", "01110000"]);
  assert.deepEqual(show(tidyMask(m, w, 4, 3), w), ["00000000", "01110000", "01110000", "01110000"]);
});

test("tidyMask fills small holes", () => {
  const w = 5, m = bits(["11111", "11011", "11111"]);
  assert.deepEqual(show(tidyMask(m, w, 3, 2), w), ["11111", "11111", "11111"]);
});

test("a keep point keeps an island and a remove point keeps a hole", () => {
  const w = 10, m = bits(["1111100000", "1101100010", "1111100000"]);
  const marked = new Map([[1 * w + 2, 0], [1 * w + 8, 1]]);
  assert.deepEqual(show(tidyMask(m, w, 3, 2, marked), w), ["1111100000", "1101100010", "1111100000"]);
});

test("a remove point on a small island doesn't keep it", () => {
  const w = 5, m = bits(["00000", "00010", "00000"]);
  assert.deepEqual(show(tidyMask(m, w, 3, 2, new Map([[1 * w + 3, 0]])), w), ["00000", "00000", "00000"]);
});

test("a keep point in a small hole doesn't keep the hole", () => {
  const w = 5, m = bits(["11111", "11011", "11111"]);
  assert.deepEqual(show(tidyMask(m, w, 3, 2, new Map([[1 * w + 2, 1]])), w), ["11111", "11111", "11111"]);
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
