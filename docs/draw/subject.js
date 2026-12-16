// "Subject only": cut the subject out of the picture, so the background isn't traced.
// Two small models do it, in a worker (subject-worker.js): U2-Netp guesses the subject with no
// help, and SlimSAM selects it from the user's points (keep: this is the subject; remove: this
// isn't). SlimSAM looks at the whole picture once (about 7 s), then answers each set of points
// in a fraction of a second, so moving the crop never makes it look again. With points, of
// SlimSAM's three candidate masks the one that best follows the points is used, then the one
// closest to U2-Netp's guess (see pickMask).
// The cut-out has a transparent background, which every tracer already draws against white.
// The helpers at the top are pure and tested in Node.

export const MASK_SIDE = 512;   // the mask's long side; cutOut scales it up smoothly
export const SPECK = 0.002;     // islands under this fraction of the mask are tidied away
export const U2_SIDE = 320;     // U2-Netp's input and output size
export const SAM_SIDE = 1024;   // SlimSAM's input size; its masks cover the same frame...
export const SAM_MASK = 256;    // ...at this size
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];   // both models' (ImageNet)

// w x h scaled so the long side is at most max, at least 1 x 1.
export function workSize(w, h, max = MASK_SIDE) {
  const k = Math.min(1, max / Math.max(w, h));
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

// RGBA bytes (w x h) -> the models' input: planar R, G, B, normalised with ImageNet's mean and
// std, in a padW x padH frame whose extra right and bottom is 0 (SlimSAM's padding).
export function toPlanar(rgba, w, h, padW = w, padH = h) {
  const n = padW * padH, out = new Float32Array(3 * n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, o = y * padW + x;
      for (let c = 0; c < 3; c++) out[c * n + o] = (rgba[4 * i + c] / 255 - MEAN[c]) / STD[c];
    }
  }
  return out;
}

