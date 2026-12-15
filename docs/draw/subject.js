// "Subject only": cut the subject out of the picture with OpenCV's GrabCut, so the background
// isn't traced. GrabCut learns the subject's and the background's colours from a first guess (a
// band round the edge is background, the rest probably subject) and the user's marks
// (painted strokes: this is subject, this is not), then splits the picture between them.
// The cut-out has a transparent background, which every tracer already draws against white.
// The helpers at the top are pure and tested in Node.
import { getOpenCV } from "./trace.js";

// GrabCut's labels: sure background, sure subject, probably background, probably subject.
export const BGD = 0, FGD = 1, PR_BGD = 2, PR_FGD = 3;
export const WORK_SIDE = 300;   // GrabCut is slow on big pictures (about 0.5 s here); the mask is scaled back up
export const BAND = 0.05;       // the edge band that is taken as background
export const SPECK = 0.002;     // islands under this fraction of the picture are tidied away

// w x h scaled so the long side is at most max, at least 1 x 1.
export function workSize(w, h, max = WORK_SIDE) {
  const k = Math.min(1, max / Math.max(w, h));
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

// The first guess: the band round the edge (band of the shorter side, at least a pixel) is
// background, the rest probably subject. A band of only "probably background" was tried too,
// so a subject running off the edge could be kept, but GrabCut then often kept nearly
// everything. A subject that runs off the edge is kept by painting Keep over it.
export function initialLabels(w, h, band = BAND) {
  const b = Math.max(1, Math.round(band * Math.min(w, h)));
  const labels = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const edge = x < b || y < b || x >= w - b || y >= h - b;
      labels[y * w + x] = edge ? BGD : PR_FGD;
    }
  }
  return labels;
}

// The user's marks over the first guess: marks[i] is 1 for "keep", 2 for "remove", 0 for none.
export function applyMarks(labels, marks) {
  for (let i = 0; i < labels.length; i++) {
    if (marks[i] === 1) labels[i] = FGD;
    else if (marks[i] === 2) labels[i] = BGD;
  }
  return labels;
}

// GrabCut's labels -> 1 for subject, 0 for background, tidied: islands of subject smaller than
// minPx are dropped, and holes in it smaller than minPx are filled, unless the user marked
// them (an island with a "keep" mark stays, a hole with a "remove" mark stays a hole).
export function subjectMask(labels, w, h, minPx = Math.round(SPECK * w * h)) {
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) mask[i] = labels[i] === FGD || labels[i] === PR_FGD ? 1 : 0;
  const seen = new Uint8Array(w * h), stack = new Int32Array(w * h), part = [];
  for (let start = 0; start < mask.length; start++) {
    if (seen[start]) continue;
    const value = mask[start], sure = value ? FGD : BGD;
    let marked = false, top = 0;
    part.length = 0;
    stack[top++] = start;
    seen[start] = 1;
    while (top) {
      const i = stack[--top], x = i % w;
      part.push(i);
      if (labels[i] === sure) marked = true;
      const near = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w];
      for (const j of near) {
        if (j >= 0 && j < mask.length && !seen[j] && mask[j] === value) { seen[j] = 1; stack[top++] = j; }
      }
    }
    if (part.length < minPx && !marked) for (const i of part) mask[i] = 1 - value;
  }
  return mask;
}

// The box round the subject (mask 1s), grown by margin of the picture's longer side on each
// side and kept inside the picture: { x, y, w, h } in mask pixels, or null if there is none.
export function subjectBounds(mask, w, h, margin = 0.02) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  const m = Math.round(margin * Math.max(w, h));
  x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m);
  x1 = Math.min(w - 1, x1 + m); y1 = Math.min(h - 1, y1 + m);
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

// Marks drawn on a canvas -> 1 keep, 2 remove, 0 none. drawMarks paints keep strokes red and
// remove strokes green, in order, so a later stroke wins where two cross.
export function marksFromPixels(rgba, n) {
  const marks = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (rgba[4 * i + 3] < 128) continue;
    marks[i] = rgba[4 * i] >= rgba[4 * i + 1] ? 1 : 2;
  }
  return marks;
}
export const MARK_COLOR = { keep: "#f00", remove: "#0f0" };

// ------------------------------------------------------------------ browser only
const ITERATIONS = 5;

// Finds the subject in picture (anything drawImage accepts). drawMarks(ctx, w, h) paints the
// user's strokes at the working size, in MARK_COLOR. status hears OpenCV's download and start-up.
// Resolves { w, h, mask } at the working size, mask 1 for subject.
export async function findSubject(picture, drawMarks, status) {
  // Read the picture before anything awaits: drawing.js may close it once it is replaced.
  const [w, h] = workSize(picture.width, picture.height);
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);
  g.drawImage(picture, 0, 0, w, h);
  const rgba = g.getImageData(0, 0, w, h);

  const marksCanvas = document.createElement("canvas");
  marksCanvas.width = w; marksCanvas.height = h;
  const mg = marksCanvas.getContext("2d", { willReadFrequently: true });
  drawMarks?.(mg, w, h);
  const labels = applyMarks(initialLabels(w, h), marksFromPixels(mg.getImageData(0, 0, w, h).data, w * h));

  const { cv } = await getOpenCV(status);
  status?.({ stage: "trace" });
  const src = cv.matFromImageData(rgba), rgb = new cv.Mat(), mask = new cv.Mat(h, w, cv.CV_8UC1);
  const bgd = new cv.Mat(), fgd = new cv.Mat();
  try {
    cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
    mask.data.set(labels);
    cv.grabCut(rgb, mask, new cv.Rect(0, 0, w, h), bgd, fgd, ITERATIONS, cv.GC_INIT_WITH_MASK);
    return { w, h, mask: subjectMask(mask.data, w, h) };
  } finally {
    src.delete(); rgb.delete(); mask.delete(); bgd.delete(); fgd.delete();
  }
}

// The mask as a canvas: color where the mask is `where` (1 the subject, 0 the background),
// transparent elsewhere.
export function maskCanvas({ w, h, mask }, color = [255, 255, 255, 255], where = 1) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d");
  const img = g.createImageData(w, h);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === where) img.data.set(color, 4 * i);
  }
  g.putImageData(img, 0, 0);
  return c;
}

// The picture with everything but the subject made transparent, trimmed to the subject (and
// a little margin), so the drawing's size is the subject's. An ImageBitmap. The mask is scaled
// up smoothly, so the subject's edge is soft rather than stair-stepped.
export function cutOut(picture, subject) {
  const W = picture.width, H = picture.height;
  const box = subjectBounds(subject.mask, subject.w, subject.h) || { x: 0, y: 0, w: subject.w, h: subject.h };
  const kx = W / subject.w, ky = H / subject.h;
  const sx = Math.floor(box.x * kx), sy = Math.floor(box.y * ky);
  const sw = Math.min(W - sx, Math.ceil(box.w * kx)), sh = Math.min(H - sy, Math.ceil(box.h * ky));
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  g.drawImage(picture, 0, 0);
  g.globalCompositeOperation = "destination-in";
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
  g.drawImage(maskCanvas(subject), 0, 0, W, H);
  return createImageBitmap(c, sx, sy, Math.max(1, sw), Math.max(1, sh));
}
