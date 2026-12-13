// Runs the Sketch line-drawing model off the main thread (module worker, see sketch.js).
// ONNX Runtime Web, WebAssembly build. GitHub Pages can't send the headers that multi-threaded
// WebAssembly needs, so it runs single-threaded.
import * as ort from "../vendor/ort/ort.wasm.bundle.min.mjs";
import { fetchTool } from "./loading.js";

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL("../vendor/ort/", import.meta.url).href;

let session = null;

// The runtime and the model are downloaded here, not by ONNX Runtime, so the page can show
// how far along they are. Both are handed over as bytes, so nothing is fetched twice.
async function createSession() {
  const [wasm, model] = await fetchTool("sketch", import.meta.url, (s) => self.postMessage({ status: s }));
  self.postMessage({ status: { stage: "start" } });
  ort.env.wasm.wasmBinary = wasm;
  return ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ["wasm"] });
}

// Message in: { id, input: Float32Array (planar RGB 0..1), w, h }.
// Messages out: { status: { stage, loaded?, total? } } while loading and running, then
// { id, output: Float32Array (0..1, lines near 0), w, h } or { id, error }.
self.onmessage = async ({ data: { id, input, w, h } }) => {
  try {
    session ??= createSession();
    const s = await session;
    self.postMessage({ status: { stage: "trace" } });
    const result = await s.run({ input: new ort.Tensor("float32", input, [1, 3, h, w]) });
    const out = result.output;
    self.postMessage({ id, output: out.data, w: out.dims[3], h: out.dims[2] }, [out.data.buffer]);
  } catch (e) {
    session = null;   // let the next picture try loading again
    self.postMessage({ id, error: e.message || String(e) });
  }
};
