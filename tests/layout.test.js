import { test } from "node:test";
import assert from "node:assert/strict";
import {
  rowCount, rotateQuarter, clipToBand, orderStrokes, orderDots, toSteps, rowCommands, estimateSeconds, buildJob, moveSeconds, fitToRows,
  Y_DRAW, DOT_MS, ROW_MARGIN_IN, X_SPS, Y_SPS, PEN_SECONDS, COMMAND_SECONDS, MAX_WIDTH_IN, MAX_OVERLAP,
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
    [ROW_MARGIN_IN * 1000, Y_DRAW],
    [(1 + ROW_MARGIN_IN) * 1000, 0],
  ]);
});

test("rowCommands draws a mark at both ends and waits between rows", () => {
  const { commands, strokeStarts } = rowCommands([[[100, 200], [300, 400], [300, 500]]], 1000, 0, 2);
  assert.deepEqual(commands, ["M 0 0", "MARK", "M 100 200", "D 300 400", "D 300 500", "M 1000 0", "MARK", "ROWEND 1 2"]);
  assert.deepEqual(strokeStarts, [2]);
  assert.equal(rowCommands([], 1000, 1, 2).commands.at(-1), "DRAWEND");
});

test("a one-row drawing has no alignment marks but still runs to the strip's end", () => {
  const { commands, strokeStarts, tailStart } = rowCommands([[[100, 200], [300, 400]]], 1000, 0, 1);
  assert.deepEqual(commands, ["M 0 0", "M 100 200", "D 300 400", "M 1000 0", "DRAWEND"]);
  assert.deepEqual(strokeStarts, [1]);
  assert.equal(tailStart, 3);
  assert.equal(rowCommands([[[1, 2], [3, 4]]], 1000, 0, 2).tailStart, 4);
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
  assert.ok(close(estimateSeconds(["MARK"]), Y_DRAW / Y_SPS + 2 * PEN_SECONDS + COMMAND_SECONDS));
});

test("buildJob: a wide picture stays unrotated and is cut into rows", () => {
  // 100 x 50 px picture, long side 1", so 0.5" tall: two 0.25" rows. One stroke across row 1's middle.
  const job = buildJob([[[0, 12.5], [100, 12.5]]], 100, 50,
    { longSideIn: 1, rotate: "auto", overlap: 0, rowHeightIn: 0.25, xStepsPerInch: 1000 });
  assert.equal(job.rotated, false);
  assert.equal(job.widthIn, 1);
  assert.equal(job.heightIn, 0.5);
  assert.equal(job.rows.length, 2);
  assert.equal(job.rowEndX, 1500);
  assert.deepEqual(job.rows[0].commands, ["M 0 0", "MARK", "M 250 2000", "D 1250 2000", "M 1500 0", "MARK", "ROWEND 1 2"]);
  assert.deepEqual(job.rows[1].commands, ["M 0 0", "MARK", "M 1500 0", "MARK", "DRAWEND"]);
  assert.equal(job.strokeCount, 1);
});

test("buildJob: rotated strokes come out turned a quarter clockwise", () => {
  // 50 x 200 px, long side 2": turned, the 2" side runs along the tape and it is 0.5" tall, one
  // row. A vertical stroke down the picture's left edge becomes a horizontal stroke along the top.
  const job = buildJob([[[0, 0], [0, 200]]], 50, 200,
    { longSideIn: 2, rotate: "auto", overlap: 0, rowHeightIn: 0.5, xStepsPerInch: 1000 });
  assert.equal(job.rotated, true);
  assert.deepEqual(job.rows[0].stepStrokes, [[[250, Y_DRAW], [2250, Y_DRAW]]]);
});

test("buildJob: overlap makes the rows step down by less than a row", () => {
  const job = buildJob([], 100, 50, { longSideIn: 1, rotate: "off", overlap: 0.2, rowHeightIn: 0.25, xStepsPerInch: 1000 });
  assert.deepEqual(job.rows.map((r) => r.top), [0, 0.2, 0.4]);   // 0.5" tall
  assert.ok(close(job.overlapIn, 0.05));   // the band each strip repeats from the one above
  const one = buildJob([], 100, 10, { longSideIn: 1, rotate: "off", overlap: 0.2, rowHeightIn: 0.25, xStepsPerInch: 1000 });
  assert.equal(one.rows.length, 1);
  assert.equal(one.overlapIn, 0);           // nothing to overlap
});

