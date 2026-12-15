// Strokes -> rows of tape -> motor commands. Pure functions, no browser APIs, so Node can test them.
// Drawing coordinates are inches with y pointing down; motor steps have y = 0 at the bottom
// of the tape and Y_DRAW at the top. A stroke is an array of [x, y] points; a shading dot
// (stipple.js) travels as a stroke of one point and is pressed with P instead of drawn.

// Pen height for drawings, in Y motor steps: 0 is the tape's bottom edge and Y_DRAW its top
// edge (found with tick tests on the real machine; the firmware adds the lift from its bottom
// stop). Must match Y_DRAW_SPAN in Label_fonts.ino. Text labels use the shorter range their
// fonts were made for (3220), centred on the tape.
export const Y_DRAW = 4000;
export const MAX_WIDTH_IN = 7;         // a row must fit inside one turn of the smallest roll
export const ROW_MARGIN_IN = 0.25;     // blank tape between each alignment mark and the drawing
export const X_SPS = 2048 * 10 / 60;   // motor steps per second (stepper speeds in the sketch)
export const Y_SPS = 2048 * 12 / 60;
export const PEN_SECONDS = 0.05;       // plot() waits 50 ms for the servo
export const COMMAND_SECONDS = 0.03;   // one USB round trip
export const RESUME_SECONDS = 6;       // re-homing Y after a row
export const DOT_MS = 80;              // how long P holds the pen down for a dot, by default
export const MAX_OVERLAP = 0.3;
// Rows overlap by default by about the band at the tape's bottom edge that the pen can't reach
// (in Y steps, like Y_DRAW): the next strip repeats it at its top, and goes on top to cover it.
export const DEFAULT_OVERLAP_STEPS = 150;

// Seconds for one straight move. line() interleaves the two motors and Stepper::step only
// waits on each motor's own step timer, so the slower axis sets the time, not the sum.
export const moveSeconds = (dx, dy) => Math.max(Math.abs(dx) / X_SPS, Math.abs(dy) / Y_SPS);

// Rows needed for a drawing heightIn tall. Rows step down by rowHeightIn * (1 - overlap).
export function rowCount(heightIn, rowHeightIn, overlap) {
  if (heightIn <= rowHeightIn) return 1;
  return 1 + Math.ceil((heightIn - rowHeightIn) / (rowHeightIn * (1 - overlap)) - 1e-9);
}

// A quarter turn clockwise of a picture imgH pixels tall: (x, y) -> (imgH - y, x).
export function rotateQuarter(strokes, imgH) {
  return strokes.map((s) => s.map(([x, y]) => [imgH - y, x]));
}

// The part of segment a-b with y0 <= y <= y1, or null.
function clipSegment(a, b, y0, y1) {
  const [ax, ay] = a, [bx, by] = b, dy = by - ay;
  if (dy === 0) return ay >= y0 && ay <= y1 ? [a, b] : null;
  if (Math.max(ay, by) < y0 || Math.min(ay, by) > y1) return null;
  const at = (y) => [ax + (bx - ax) * (y - ay) / dy, y];
  const p = ay < y0 ? at(y0) : ay > y1 ? at(y1) : a;
  const q = by < y0 ? at(y0) : by > y1 ? at(y1) : b;
  return [p, q];
}
const samePoint = (a, b) => a[0] === b[0] && a[1] === b[1];

// Cut strokes to the band y0..y1. A stroke that leaves and re-enters becomes several strokes.
// Pieces with no length (a stroke only touching the band edge) are dropped.
export function clipToBand(strokes, y0, y1) {
  const out = [];
  for (const s of strokes) {
    let cur = null;
    for (let i = 1; i < s.length; i++) {
      const seg = clipSegment(s[i - 1], s[i], y0, y1);
      if (!seg) { if (cur) out.push(cur); cur = null; continue; }
      const [a, b] = seg;
      if (cur && samePoint(cur[cur.length - 1], a)) cur.push(b);
      else { if (cur) out.push(cur); cur = [a, b]; }
      if (!samePoint(b, s[i])) { out.push(cur); cur = null; }   // left the band
    }
    if (cur) out.push(cur);
  }
  return out.filter((p) => p.some((q) => !samePoint(q, p[0])));
}

const squaredDistance = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

