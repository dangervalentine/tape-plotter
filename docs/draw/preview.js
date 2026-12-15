// Canvas previews of a drawing job: each row as its own strip of tape, or all rows stacked.
import { MAX_WIDTH_IN } from "./layout.js";

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// Where the tape sits inside the full-width canvas, for anything laid over it (drawing.js's
// loading card).
function markContent(canvas, left, width) {
  canvas.dataset.contentLeft = String(left);
  canvas.dataset.contentWidth = String(width);
}

// Size the canvas to its container's width and cssH tall, sharp on high-DPI screens.
function setup(canvas, cssH) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.parentElement.clientWidth;
  canvas.style.width = w + "px";
  canvas.style.height = cssH + "px";
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(cssH * dpr);
  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, cssH);
  g.lineCap = "round";
  g.lineJoin = "round";
  return g;
}

// Strokes as lines lineWidth wide; one-point strokes (shading dots) as filled circles of the
// same width, in the stroke colour.
function path(g, strokes, map) {
  const r = g.lineWidth / 2;
  g.beginPath();
  for (const s of strokes) {
    if (s.length === 1) continue;
    s.forEach((p, i) => {
      const [X, Y] = map(p);
      if (i) g.lineTo(X, Y); else g.moveTo(X, Y);
    });
  }
  g.stroke();
  g.beginPath();
  for (const s of strokes) {
    if (s.length !== 1) continue;
    const [X, Y] = map(s[0]);
    g.moveTo(X + r, Y);
    g.arc(X, Y, r, 0, 2 * Math.PI);
  }
  g.fillStyle = g.strokeStyle;
  g.fill();
}

// The pen's line on screen: the tip's real width at s pixels per inch, but never so thin it
// vanishes. Without a tip size (an older job), the fixed width the preview always had.
const penPx = (job, s) => (job.penIn ? Math.max(0.8, job.penIn * s) : 1.4);

// Row i's strokes in pen ink, w pixels wide. While printing, progress = { row, strokesDone }:
// finished strokes glow, the one being drawn is highlighted, and the rest are dimmed. With no
// progress, all glow.
function inkRow(g, row, i, progress, map, w) {
  const done = !progress || progress.row > i ? row.strokes.length : progress.row < i ? 0 : progress.strokesDone;
  g.lineWidth = w; g.strokeStyle = css("--pen");
  g.shadowColor = css("--pen-glow"); g.shadowBlur = 6;
  path(g, row.strokes.slice(0, done), map);
  g.shadowBlur = 0;
  const drawing = !!progress && progress.row === i && done < row.strokes.length;
  if (drawing) {
    g.strokeStyle = css("--warn"); g.lineWidth = w + 0.8;
    path(g, [row.strokes[done]], map);
    g.strokeStyle = css("--pen"); g.lineWidth = w;
  }
  g.globalAlpha = 0.35;
  path(g, row.strokes.slice(drawing ? done + 1 : done), map);
  g.globalAlpha = 1;
}

// One strip per row, at true proportions, with both alignment marks (none for a single row:
// there is nothing to line it up with), inked as inkRow says.
export function drawStrips(canvas, job, progress, fmtTime) {
  const pad = 12, label = 22, gap = 16;
  const tapeIn = job.widthIn + 2 * job.marginIn;
  // One scale for every drawing (the longest possible strip fills the width), so a short
  // strip looks short and the preview shows how much tape a drawing really uses.
  const fullIn = MAX_WIDTH_IN + 2 * job.marginIn;
  const s = (canvas.parentElement.clientWidth - pad * 2) / Math.max(tapeIn, fullIn);   // pixels per inch
  const rowH = job.rowHeightIn * s, block = label + rowH + gap;
  const g = setup(canvas, Math.ceil(pad * 2 + job.rows.length * block - gap));
  markContent(canvas, pad, tapeIn * s);
  g.font = `12px ${css("--mono")}`;
  job.rows.forEach((row, i) => {
    const y0 = pad + i * block, ty = y0 + label, len = tapeIn * s;
    g.fillStyle = css("--muted");
    g.fillText(`Row ${i + 1} · about ${fmtTime(row.seconds)}`, pad, y0 + 13);
    g.fillStyle = css("--tape");
    g.fillRect(pad, ty, len, rowH);
    g.strokeStyle = css("--tape-edge"); g.lineWidth = 1;
    g.strokeRect(pad + 0.5, ty + 0.5, len - 1, rowH - 1);
    // The band the next strip repeats at its top and covers when the strips are stacked.
    const coverH = i < job.rows.length - 1 ? (job.overlapIn || 0) * s : 0;
    if (coverH > 0) {
      g.fillStyle = css("--warn"); g.globalAlpha = 0.12;
      g.fillRect(pad + 1, ty + rowH - coverH, len - 2, coverH - 1);
      g.globalAlpha = 0.7; g.strokeStyle = css("--warn"); g.lineWidth = 1; g.setLineDash([4, 4]);
      g.beginPath(); g.moveTo(pad + 1, ty + rowH - coverH + 0.5); g.lineTo(pad + len - 1, ty + rowH - coverH + 0.5); g.stroke();
      g.setLineDash([]); g.globalAlpha = 1;
    }
    if (job.rows.length > 1) {                                           // alignment marks
      g.strokeStyle = css("--accent-alt"); g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(pad + 1, ty); g.lineTo(pad + 1, ty + rowH);
      g.moveTo(pad + len - 1, ty); g.lineTo(pad + len - 1, ty + rowH);
      g.stroke();
    }
    inkRow(g, row, i, progress, ([x, y]) => [pad + (x + job.marginIn) * s, ty + (y - row.top) * s], penPx(job, s));
  });
}

// The rows stacked as they will hang, overlaps included, turned back upright if rotated.
// While printing, progress inks it the same way as the strips.
export function drawAssembled(canvas, job, progress) {
  const pad = 12, m = job.marginIn, W = job.widthIn;
  // Rotation sent (x, y) to (H - y, x) with H = W in inches, so this turns it back.
  const turn = job.rotated ? ([x, y]) => [y, W - x] : (p) => p;
  const bottom = job.rows.length ? job.rows[job.rows.length - 1].top + job.rowHeightIn : 0;
  const box = job.rotated ? { x0: 0, y0: -m, x1: bottom, y1: W + m } : { x0: -m, y0: 0, x1: W + m, y1: bottom };
  const avail = canvas.parentElement.clientWidth - pad * 2;
  const s = Math.min(avail / (box.x1 - box.x0), 520 / (box.y1 - box.y0));
  const g = setup(canvas, Math.ceil((box.y1 - box.y0) * s + pad * 2));
  markContent(canvas, pad, (box.x1 - box.x0) * s);
  const map = (p) => { const [x, y] = turn(p); return [pad + (x - box.x0) * s, pad + (y - box.y0) * s]; };
  for (const row of job.rows) {
    const t = row.top, b = row.top + job.rowHeightIn;
    const corners = [[-m, t], [W + m, t], [W + m, b], [-m, b]].map(map);
    g.beginPath();
    corners.forEach(([X, Y], i) => (i ? g.lineTo(X, Y) : g.moveTo(X, Y)));
    g.closePath();
    g.globalAlpha = 0.7; g.fillStyle = css("--tape"); g.fill();
    g.globalAlpha = 1; g.strokeStyle = css("--tape-edge"); g.lineWidth = 1; g.stroke();
  }
  job.rows.forEach((row, i) => inkRow(g, row, i, progress, map, penPx(job, s)));
}
