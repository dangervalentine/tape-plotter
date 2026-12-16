// Runs Subject only's models off the main thread (module worker, see subject.js): U2-Netp,
// which guesses the subject, and SlimSAM (encoder + decoder), which selects it from points.
// ONNX Runtime Web, WebAssembly, single-threaded like sketch-worker.js. Requests run one at a
// time, in the order they arrive, so the page decides what goes first.
import * as ort from "../vendor/ort/ort.wasm.bundle.min.mjs";
import { fetchTool } from "./loading.js";

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL("../vendor/ort/", import.meta.url).href;

let sessions = null;   // Promise of { u2, encoder, decoder }
let picture = null;    // { pid, embedding: Promise of the encoder's outputs }
let latestPid = null;  // the newest picture asked for: older ones waiting in the queue are skipped

// Downloaded here, not by ONNX Runtime, so the page can show progress (see sketch-worker.js).
async function createSessions() {
  const [wasm, u2, encoder, decoder] = await fetchTool("subject", import.meta.url, (s) => self.postMessage({ status: s }));
  self.postMessage({ status: { stage: "start" } });
  ort.env.wasm.wasmBinary = wasm;
  const make = (bytes) => ort.InferenceSession.create(new Uint8Array(bytes), { executionProviders: ["wasm"] });
  return { u2: await make(u2), encoder: await make(encoder), decoder: await make(decoder) };
}
function getSessions() {
  if (!sessions) {
    const p = createSessions();
    sessions = p;
    p.catch(() => { if (sessions === p) sessions = null; });   // the next request tries again
  }
  return sessions;
}

const handlers = {
  // { type: "load" }: download and start the models.
  async load() {
    await getSessions();
    return {};
  },
  // { type: "picture", pid, input }: SlimSAM looks at the whole picture (input: planar,
  // 3 x 1024 x 1024). Kept for this pid's "select" requests. If a newer picture arrived while
  // this one waited its turn, the encoder (several seconds) isn't run for it.
  async picture({ pid, input }) {
    if (pid !== latestPid) throw new Error("superseded");
    const s = await getSessions();
    const embedding = s.encoder.run({ pixel_values: new ort.Tensor("float32", input, [1, 3, 1024, 1024]) });
    picture = { pid, embedding };
    embedding.catch(() => { if (picture?.pid === pid) picture = null; });
    await embedding;
    return {};
  },
  // { type: "guess", input }: U2-Netp's guess (input: planar, 3 x 320 x 320).
  // Out: { prob } 320 x 320, not yet stretched.
  async guess({ input }) {
    const s = await getSessions();
    const out = await s.u2.run({ [s.u2.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, 320, 320]) });
    return { prob: out[s.u2.outputNames[0]].data };
  },
  // { type: "select", pid, coords, labels }: SlimSAM's masks for the points.
  // Out: { masks } 3 x 256 x 256 logits (subject above 0), { scores } its 3 ratings.
  async select({ pid, coords, labels }) {
    const s = await getSessions();
    if (picture?.pid !== pid) throw new Error("SlimSAM hasn't looked at this picture");
    const e = await picture.embedding, n = labels.length;
    const out = await s.decoder.run({
      input_points: new ort.Tensor("float32", coords, [1, 1, n, 2]),
      input_labels: new ort.Tensor("int64", BigInt64Array.from(labels, BigInt), [1, 1, n]),
      image_embeddings: e.image_embeddings,
      image_positional_embeddings: e.image_positional_embeddings,
    });
    return { masks: out.pred_masks.data, scores: out.iou_scores.data };
  },
};

// Messages in: { id, type, ... } as above. Out: { status } while loading, then { id, ...result }
// or { id, error }. Each request starts with { status: { stage: "run" } }, so the page knows
// the worker is still going while requests queue up behind a slow one.
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  if (data.type === "picture") latestPid = data.pid;
  queue = queue.then(async () => {
    self.postMessage({ status: { stage: "run" } });
    try {
      self.postMessage({ id: data.id, ...(await handlers[data.type](data)) });
    } catch (e) {
      self.postMessage({ id: data.id, error: e.message || String(e) });
    }
  });
};