test("buildJob: the long side sets the size, whichever way the picture lies", () => {
  const s = { longSideIn: 4, rotate: "auto", overlap: 0, rowHeightIn: 0.5, xStepsPerInch: 1000 };
  const wide = buildJob([], 100, 50, s);
  assert.equal(wide.rotated, false);
  assert.equal(wide.widthIn, 4);
  assert.equal(wide.heightIn, 2);
  assert.equal(wide.rowEndX, Math.round((4 + 2 * ROW_MARGIN_IN) * 1000));
  // A tall picture left upright puts its short side along the tape.
  const tall = buildJob([], 50, 200, { ...s, rotate: "off" });
  assert.equal(tall.rotated, false);
  assert.equal(tall.widthIn, 1);
  assert.equal(tall.heightIn, 4);
  assert.equal(tall.rowEndX, Math.round((1 + 2 * ROW_MARGIN_IN) * 1000));
});

test("buildJob clamps the long side and overlap and rejects an empty picture", () => {
  const job = buildJob([], 100, 10, { longSideIn: 99, rotate: "off", overlap: 5, rowHeightIn: 0.5, xStepsPerInch: 1000 });
  assert.equal(job.widthIn, MAX_WIDTH_IN);
  assert.ok(Math.abs(job.heightIn - 0.7) < 1e-9);
  assert.equal(job.rows.length, 2);   // 0.7" tall with 30% overlap: rows at 0 and 0.35
  assert.ok(MAX_OVERLAP < 1);
  const turned = buildJob([], 10, 100, { longSideIn: 99, rotate: "90", overlap: 0, rowHeightIn: 0.5, xStepsPerInch: 1000 });
  assert.equal(turned.widthIn, MAX_WIDTH_IN);
  assert.throws(() => buildJob([], 0, 10, { longSideIn: 1, rotate: "off", overlap: 0, rowHeightIn: 0.5, xStepsPerInch: 1000 }));
  assert.throws(() => buildJob([], 10, 10, { longSideIn: 1, rotate: "off", overlap: NaN, rowHeightIn: 0.5, xStepsPerInch: 1000 }), /overlap/);
  assert.throws(() => buildJob([], 10, 10, { longSideIn: "2", rotate: "off", overlap: 0, rowHeightIn: 0.5, xStepsPerInch: 1000 }), /longSideIn/);
});

test("buildJob: a tall picture is turned when that needs fewer rows", () => {
  const s = { longSideIn: 2, rotate: "auto", overlap: 0, rowHeightIn: 0.5, xStepsPerInch: 1000 };
  const job = buildJob([], 50, 200, s);
  assert.equal(job.rotated, true);
  assert.equal(job.rows.length, 1);          // 2" along the tape x 0.5"
  assert.equal(job.rowsUnrotated, 4);        // 0.5" along the tape x 2"
  assert.equal(buildJob([], 50, 200, { ...s, rotate: "off" }).rows.length, 4);
});

test("buildJob: a square picture stays upright (a tie in rows is not turned)", () => {
  const job = buildJob([], 100, 100, { longSideIn: 2, rotate: "auto", overlap: 0, rowHeightIn: 0.5, xStepsPerInch: 1000 });
  assert.equal(job.rotated, false);
  assert.equal(job.rowsRotated, job.rowsUnrotated);
});

// ------------------------------------------------------------------ vertical position
// A 100 x 60 px picture 1" wide is 0.6" tall: two 0.5" rows (span 1"), 0.4" of blank tape to share.
const tallish = (vAlign, extra = {}) => buildJob([[[50, 0], [50, 60]]], 100, 60,
  { longSideIn: 1, rotate: "off", overlap: 0, rowHeightIn: 0.5, xStepsPerInch: 1000, vAlign, ...extra });
const near = (a, b) => a.length === b.length && a.every((s, i) => s.length === b[i].length
  && s.every((p, j) => Math.abs(p[0] - b[i][j][0]) < 1e-9 && Math.abs(p[1] - b[i][j][1]) < 1e-9));

test("buildJob centres the drawing in its rows by default", () => {
  for (const job of [tallish(0), tallish(undefined)]) {
    assert.equal(job.rows.length, 2);
    assert.ok(Math.abs(job.offsetIn - 0.2) < 1e-9);
    // The vertical line runs 0.2" to 0.8": its middle, 0.5", is the middle of the two rows.
    assert.ok(near(job.rows[0].strokes, [[[0.5, 0.2], [0.5, 0.5]]]));
    assert.ok(near(job.rows[1].strokes, [[[0.5, 0.5], [0.5, 0.8]]]));
  }
});

