// Sketch style: the informative-drawings "contour" model draws the picture as line art, which
// strokes.js then traces like an edge mask. The model runs in a Web Worker (sketch-worker.js)
// so the page stays responsive. The helpers at the top are pure and tested in Node.
import { maskToStrokes } from "./strokes.js";

// Detail 0..100 -> the model's input size (long side, px). Bigger gives finer lines but is
// slower: single-threaded WebAssembly takes several seconds at 512 px.
export const detailToLongSide = (detail) => Math.round((384 + detail * 3.84) / 4) * 4;

// Scale w x h so the long side is longSide, both sides a multiple of 4 (the model needs that).
export function sketchSize(w, h, longSide) {
  const k = longSide / Math.max(w, h);
  const side = (v) => Math.max(4, Math.round((v * k) / 4) * 4);
  return [side(w), side(h)];
}

// Canvas RGBA bytes -> the model's input: planar R, G, B floats in 0..1.
export function rgbaToInput(rgba, w, h) {
  const n = w * h, out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    out[i] = rgba[4 * i] / 255;
    out[n + i] = rgba[4 * i + 1] / 255;
    out[2 * n + i] = rgba[4 * i + 2] / 255;
  }
  return out;
}

// The model draws dark lines (near 0) on white (near 1): below the threshold is a line pixel.
export function outputToMask(output, threshold = 0.5) {
  const mask = new Uint8Array(output.length);
  for (let i = 0; i < output.length; i++) mask[i] = output[i] < threshold ? 1 : 0;
  return mask;
}

// ------------------------------------------------------------------ browser only
// How long the worker may go quiet. Download progress counts as news, so a slow connection
// gets as long as the download takes.
const MODEL_TIMEOUT_MS = 120000;
let worker = null, nextId = 0;
const pending = new Map();         // id -> { resolve, reject, timer }
let onStatus = null;               // the latest caller's status callback
const quietTimer = () => setTimeout(() => resetWorker("the Sketch model took too long"), MODEL_TIMEOUT_MS);

// Fails every run in flight and throws the worker away, so the next run starts a fresh one.
function resetWorker(message) {
  worker?.terminate();
  worker = null;
  for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error(message)); }
  pending.clear();
}

function runModel(input, w, h) {
  if (!worker) {
    worker = new Worker(new URL("./sketch-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      if (data.status) {
        for (const p of pending.values()) { clearTimeout(p.timer); p.timer = quietTimer(); }
        onStatus?.(data.status);
        return;
      }
      const p = pending.get(data.id);
      if (!p) return;   // a run that already timed out
      pending.delete(data.id);
      clearTimeout(p.timer);
      if (data.error) p.reject(new Error(data.error)); else p.resolve(data);
    };
    worker.onerror = (e) => resetWorker(e.message || "the Sketch model failed");
  }
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject, timer: quietTimer() });
    worker.postMessage({ id, input, w, h }, [input.buffer]);
  });
}

// Model results for the current picture, by input size, so Clean up re-traces instantly.
// It holds promises, so a second request for a size that is still running waits for that run
// instead of starting another. A new picture clears it, so a run for an old picture that
// finishes late never lands in the new picture's cache.
let cachedPicture = null;
const cache = new Map();   // longSide -> Promise<{ w, h, mask }>

async function sketchMask(picture, longSide) {
  // Everything up to runModel is synchronous, so the picture is read before anything awaits
  // (drawing.js may close the old ImageBitmap once it is replaced).
  const [w, h] = sketchSize(picture.width, picture.height, longSide);
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);   // transparent PNGs draw against white
  g.drawImage(picture, 0, 0, w, h);
  const input = rgbaToInput(g.getImageData(0, 0, w, h).data, w, h);
  const { output, w: ow, h: oh } = await runModel(input, w, h);
  return { w: ow, h: oh, mask: outputToMask(output) };
}

// Same contract as trace.js's imageToStrokes: resolves { w, h, strokes } in model pixels.
// status(s) hears { stage: "download", loaded, total }, { stage: "start" } and { stage: "trace" }.
export async function imageToSketchStrokes(picture, { detail, cleanup, status }) {
  if (picture !== cachedPicture) { cache.clear(); cachedPicture = picture; }
  onStatus = status || null;
  const longSide = detailToLongSide(detail);
  let result = cache.get(longSide);
  if (result) status?.({ stage: "trace" });
  else {
    result = sketchMask(picture, longSide);
    cache.set(longSide, result);
    // A failed run isn't kept, so trying again re-runs the model.
    result.catch(() => { if (cache.get(longSide) === result) cache.delete(longSide); });
  }
  const { w, h, mask } = await result;
  return { w, h, strokes: maskToStrokes({ w, h, data: mask }, { minLength: cleanup, epsilon: 1 }) };
}