// The size SlimSAM sees a w x h picture at: the long side SAM_SIDE, top-left of its frame.
export function samSize(w, h) {
  const k = SAM_SIDE / Math.max(w, h);
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

// U2-Netp's map stretched to fill 0..1, as rembg does. A flat map comes out all 0.
export function stretch(values) {
  let lo = Infinity, hi = -Infinity;
  for (const v of values) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const span = hi - lo;
  return values.map((v) => (span > 0 ? (v - lo) / span : 0));
}

// The part `rect` of a vw x vh map (in its pixels, fractions allowed) scaled to W x H,
// bilinear, then 1 where the value is above `cut`.
export function resample(values, vw, vh, rect, W, H, cut) {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const fy = Math.min(vh - 1, Math.max(0, rect.y + ((y + 0.5) * rect.h) / H - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(vh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = Math.min(vw - 1, Math.max(0, rect.x + ((x + 0.5) * rect.w) / W - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(vw - 1, x0 + 1), tx = fx - x0;
      const top = values[y0 * vw + x0] * (1 - tx) + values[y0 * vw + x1] * tx;
      const bottom = values[y1 * vw + x0] * (1 - tx) + values[y1 * vw + x1] * tx;
      out[y * W + x] = top * (1 - ty) + bottom * ty > cut ? 1 : 0;
    }
  }
  return out;
}

// Points ({ kind, u, v }, u and v in fractions of the source picture) inside the crop box.
export function pointsInCrop(points, crop) {
  return points.filter((p) => p.u >= crop.x && p.u <= crop.x + crop.w && p.v >= crop.y && p.v <= crop.y + crop.h);
}

// Points -> SlimSAM's prompt: x, y pairs in its frame (the picture at rw x rh), 1 keep, 0 remove.
export function samPrompt(points, rw, rh) {
  return {
    coords: Float32Array.from(points.flatMap((p) => [p.u * rw, p.v * rh])),
    labels: points.map((p) => (p.kind === "keep" ? 1 : 0)),
  };
}

// Where the crop box lies in SlimSAM's SAM_MASK x SAM_MASK masks, in their pixels.
export function cropInSamMask(crop, rw, rh) {
  const k = SAM_MASK / SAM_SIDE;
  return { x: crop.x * rw * k, y: crop.y * rh * k, w: crop.w * rw * k, h: crop.h * rh * k };
}

// Overlap over union of two masks the same size; 0 when both are empty.
export function iou(a, b) {
  let both = 0, either = 0;
  for (let i = 0; i < a.length; i++) { both += a[i] & b[i]; either += a[i] | b[i]; }
  return either ? both / either : 0;
}

// Which of SlimSAM's candidate masks to use. The user's points come first: the candidates that
// go against the fewest of them (a keep pixel left out, a remove pixel kept in; `marked` is
// pointPixels' map). Among those, the one closest to U2-Netp's guess, or, if the guess is
// empty or none of them overlaps it more than a little, the one SlimSAM rates best.
export function pickMask(candidates, scores, guess, marked) {
  const misses = candidates.map((c) => {
    let n = 0;
    for (const [i, keep] of marked) if (c[i] !== keep) n++;
    return n;
  });
  const fewest = Math.min(...misses);
  const tied = candidates.map((_, j) => j).filter((j) => misses[j] === fewest);
  const overlap = tied.map((j) => iou(candidates[j], guess));
  const useGuess = guess.some((v) => v) && overlap.some((o) => o >= 0.1);
  let best = 0;
  for (let k = 1; k < tied.length; k++) {
    const better = useGuess ? overlap[k] > overlap[best] : scores[tied[k]] > scores[tied[best]];
    if (better) best = k;
  }
  return tied[best];
}

// SlimSAM needs something to keep: with only Remove points it selects nothing. So when the
// points have no keep point, one is added at the middle of U2-Netp's guess (a w x h mask of
// the crop box): the guess's pixel nearest its centre, so it's on the guess even if that's a
// ring. A Remove point then trims the guess instead of wiping it out. No guess: no change.
export function withAnchor(points, guess, w, h, crop) {
  if (points.some((p) => p.kind === "keep")) return points;
  let sx = 0, sy = 0, n = 0;
  for (let i = 0; i < guess.length; i++) if (guess[i]) { sx += i % w; sy += Math.floor(i / w); n++; }
  if (!n) return points;
  const cx = sx / n, cy = sy / n;
  let best = -1, bestD = Infinity;
  for (let i = 0; i < guess.length; i++) {
    if (!guess[i]) continue;
    const d = (i % w - cx) ** 2 + (Math.floor(i / w) - cy) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  }
  const x = best % w, y = Math.floor(best / w);
  return [{ kind: "keep", u: crop.x + ((x + 0.5) / w) * crop.w, v: crop.y + ((y + 0.5) / h) * crop.h }, ...points];
}

// The pixels of a w x h mask of the crop box that the points fall on: a Map of pixel index to
// 1 for keep, 0 for remove. A later point on the same pixel wins.
export function pointPixels(points, crop, w, h) {
  return new Map(points.map((p) => {
    const x = Math.min(w - 1, Math.floor(((p.u - crop.x) / crop.w) * w));
    const y = Math.min(h - 1, Math.floor(((p.v - crop.y) / crop.h) * h));
    return [y * w + x, p.kind === "keep" ? 1 : 0];
  }));
}

// The mask tidied: islands of subject smaller than minPx are dropped and holes in it smaller
// than minPx are filled, unless a point says to keep them (`marked`, from pointPixels): a keep
// point on an island, or a remove point in a hole. Then they're the user's choice and stay.
// Returns a new mask.
export function tidyMask(mask, w, h, minPx = Math.round(SPECK * w * h), marked = new Map()) {
  const out = Uint8Array.from(mask);
  const seen = new Uint8Array(w * h), stack = new Int32Array(w * h), part = [];
  for (let start = 0; start < out.length; start++) {
    if (seen[start]) continue;
    const value = out[start];
    let hasPoint = false, top = 0;
    part.length = 0;
    stack[top++] = start;
    seen[start] = 1;
    while (top) {
      const i = stack[--top], x = i % w;
      part.push(i);
      if (marked.get(i) === value) hasPoint = true;
      const near = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w];
      for (const j of near) {
        if (j >= 0 && j < out.length && !seen[j] && out[j] === value) { seen[j] = 1; stack[top++] = j; }
      }
    }
    if (part.length < minPx && !hasPoint) for (const i of part) out[i] = 1 - value;
  }
  return out;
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

// ------------------------------------------------------------------ browser only
// How long the worker may go quiet. Download progress counts as news (see sketch.js).
const MODEL_TIMEOUT_MS = 120000;
let worker = null, nextId = 0, nextPid = 0;
const pending = new Map();   // id -> { resolve, reject, timer }
let onStatus = null;         // the latest findSubject caller's status callback
let analysed = null;         // { source, pid, rw, rh, ready, done }: SlimSAM's current picture
let guesses = new WeakMap(); // cropped picture -> Promise of U2-Netp's stretched map
const quietTimer = () => setTimeout(() => resetWorker("the subject finder took too long"), MODEL_TIMEOUT_MS);

// Fails everything in flight and throws the worker away, so the next request starts afresh.
function resetWorker(message) {
  worker?.terminate();
  worker = null;
  analysed = null;
  guesses = new WeakMap();
  for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error(message)); }
  pending.clear();
}

function ask(message, transfer = []) {
  if (!worker) {
    worker = new Worker(new URL("./subject-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      // Any status is news, so the quiet timers start again. "run" (the worker starting the
      // next request) is only that: the page has nothing new to show for it.
      if (data.status) {
        for (const p of pending.values()) { clearTimeout(p.timer); p.timer = quietTimer(); }
        if (data.status.stage !== "run") onStatus?.(data.status);
        return;
      }
      const p = pending.get(data.id);
      if (!p) return;
      pending.delete(data.id);
      clearTimeout(p.timer);
      if (data.error) p.reject(new Error(data.error)); else p.resolve(data);
    };
    worker.onerror = (e) => resetWorker(e.message || "the subject finder failed");
  }
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject, timer: quietTimer() });
    worker.postMessage({ ...message, id }, transfer);
  });
}