test("buildJob vAlign -1 pins the drawing to the top, as before", () => {
  const job = tallish(-1);
  assert.equal(job.offsetIn, 0);
  assert.ok(near(job.rows[0].strokes, [[[0.5, 0], [0.5, 0.5]]]));
  assert.ok(near(job.rows[1].strokes, [[[0.5, 0.5], [0.5, 0.6]]]));
  // The exact commands the pinned-top layout produced before vAlign existed.
  const old = buildJob([[[50, 0], [50, 60]], [[0, 30], [100, 45]]], 100, 60,
    { longSideIn: 1, rotate: "off", overlap: 0.1, rowHeightIn: 0.5, xStepsPerInch: 1000, vAlign: -1 });
  assert.deepEqual(old.rows.map((r) => r.commands), [
    ["M 0 0", "MARK", "M 750 4000", "D 750 0", "M 1250 400", "D 250 1600", "M 1500 0", "MARK", "ROWEND 1 2"],
    ["M 0 0", "MARK", "M 750 4000", "D 750 2800", "M 1500 0", "MARK", "DRAWEND"],
  ]);
});

test("buildJob vAlign +1 pins the drawing to the bottom", () => {
  const job = tallish(1);
  assert.ok(Math.abs(job.offsetIn - 0.4) < 1e-9);
  assert.ok(near(job.rows[0].strokes, [[[0.5, 0.4], [0.5, 0.5]]]));
  assert.ok(near(job.rows[1].strokes, [[[0.5, 0.5], [0.5, 1]]]));
});

test("vAlign never changes the number of rows", () => {
  for (const longSideIn of [0.5, 0.9, 1.3, 2.2, 4, 7]) {
    for (const overlap of [0, 0.15, 0.3]) {
      const rows = [-1, -0.3, 0, 0.6, 1].map((vAlign) =>
        buildJob([[[0, 0], [100, 60]]], 100, 60, { longSideIn, rotate: "auto", overlap, rowHeightIn: 0.5, xStepsPerInch: 1000, vAlign }).rows.length);
      assert.ok(rows.every((n) => n === rows[0]), `${longSideIn}" overlap ${overlap}: ${rows}`);
    }
  }
});

test("buildJob clamps vAlign to -1..1 and rejects a non-number", () => {
  assert.deepEqual(tallish(5).rows.map((r) => r.commands), tallish(1).rows.map((r) => r.commands));
  assert.deepEqual(tallish(-7).rows.map((r) => r.commands), tallish(-1).rows.map((r) => r.commands));
  assert.throws(() => tallish(NaN), /vAlign/);
  assert.throws(() => tallish(Infinity), /vAlign/);
  assert.throws(() => tallish("0"), /vAlign/);
});

// ------------------------------------------------------------------ fit to rows
const base = { overlap: 0, rowHeightIn: 0.5, xStepsPerInch: 1000 };
const span = (n, s) => (n - 1) * s.rowHeightIn * (1 - s.overlap) + s.rowHeightIn;
const jobAt = (w, h, s, fit) => buildJob([], w, h, { ...s, longSideIn: fit.longSideIn });

test("fitToRows gives exactly n rows at the largest size, wide and tall, rotate auto and off", () => {
  const cases = [
    [300, 100, "auto"], [300, 100, "off"], [100, 300, "auto"], [100, 260, "off"], [200, 150, "auto"], [150, 200, "90"],
  ];
  for (const overlap of [0, 0.2]) {
    for (const [w, h, rotate] of cases) {
      const s = { ...base, overlap, rotate };
      for (const n of [1, 2, 3]) {
        const fit = fitToRows(n, w, h, s);
        const label = `${w}x${h} ${rotate} overlap ${overlap} n=${n}`;
        if (!fit) { assert.ok(buildJob([], w, h, { ...s, longSideIn: 0.5 }).rows.length > n, label); continue; }
        const job = jobAt(w, h, s, fit);
        assert.equal(job.rows.length, n, label);
        assert.equal(fit.rows, n, label);
        assert.equal(job.rotated, fit.rotated, label);
        assert.ok(job.heightIn <= span(n, s), label);
        assert.ok(fit.longSideIn >= 0.5 && fit.longSideIn <= MAX_WIDTH_IN, label);
        // Largest: 1% bigger needs another row (unless it is already the 7" limit).
        if (fit.longSideIn < MAX_WIDTH_IN) {
          assert.ok(buildJob([], w, h, { ...s, longSideIn: fit.longSideIn * 1.01 }).rows.length > n, label);
        }
      }
    }
  }
});

