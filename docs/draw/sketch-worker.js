// Runs the Sketch line-drawing model off the main thread (module worker, see sketch.js).
// ONNX Runtime Web, WebAssembly build. GitHub Pages can't send the headers that multi-threaded
// WebAssembly needs, so it runs single-threaded.
import * as ort from "../vendor/ort/ort.wasm.bundle.min.mjs";

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL("../vendor/ort/", import.meta.url).href;
const MODEL_URL = new URL("../models/informative-drawings-contour.onnx", import.meta.url).href;

let session = null;

// Message in: { id, input: Float32Array (planar RGB 0..1), w, h }.
// Message out: { id, output: Float32Array (0..1, lines near 0), w, h } or { id, error }.
self.onmessage = async ({ data: { id, input, w, h } }) => {
  try {
    session ??= ort.InferenceSession.create(MODEL_URL, { executionProviders: ["wasm"] });
    const s = await session;
    const result = await s.run({ input: new ort.Tensor("float32", input, [1, 3, h, w]) });
    const out = result.output;
    self.postMessage({ id, output: out.data, w: out.dims[3], h: out.dims[2] }, [out.data.buffer]);
  } catch (e) {
    session = null;   // let the next picture try loading again
    self.postMessage({ id, error: e.message || String(e) });
  }
};
