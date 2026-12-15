import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BGD, FGD, PR_BGD, PR_FGD, workSize, initialLabels, applyMarks, subjectMask, marksFromPixels, subjectBounds,
} from "../docs/draw/subject.js";

test("workSize scales the long side down, never up", () => {
  assert.deepEqual(workSize(800, 400, 400), [400, 200]);
  assert.deepEqual(workSize(300, 900, 400), [133, 400]);
  assert.deepEqual(workSize(100, 50, 400), [100, 50]);
  assert.deepEqual(workSize(4000, 1, 400), [400, 1]);
});

test("the first guess is background round the edge, probably subject inside", () => {
  const l = initialLabels(10, 10, 0.2);   // a 2-pixel band
  assert.equal(l[0], BGD);
  assert.equal(l[1 * 10 + 5], BGD);
  assert.equal(l[2 * 10 + 2], PR_FGD);
  assert.equal(l[7 * 10 + 7], PR_FGD);
  assert.equal(l[8 * 10 + 5], BGD);
  assert.equal(l.filter((v) => v === PR_FGD).length, 36);
});

test("the band is at least a pixel", () => {
  const l = initialLabels(5, 5, 0.01);
  assert.equal(l[0], BGD);
  assert.equal(l[2 * 5 + 2], PR_FGD);
});

test("marks make sure labels: keep is subject, remove is background", () => {
  const l = applyMarks(new Uint8Array([PR_BGD, PR_FGD, PR_FGD, PR_BGD]), new Uint8Array([1, 2, 0, 0]));
  assert.deepEqual([...l], [FGD, BGD, PR_FGD, PR_BGD]);
});

// Labels from a picture of characters: S sure subject, s probable subject, B sure background,
// anything else probable background.
function grid(rows) {
  const w = rows[0].length, h = rows.length, labels = new Uint8Array(w * h);
  rows.forEach((r, y) => [...r].forEach((c, x) => {
    labels[y * w + x] = c === "S" ? FGD : c === "s" ? PR_FGD : c === "B" ? BGD : PR_BGD;
  }));
  return { w, h, labels };
}
const show = (mask, w) => Array.from({ length: mask.length / w }, (_, y) => [...mask.slice(y * w, y * w + w)].join(""));

test("subjectMask keeps the subject and drops small islands", () => {
  const { w, h, labels } = grid([
    "........",
    ".sss....",
    ".sss..s.",
    ".sss....",
  ]);
  assert.deepEqual(show(subjectMask(labels, w, h, 3), w), ["00000000", "01110000", "01110000", "01110000"]);
});

test("subjectMask fills small holes in the subject", () => {
  const { w, h, labels } = grid([
    "sssss",
    "ss.ss",
    "sssss",
  ]);
  assert.deepEqual(show(subjectMask(labels, w, h, 2), w), ["11111", "11111", "11111"]);
});

test("a marked island or hole is the user's choice and stays", () => {
  const { w, h, labels } = grid([
    "sssss.....",
    "ssBss...S.",
    "sssss.....",
  ]);
  assert.deepEqual(show(subjectMask(labels, w, h, 2), w), ["1111100000", "1101100010", "1111100000"]);
});

test("marksFromPixels reads keep (red) and remove (green) strokes", () => {
  const px = new Uint8Array([
    255, 0, 0, 255,   // keep
    0, 255, 0, 255,   // remove
    255, 0, 0, 40,    // too faint: an antialiased edge
    0, 0, 0, 0,       // nothing
  ]);
  assert.deepEqual([...marksFromPixels(px, 4)], [1, 2, 0, 0]);
});

test("subjectBounds boxes the subject with a margin, inside the picture", () => {
  const w = 10, h = 10, mask = new Uint8Array(w * h);
  mask[3 * w + 4] = 1; mask[6 * w + 7] = 1;
  assert.deepEqual(subjectBounds(mask, w, h, 0), { x: 4, y: 3, w: 4, h: 4 });
  assert.deepEqual(subjectBounds(mask, w, h, 0.1), { x: 3, y: 2, w: 6, h: 6 });
  assert.deepEqual(subjectBounds(mask, w, h, 0.5), { x: 0, y: 0, w: 10, h: 10 });
  assert.equal(subjectBounds(new Uint8Array(4), 2, 2), null);
});
