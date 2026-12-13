import { test } from "node:test";
import assert from "node:assert/strict";
import {
  boxCommands, calibrationFrom, effectiveXStepsPerInch, toInches, loadCalibration, saveCalibration,
  TEST_BOX_X, DEFAULT_CAL, CAL_KEY, CAL_LIMITS,
} from "../docs/draw/calibrate.js";
import { Y_DRAW } from "../docs/draw/layout.js";

const memory = (value = null) => ({ value, getItem() { return this.value; }, setItem(k, v) { this.value = v; } });

test("boxCommands draws a closed box and ends the drawing", () => {
  const c = boxCommands();
  assert.equal(c[0], "M 0 0");
  assert.ok(c.includes(`D ${TEST_BOX_X} ${Y_DRAW}`));
  assert.equal(c.at(-2), "D 0 0");
  assert.equal(c.at(-1), "DRAWEND");
});

test("calibrationFrom turns the measured box into a scale", () => {
  assert.deepEqual(calibrationFrom({ heightIn: 0.5, widthIn: 2, diameterIn: 3.5 }),
    { rowHeightIn: 0.5, xStepsPerInch: TEST_BOX_X / 2, diameterIn: 3.5, ySteps: Y_DRAW, measured: true });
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

test("a calibration measured with the old 3220-step pen height is scaled to Y_DRAW", () => {
  const old = { rowHeightIn: 1.125, xStepsPerInch: 1090, diameterIn: 3.2, measured: true };   // no ySteps
  const c = loadCalibration(memory(JSON.stringify(old)));
  assert.ok(Math.abs(c.rowHeightIn - 1.125 * Y_DRAW / 3220) < 1e-9);
  assert.equal(c.ySteps, Y_DRAW);
  assert.equal(c.xStepsPerInch, 1090);
});

test("the default calibration is the measured machine, scaled to Y_DRAW", () => {
  assert.equal(DEFAULT_CAL.ySteps, Y_DRAW);
  assert.ok(Math.abs(DEFAULT_CAL.rowHeightIn - 1.125 * Y_DRAW / 3220) < 0.001);
  assert.ok(Math.abs(DEFAULT_CAL.xStepsPerInch - TEST_BOX_X / 3.375) < 0.1);
  assert.equal(DEFAULT_CAL.measured, false);
});

test("saveCalibration then loadCalibration round-trips", () => {
  const store = memory();
  const cal = { rowHeightIn: 0.6, xStepsPerInch: 1900, diameterIn: 3.4, ySteps: Y_DRAW, measured: true };
  saveCalibration(cal, store);
  assert.equal(JSON.parse(store.value).rowHeightIn, 0.6);
  assert.deepEqual(loadCalibration(store), cal);
  assert.equal(typeof CAL_KEY, "string");
});

test("loadCalibration rejects non-numbers, non-finite and out-of-range values", () => {
  const good = { rowHeightIn: 0.5, xStepsPerInch: 1840, diameterIn: 3.2, ySteps: Y_DRAW, measured: true };
  assert.deepEqual(loadCalibration(memory(JSON.stringify(good))), good);
  const bad = (patch) => loadCalibration(memory(JSON.stringify({ ...good, ...patch })));
  assert.deepEqual(bad({ rowHeightIn: "0.5" }), DEFAULT_CAL);
  assert.deepEqual(bad({ xStepsPerInch: "1840" }), DEFAULT_CAL);
  assert.deepEqual(bad({ diameterIn: null }), DEFAULT_CAL);
  assert.deepEqual(bad({ rowHeightIn: 0.1 }), DEFAULT_CAL);
  assert.deepEqual(bad({ rowHeightIn: 2 }), DEFAULT_CAL);
  assert.deepEqual(bad({ xStepsPerInch: 10 }), DEFAULT_CAL);
  assert.deepEqual(bad({ xStepsPerInch: 1e9 }), DEFAULT_CAL);
  assert.deepEqual(bad({ diameterIn: 2 }), DEFAULT_CAL);
  assert.deepEqual(bad({ diameterIn: 30 }), DEFAULT_CAL);
  // JSON can't hold Infinity, but a storage double can return it from a parsed object
  const inf = { getItem: () => "1e999" };
  assert.deepEqual(loadCalibration(inf), DEFAULT_CAL);
  assert.deepEqual(loadCalibration(memory('{"rowHeightIn":1e999,"xStepsPerInch":1840,"diameterIn":3.2}')), DEFAULT_CAL);
  assert.ok(CAL_LIMITS.xStepsPerInch[0] < CAL_LIMITS.xStepsPerInch[1]);
});