// Greedy pen path: always draw the stroke with the nearest end next, from that end.
// cost(from, to) measures "near"; buildJob passes the motors' travel time.
export function orderStrokes(strokes, start, cost = squaredDistance) {
  const left = strokes.slice(), out = [];
  let at = start;
  while (left.length) {
    let bi = 0, rev = false, bd = Infinity;
    left.forEach((s, i) => {
      const da = cost(at, s[0]), db = cost(at, s[s.length - 1]);
      if (da < bd) { bd = da; bi = i; rev = false; }
      if (db < bd) { bd = db; bi = i; rev = true; }
    });
    const s = left.splice(bi, 1)[0], o = rev ? s.slice().reverse() : s;
    out.push(o);
    at = o[o.length - 1];
  }
  return out;
}

// Shading dots (already in motor steps) in a quick pen order: sweep along lines of dots one
// way, then back along the next, like mowing a lawn. Dots sit on a grid, so whole lines share
// one X or one Y. Both ways are tried (lines along the tape or across it) and the one with
// less motor time wins, from wherever the pen is. Like buildJob's travel cost, a hair per step
// breaks ties when one motor's move is the longer one.
const dotCost = (a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  return moveSeconds(dx, dy) + 1e-6 * (Math.abs(dx) + Math.abs(dy));
};
export function orderDots(dots, start, cost = dotCost) {
  if (!dots.length) return [];
  const sweep = (along) => {
    const across = 1 - along, lines = new Map();
    for (const d of dots) {
      const key = d[across];
      if (!lines.has(key)) lines.set(key, []);
      lines.get(key).push(d);
    }
    const keys = [...lines.keys()].sort((a, b) => a - b);
    // Start from whichever end of the lines is nearer the pen.
    if (Math.abs(keys.at(-1) - start[across]) < Math.abs(keys[0] - start[across])) keys.reverse();
    const out = [];
    let at = start;
    for (const k of keys) {
      const line = lines.get(k).sort((a, b) => a[along] - b[along]);
      // Go along it from the end nearer the pen.
      if (cost(at, line.at(-1)) < cost(at, line[0])) line.reverse();
      out.push(...line);
      at = line.at(-1);
    }
    return out;
  };
  const total = (order) => order.reduce((t, d, i) => t + cost(i ? order[i - 1] : start, d), 0);
  const byRows = sweep(0), byColumns = sweep(1);
  return total(byColumns) < total(byRows) ? byColumns : byRows;
}

// One stroke in a row whose band starts at `top` -> motor steps, with repeated points merged.
export function toSteps(stroke, top, s) {
  const ySteps = Y_DRAW / s.rowHeightIn, out = [];
  for (const [x, y] of stroke) {
    const X = Math.round((x + ROW_MARGIN_IN) * s.xStepsPerInch);
    const Y = Math.min(Y_DRAW, Math.max(0, Math.round((top + s.rowHeightIn - y) * ySteps)));
    const last = out[out.length - 1];
    if (!last || last[0] !== X || last[1] !== Y) out.push([X, Y]);
  }
  return out;
}

// Commands for row i of n. strokeStarts[j] is the index of stroke j's first command, and
// tailStart the index of the closing commands (the move to the strip's end onwards).
// Alignment marks at both ends are for lining strips up, so a one-row drawing has none. It
// still runs out to the strip's end, so the whole strip is clear of the pen to tear off.
// A one-point stroke is a dot: P presses the pen there for dotMs.
export function rowCommands(stepStrokes, rowEndX, i, n, dotMs = DOT_MS) {
  const marks = n > 1;
  const commands = marks ? ["M 0 0", "MARK"] : ["M 0 0"], strokeStarts = [];
  for (const p of stepStrokes) {
    strokeStarts.push(commands.length);
    if (p.length === 1) { commands.push(`P ${p[0][0]} ${p[0][1]} ${dotMs}`); continue; }
    commands.push(`M ${p[0][0]} ${p[0][1]}`);
    for (let k = 1; k < p.length; k++) commands.push(`D ${p[k][0]} ${p[k][1]}`);
  }
  const tailStart = commands.length;
  commands.push(`M ${rowEndX} 0`);
  if (marks) commands.push("MARK");
  commands.push(i < n - 1 ? `ROWEND ${i + 1} ${n}` : "DRAWEND");
  return { commands, strokeStarts, tailStart };
}

// Seconds to run a command list, following the sketch's line() and plot() timing.
export function estimateSeconds(commands) {
  let x = 0, y = 0, pen = false, t = 0;
  const go = (nx, ny, down) => {
    t += moveSeconds(nx - x, ny - y);
    if (down !== pen) { t += PEN_SECONDS; pen = down; }
    x = nx; y = ny;
  };
  for (const c of commands) {
    t += COMMAND_SECONDS;
    const [op, a, b, ms] = c.split(" ");
    if (op === "M" || op === "D") go(+a, +b, op === "D");
    else if (op === "P") { go(+a, +b, false); t += 2 * PEN_SECONDS + (+ms || 0) / 1000; }
    else if (op === "MARK") { go(x, 0, false); go(x, Y_DRAW, true); go(x, Y_DRAW, false); }
    else if (op === "ROWEND") { go(x, 0, false); t += RESUME_SECONDS; }
    else if (op === "DRAWEND") go(x, 0, false);
  }
  return t;
}