test("fitToRows: concrete sizes for a 3:1 picture", () => {
  const s = { ...base, rotate: "auto" };
  assert.ok(Math.abs(fitToRows(1, 300, 100, s).longSideIn - 1.5) < 0.01);
  assert.ok(Math.abs(fitToRows(2, 300, 100, s).longSideIn - 3) < 0.01);
  assert.ok(Math.abs(fitToRows(3, 300, 100, s).longSideIn - 4.5) < 0.01);
  // Tall and auto: turned on its side, same sizes.
  const tall = fitToRows(2, 100, 300, s);
  assert.equal(tall.rotated, true);
  assert.ok(Math.abs(tall.longSideIn - 3) < 0.01);
});

test("fitToRows keeps the user's rotate setting", () => {
  // Upright, a 1:3 picture's 3 units run across the rows: 2 rows is 1" tall, so the long side is ~1".
  const off = fitToRows(2, 100, 300, { ...base, rotate: "off" });
  assert.equal(off.rotated, false);
  assert.ok(Math.abs(off.longSideIn - 1) < 0.01);
  const turned = fitToRows(2, 300, 100, { ...base, rotate: "90" });
  assert.equal(turned.rotated, true);
  assert.ok(Math.abs(turned.longSideIn - 1) < 0.01);
});

test("fitToRows never goes past MAX_WIDTH_IN along the tape", () => {
  // 20:1: one row could hold a 10" drawing, but a row is at most 7" long.
  const s = { ...base, rotate: "auto" };
  const one = fitToRows(1, 1000, 50, s);
  assert.equal(one.longSideIn, MAX_WIDTH_IN);
  assert.equal(one.rows, 1);
  // Two rows can't be filled: the largest size (7") still needs only one.
  const two = fitToRows(2, 1000, 50, s);
  assert.equal(two.longSideIn, MAX_WIDTH_IN);
  assert.equal(two.rows, 1);
  assert.ok(jobAt(1000, 50, s, two).widthIn <= MAX_WIDTH_IN);
});

test("fitToRows returns null when even the smallest size needs more rows", () => {
  // Upright, a tall picture's long side runs across the rows: at the 0.5" smallest size it
  // needs two 0.4" rows, and three 0.2" rows.
  assert.equal(fitToRows(1, 100, 300, { ...base, rowHeightIn: 0.4, rotate: "off" }), null);
  assert.equal(fitToRows(1, 100, 300, { ...base, rowHeightIn: 0.4, rotate: "auto" }).rotated, true);
  assert.equal(fitToRows(1, 100, 500, { ...base, rowHeightIn: 0.2, rotate: "off" }), null);
  assert.equal(fitToRows(0, 100, 100, { ...base, rotate: "auto" }), null);
});

test("fitToRows agrees with buildJob's auto rotation across many shapes", () => {
  for (const [w, h] of [[100, 100], [100, 95], [95, 100], [100, 70], [70, 100], [100, 40], [40, 100], [100, 13], [13, 100]]) {
    for (const overlap of [0, 0.1, 0.3]) {
      for (const n of [1, 2, 3, 4]) {
        const s = { ...base, overlap, rowHeightIn: 0.45, rotate: "auto" };
        const fit = fitToRows(n, w, h, s), label = `${w}x${h} overlap ${overlap} n=${n}`;
        if (!fit) continue;
        const job = jobAt(w, h, s, fit);
        assert.equal(job.rows.length, fit.rows, label);
        assert.equal(job.rotated, fit.rotated, label);
        assert.ok(fit.rows <= n, label);
        if (fit.rows < n) assert.equal(fit.longSideIn, MAX_WIDTH_IN, label);
      }
    }
  }
});

// ------------------------------------------------------------------ shading dots
test("rowCommands presses a dot for a one-point stroke", () => {
  const { commands, strokeStarts } = rowCommands([[[100, 200], [300, 400]], [[500, 600]]], 1000, 0, 1, 90);
  assert.deepEqual(commands, ["M 0 0", "M 100 200", "D 300 400", "P 500 600 90", "M 1000 0", "DRAWEND"]);
  assert.deepEqual(strokeStarts, [1, 3]);
  assert.equal(rowCommands([[[5, 6]]], 1000, 0, 1).commands[1], `P 5 6 ${DOT_MS}`);
});

