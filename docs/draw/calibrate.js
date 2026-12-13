// Calibration: a test box of known motor steps, measured with a ruler, gives the real scale.
import { Y_DRAW } from "./layout.js";

export const CAL_KEY = "lm-calibration";
export const TEST_BOX_X = 3680;   // X steps across the test box (about 2" by the estimate below)
// Until the user calibrates: measured on the author's machine (a 3220-step box was 1 1/8" by
// 3 3/8"), scaled to the Y_DRAW pen height. Every kit is built the same, so this is close.
export const DEFAULT_CAL = {
  rowHeightIn: +(1.125 * Y_DRAW / 3220).toFixed(3), xStepsPerInch: +(TEST_BOX_X / 3.375).toFixed(1),
  diameterIn: 3.2, ySteps: Y_DRAW, measured: false,
};
// Calibrations saved before the pen height was raised were measured over 3220 steps.
const OLD_Y_STEPS = 3220;

// Sizes a real test box could measure. Outside them it is almost always inches and mm mixed up.
export const CAL_LIMITS = {
  height: [0.2, 1.5], width: [0.5, 6], diameter: [3.1, 12],
  xStepsPerInch: [TEST_BOX_X / 6, TEST_BOX_X / 0.5],   // what a 0.5-6" wide box gives
};
export const within = (v, [lo, hi]) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;

export function boxCommands() {
  return ["M 0 0", `D ${TEST_BOX_X} 0`, `D ${TEST_BOX_X} ${Y_DRAW}`, `D 0 ${Y_DRAW}`, "D 0 0", "DRAWEND"];
}

export function calibrationFrom({ heightIn, widthIn, diameterIn }) {
  const ok = (v) => Number.isFinite(v) && v > 0;
  if (!(ok(heightIn) && ok(widthIn) && ok(diameterIn))) throw new Error("height, width and roll diameter must be above zero");
  return { rowHeightIn: heightIn, xStepsPerInch: TEST_BOX_X / widthIn, diameterIn, ySteps: Y_DRAW, measured: true };
}

// The X motor turns the spool, so a fatter roll moves more tape per step.
export function effectiveXStepsPerInch(cal, diameterIn) {
  return cal.xStepsPerInch * cal.diameterIn / diameterIn;
}

export const toInches = (value, unit) => (unit === "mm" ? value / 25.4 : value);

export function loadCalibration(storage = globalThis.localStorage) {
  try {
    const c = JSON.parse(storage.getItem(CAL_KEY));
    // A box drawn with a different pen height: scale its measured height to today's.
    if (c && typeof c.rowHeightIn === "number" && c.ySteps !== Y_DRAW) {
      c.rowHeightIn *= Y_DRAW / (typeof c.ySteps === "number" && c.ySteps > 0 ? c.ySteps : OLD_Y_STEPS);
      c.ySteps = Y_DRAW;
    }
    if (c && within(c.rowHeightIn, CAL_LIMITS.height) && within(c.xStepsPerInch, CAL_LIMITS.xStepsPerInch)
      && within(c.diameterIn, CAL_LIMITS.diameter)) return c;
  } catch {}
  return { ...DEFAULT_CAL };
}

export function saveCalibration(cal, storage = globalThis.localStorage) {
  try { storage.setItem(CAL_KEY, JSON.stringify(cal)); } catch {}
}
