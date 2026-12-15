import { test } from "node:test";
import assert from "node:assert/strict";
import { FULL, isFull, dragCrop, cropPixels } from "../docs/draw/crop.js";

const close = (a, b) => Object.keys(b).forEach((k) => assert.ok(Math.abs(a[k] - b[k]) < 1e-9, `${k}: ${a[k]} vs ${b[k]}`));

test("dragging an edge moves only that side", () => {
  close(dragCrop(FULL, "w", 0.2, 0.3), { x: 0.2, y: 0, w: 0.8, h: 1 });
  close(dragCrop(FULL, "s", 0.5, -0.25), { x: 0, y: 0, w: 1, h: 0.75 });
});

test("a corner moves both its sides", () => {
  close(dragCrop(FULL, "ne", -0.1, 0.2), { x: 0, y: 0.2, w: 0.9, h: 0.8 });
});

test("the box stays inside the picture", () => {
  close(dragCrop({ x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, "nw", -1, -1), { x: 0, y: 0, w: 0.6, h: 0.6 });
  close(dragCrop({ x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, "se", 2, 2), { x: 0.1, y: 0.1, w: 0.9, h: 0.9 });
});

test("a side pushed past the other stops at the smallest size, it doesn't flip", () => {
  close(dragCrop(FULL, "e", -5, 0, 0.1, 0.1), { x: 0, y: 0, w: 0.1, h: 1 });
  close(dragCrop(FULL, "n", 0, 5, 0.1, 0.1), { x: 0, y: 0.9, w: 1, h: 0.1 });
});

test("moving slides the box without resizing it, up to the picture's edge", () => {
  close(dragCrop({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, "move", 0.1, -0.5), { x: 0.3, y: 0, w: 0.5, h: 0.5 });
  close(dragCrop({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, "move", 1, 1), { x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
});

test("isFull spots the uncropped picture", () => {
  assert.ok(isFull(FULL));
  assert.ok(!isFull({ x: 0, y: 0, w: 0.99, h: 1 }));
});

test("cropPixels gives whole pixels inside the picture", () => {
  assert.deepEqual(cropPixels(FULL, 640, 480), { sx: 0, sy: 0, sw: 640, sh: 480 });
  assert.deepEqual(cropPixels({ x: 0.25, y: 0.5, w: 0.5, h: 0.5 }, 100, 10), { sx: 25, sy: 5, sw: 50, sh: 5 });
  assert.deepEqual(cropPixels({ x: 0.999, y: 0.999, w: 0.0001, h: 0.0001 }, 10, 10), { sx: 9, sy: 9, sw: 1, sh: 1 });
});
