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