// The picture drawn at w x h over white, as model input in a padW x padH frame.
function modelInput(picture, w, h, padW = w, padH = h) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);
  g.imageSmoothingQuality = "high";
  g.drawImage(picture, 0, 0, w, h);
  return toPlanar(g.getImageData(0, 0, w, h).data, w, h, padW, padH);
}

// Starts downloading and starting the models, so Subject only is ready when it's wanted.
export const preloadSubject = () => ask({ type: "load" });

// SlimSAM looks at the whole source picture, once per picture. Reads the picture at once.
// Returns the record { source, pid, rw, rh, ready, done }, `done` the promise of the look.
export function analyseSubject(source) {
  if (analysed?.source === source) return analysed;
  const [rw, rh] = samSize(source.width, source.height);
  const input = modelInput(source, rw, rh, SAM_SIDE, SAM_SIDE);
  const a = { source, pid: ++nextPid, rw, rh, ready: false };
  a.done = ask({ type: "picture", pid: a.pid, input }, [input.buffer]).then(() => { a.ready = true; });
  a.done.catch(() => { if (analysed === a) analysed = null; });
  analysed = a;
  return a;
}

// U2-Netp's guess for a cropped picture (320 x 320, 0..1), once per cropped picture.
// Reads the picture at once.
export function guessSubject(cropped) {
  if (!guesses.has(cropped)) {
    const input = modelInput(cropped, U2_SIDE, U2_SIDE);
    const p = ask({ type: "guess", input }, [input.buffer]).then((d) => stretch(d.prob));
    p.catch(() => guesses.delete(cropped));
    guesses.set(cropped, p);
  }
  return guesses.get(cropped);
}

// Finds the subject in `cropped`, cut from `source` with crop box `crop`, given the user's
// points (source fractions). Resolves { w, h, mask } at workSize, 1 for subject. status hears
// { stage: "download", loaded, total } and { stage: "start" } while the models load, and, when
// there are points, { stage: "wait" } if SlimSAM is still looking at the picture and
// { stage: "trace" } once it has, as the points go to it.
export async function findSubject(source, cropped, crop, points, status) {
  onStatus = status;
  const inside = pointsInCrop(points, crop);
  const [w, h] = workSize(cropped.width, cropped.height);
  // Both read their pictures before anything awaits: drawing.js may close them later.
  const guessing = guessSubject(cropped);
  const a = inside.length ? analyseSubject(source) : null;   // this call's own record of the look
  const full = { x: 0, y: 0, w: U2_SIDE, h: U2_SIDE };
  const guess = resample(await guessing, U2_SIDE, U2_SIDE, full, w, h, 0.5);
  const marked = pointPixels(inside, crop, w, h);
  let mask = guess;
  if (a) {
    if (!a.ready) status?.({ stage: "wait" });
    await a.done;
    status?.({ stage: "trace" });
    const { coords, labels } = samPrompt(withAnchor(inside, guess, w, h, crop), a.rw, a.rh);
    const { masks, scores } = await ask({ type: "select", pid: a.pid, coords, labels });
    const rect = cropInSamMask(crop, a.rw, a.rh), n = SAM_MASK * SAM_MASK;
    const candidates = [0, 1, 2].map((j) => resample(masks.subarray(j * n, (j + 1) * n), SAM_MASK, SAM_MASK, rect, w, h, 0));
    mask = candidates[pickMask(candidates, scores, guess, marked)];
  }
  return { w, h, mask: tidyMask(mask, w, h, undefined, marked) };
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