test("estimateSeconds counts a dot as a pen-up move, two pen changes and the press", () => {
  assert.ok(close(estimateSeconds(["P 1000 0 80"]), 1000 / X_SPS + 2 * PEN_SECONDS + 0.08 + COMMAND_SECONDS));
  // The pen is up again after a dot: a following move has no pen change.
  assert.ok(close(estimateSeconds(["P 0 0 80", "M 0 0"]), 2 * PEN_SECONDS + 0.08 + 2 * COMMAND_SECONDS));
});

test("orderDots sweeps back and forth instead of jumping back to the start of each line", () => {
  const grid = [];
  for (const y of [0, 10, 20]) for (const x of [0, 10, 20]) grid.push([x, y]);
  const order = orderDots(grid, [0, 0]);
  assert.equal(order.length, 9);
  // Every step moves to a neighbouring dot: no long jumps.
  for (let i = 1; i < order.length; i++) {
    const d = Math.abs(order[i][0] - order[i - 1][0]) + Math.abs(order[i][1] - order[i - 1][1]);
    assert.equal(d, 10, `step ${i}: ${order[i - 1]} -> ${order[i]}`);
  }
});

test("orderDots sweeps along the axis that takes less time", () => {
  // Far apart in X, close in Y: sweeping columns (along Y) and stepping in X is quicker.
  const dots = [[0, 0], [0, 10], [5000, 0], [5000, 10]];
  const order = orderDots(dots, [0, 0]);
  assert.deepEqual(order, [[0, 0], [0, 10], [5000, 10], [5000, 0]]);
});

const dotSettings = { longSideIn: 1, rotate: "off", overlap: 0, rowHeightIn: 0.25, xStepsPerInch: 1000, dotMs: 70 };

test("buildJob: dots go to the row they fall in, after its lines, as presses", () => {
  // 100 x 50 px, 1" wide, two 0.25" rows. One dot in each row.
  const job = buildJob([[[0, 12.5], [100, 12.5]]], 100, 50, dotSettings, [[50, 12.5], [50, 37.5]]);
  assert.deepEqual(job.rows[0].commands, ["M 0 0", "MARK", "M 250 2000", "D 1250 2000", "P 750 2000 70", "M 1500 0", "MARK", "ROWEND 1 2"]);
  assert.deepEqual(job.rows[1].commands, ["M 0 0", "MARK", "P 750 2000 70", "M 1500 0", "MARK", "DRAWEND"]);
  assert.equal(job.strokeCount, 1);
  assert.equal(job.dotCount, 2);
  assert.ok(near(job.rows[0].strokes.slice(1), [[[0.5, 0.125]]]));   // the preview's dot, in inches
});

test("buildJob: dots are turned with the picture", () => {
  // 50 x 200 px turned: the picture's top-left corner lands at the top-right of the strip.
  const job = buildJob([], 50, 200, { ...dotSettings, longSideIn: 2, rotate: "90", rowHeightIn: 0.5 }, [[0, 0]]);
  assert.deepEqual(job.rows[0].stepStrokes, [[[2250, Y_DRAW]]]);
});

test("buildJob: a dot in the band the next strip covers is left to that strip", () => {
  // Rows 0.25" tall stepping by 0.2": row 1 covers row 0's bottom 0.05". A dot at 0.22" is in both.
  const s = { ...dotSettings, overlap: 0.2, vAlign: -1 };
  const job = buildJob([], 100, 50, s, [[50, 22]]);
  assert.equal(job.rows[0].commands.filter((c) => c.startsWith("P")).length, 0);
  assert.equal(job.rows[1].commands.filter((c) => c.startsWith("P")).length, 1);
  assert.equal(job.dotCount, 1);
});

test("buildJob: dots that land on the same motor step are pressed once", () => {
  const job = buildJob([], 100, 50, dotSettings, [[50, 12.5], [50.0001, 12.5]]);
  assert.equal(job.dotCount, 1);
});

test("buildJob passes the pen tip through for the preview", () => {
  assert.equal(buildJob([], 100, 50, { ...dotSettings, penIn: 0.02 }).penIn, 0.02);
});