export const MIN_LONG_SIDE_IN = 0.5;  // the smallest size fitToRows offers (the page's lower limit too)
const FIT_MARGIN = 0.999;              // a fitted drawing stays a hair under its rows, clear of float noise

// The vertical span n rows cover, from the top of the first to the bottom of the last.
export const rowsSpan = (n, rowHeightIn, overlap) => (n - 1) * rowHeightIn * (1 - overlap) + rowHeightIn;

// Which way a picture lies on the tape at a given size, and the rows each way needs, exactly as
// buildJob decides it. s has longSideIn, rotate, overlap and rowHeightIn, already clamped.
function orient(imgW, imgH, s) {
  const long = Math.max(imgW, imgH), k = s.longSideIn / long;   // inches per picture pixel
  // A side in inches; the long side is exactly longSideIn, so float drift never passes 7".
  const side = (px) => (px === long ? s.longSideIn : px * k);
  const rowsUnrotated = rowCount(side(imgH), s.rowHeightIn, s.overlap);
  const rowsRotated = rowCount(side(imgW), s.rowHeightIn, s.overlap);
  const rotated = s.rotate === "90" || (s.rotate === "auto" && rowsRotated < rowsUnrotated);
  return { k, side, rotated, rowsRotated, rowsUnrotated, rows: rotated ? rowsRotated : rowsUnrotated };
}

function clampSettings(settings) {
  for (const key of ["longSideIn", "overlap", "rowHeightIn", "xStepsPerInch"]) {
    if (!Number.isFinite(settings[key])) throw new Error(`${key} must be a number`);
  }
  const vAlign = settings.vAlign === undefined ? 0 : settings.vAlign;
  if (!Number.isFinite(vAlign)) throw new Error("vAlign must be a number");
  return {
    ...settings,
    longSideIn: Math.min(MAX_WIDTH_IN, Math.max(0.1, settings.longSideIn)),
    overlap: Math.min(MAX_OVERLAP, Math.max(0, settings.overlap)),
    vAlign: Math.min(1, Math.max(-1, vAlign)),
  };
}

// The largest drawing (its longSideIn) that buildJob lays out in exactly n rows with these
// settings (rotate, overlap, rowHeightIn), as { longSideIn, rotated, rows }. longSideIn stays in
// MIN_LONG_SIDE_IN..MAX_WIDTH_IN, so when even 7" needs fewer than n rows that is the answer
// (rows < n); null when even the smallest size needs more than n. With rotate "auto" both ways
// are tried and each size is checked with buildJob's own choice of orientation at that size.
export function fitToRows(n, imgW, imgH, settings) {
  if (!(n >= 1) || !(imgW > 0 && imgH > 0)) return null;
  const s = clampSettings({ ...settings, longSideIn: 1 });
  const long = Math.max(imgW, imgH), target = rowsSpan(n, s.rowHeightIn, s.overlap) * FIT_MARGIN;
  // Upright, imgH runs across the rows; turned, imgW does.
  const ways = s.rotate === "off" ? [imgH] : s.rotate === "90" ? [imgW] : [imgH, imgW];
  let best = null;
  for (const across of ways) {
    // Below the smallest size, the smallest size itself may still just fit.
    const size = Math.max(MIN_LONG_SIDE_IN, Math.min(MAX_WIDTH_IN, target * long / across));
    const o = orient(imgW, imgH, { ...s, longSideIn: size });
    if (o.rows > n) continue;
    // Exactly n rows beats fewer; then bigger beats smaller.
    const better = !best || (o.rows === n && best.rows !== n)
      || ((o.rows === n) === (best.rows === n) && size > best.longSideIn);
    if (better) best = { longSideIn: size, rotated: o.rotated, rows: o.rows };
  }
  return best;
}

