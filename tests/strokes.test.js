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