// Everything the page needs to preview and print a picture's strokes (in picture pixels).
// settings = { longSideIn, rotate: "auto" | "off" | "90", overlap (0..MAX_OVERLAP), rowHeightIn, xStepsPerInch, vAlign,
// dotMs, penIn }. dots are shading dots (stipple.js) in picture pixels, pressed after each
// row's lines; a dot in the band the next strip covers is left to that strip. penIn (the pen
// tip's width) is only passed on, for the preview.
// longSideIn is the drawing's longest side in inches, whichever way it lies; it is clamped to
// 0.1..MAX_WIDTH_IN, so the side along the tape never exceeds MAX_WIDTH_IN. overlap is clamped too.
// The rows usually cover a little more than the drawing: vAlign (-1..1, default 0) places it in
// them, -1 against the top of the first row, 0 centred, 1 against the bottom of the last.
// The job's widthIn is the side along the tape (after any rotation) and heightIn the side across
// rows; offsetIn is how far below the top of the first row the drawing starts.
export function buildJob(strokes, imgW, imgH, settings, dots = []) {
  if (!(imgW > 0 && imgH > 0)) throw new Error("the picture has no size");
  const s = clampSettings(settings);
  const { k, side, rotated, rowsRotated, rowsUnrotated, rows: n } = orient(imgW, imgH, s);
  const [w, h, turned] = rotated ? [imgH, imgW, rotateQuarter(strokes, imgH)] : [imgW, imgH, strokes];
  const widthIn = side(w), heightIn = side(h);
  const slack = Math.max(0, rowsSpan(n, s.rowHeightIn, s.overlap) - heightIn);
  const offsetIn = slack * (1 + s.vAlign) / 2;
  const inches = turned.map((p) => p.map(([x, y]) => [x * k, y * k + offsetIn]));
  const dotsIn = (rotated ? dots.map(([x, y]) => [imgH - y, x]) : dots).map(([x, y]) => [x * k, y * k + offsetIn]);
  const overlapIn = n > 1 ? s.rowHeightIn * s.overlap : 0;
  const pitch = s.rowHeightIn * (1 - s.overlap);
  const rowEndX = Math.round((widthIn + 2 * ROW_MARGIN_IN) * s.xStepsPerInch);
  const ySteps = Y_DRAW / s.rowHeightIn;
  // Seconds of travel, plus a hair per step moved: when one motor's move is the longer one,
  // several targets take exactly as long, and the hair picks the nearest of them.
  const travel = (a, b) => {
    const dx = (b[0] - a[0]) * s.xStepsPerInch, dy = (b[1] - a[1]) * ySteps;
    return moveSeconds(dx, dy) + 1e-6 * (Math.abs(dx) + Math.abs(dy));
  };
  const rows = [];
  for (let i = 0; i < n; i++) {
    const top = i * pitch;
    // The pen starts ROW_MARGIN_IN before the drawing: at the top of the tape after the start
    // MARK, or still at the bottom when there are no marks (one row).
    const start = [-ROW_MARGIN_IN, n > 1 ? top : top + s.rowHeightIn];
    const ordered = orderStrokes(clipToBand(inches, top, top + s.rowHeightIn), start, travel);
    const kept = [], stepStrokes = [];
    for (const p of ordered) {
      const q = toSteps(p, top, s);
      if (q.length >= 2) { kept.push(p); stepStrokes.push(q); }
    }
    // Dots in this row's band, less the bottom band the next strip draws (and covers).
    const bottom = top + s.rowHeightIn - (i < n - 1 ? overlapIn : 0);
    const keys = new Set(), inchesOf = new Map();   // each motor step is pressed once
    for (const d of dotsIn) {
      if (d[1] < top || (i < n - 1 ? d[1] >= bottom : d[1] > bottom)) continue;
      const [q] = toSteps([d], top, s), key = q.join(" ");
      if (!keys.has(key)) { keys.add(key); inchesOf.set(q, d); }
    }
    const penAt = stepStrokes.at(-1)?.at(-1) ?? toSteps([start], top, s)[0];
    for (const q of orderDots([...inchesOf.keys()], penAt)) { kept.push([inchesOf.get(q)]); stepStrokes.push([q]); }
    const { commands, strokeStarts, tailStart } = rowCommands(stepStrokes, rowEndX, i, n, s.dotMs ?? DOT_MS);
    rows.push({ top, strokes: kept, stepStrokes, commands, strokeStarts, tailStart, seconds: estimateSeconds(commands) });
  }
  return {
    rotated, rowsRotated, rowsUnrotated,
    widthIn, heightIn, offsetIn, rowHeightIn: s.rowHeightIn, marginIn: ROW_MARGIN_IN, rowEndX, rows,
    overlapIn, penIn: s.penIn,
    totalSeconds: rows.reduce((a, r) => a + r.seconds, 0),
    strokeCount: rows.reduce((a, r) => a + r.strokes.filter((p) => p.length > 1).length, 0),
    dotCount: rows.reduce((a, r) => a + r.strokes.filter((p) => p.length === 1).length, 0),
  };
}
