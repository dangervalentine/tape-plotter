// Downloads with progress, for the tracing tools' first load (OpenCV.js, the Sketch and Subject
// only models, and their runtime). Works on the page and in a worker. The helpers at the top are
// pure and tested.

// What each tool downloads the first time, with sizes to fall back on when the server doesn't
// say (a compressed response's Content-Length isn't the size of what arrives).
export const TOOL_FILES = {
  sharp: [{ path: "../vendor/opencv.js", bytes: 10378211 }],
  sketch: [
    { path: "../vendor/ort/ort-wasm-simd-threaded.wasm", bytes: 14848852 },
    { path: "../models/informative-drawings-contour.onnx", bytes: 17217765 },
  ],
  // Subject only (subject-worker.js): the runtime, then U2-Netp, SlimSAM's encoder and decoder,
  // in the order the worker expects them.
  subject: [
    { path: "../vendor/ort/ort-wasm-simd-threaded.wasm", bytes: 14848852 },
    { path: "../models/u2netp.onnx", bytes: 4574861 },
    { path: "../models/slimsam-encoder.onnx", bytes: 8882165 },
    { path: "../models/slimsam-decoder.onnx", bytes: 4903810 },
  ],
};
export const toolBytes = (tool) => TOOL_FILES[tool].reduce((a, f) => a + f.bytes, 0);

// "12.4" for 12,400,000 bytes: one decimal, as megabytes (10^6) like a download dialog.
export const fmtMB = (bytes) => (Math.max(0, bytes) / 1e6).toFixed(1);

// Several downloads reported as one: report(loaded, total) after any of them moves. A file
// that turns out bigger than expected raises the total rather than passing 100%.
export function combinedProgress(expected, report) {
  const loaded = expected.map(() => 0), totals = [...expected];
  return (i, bytes, total) => {
    loaded[i] = bytes;
    if (total > 0) totals[i] = total;
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    report(sum(loaded), sum(totals.map((t, k) => Math.max(t, loaded[k]))));
  };
}

// The download's real size when the server gives it and the body isn't compressed, else null.
export function contentLength(headers) {
  if (headers.get("content-encoding")) return null;
  const n = parseInt(headers.get("content-length"), 10);
  return n > 0 ? n : null;
}

// ------------------------------------------------------------------ browser / worker
// Fetches url as an ArrayBuffer, calling onBytes(loaded, total|null) as the bytes arrive.
export async function fetchBytes(url, onBytes) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`couldn't download ${url.split("/").pop()} (${res.status})`);
  const total = contentLength(res.headers);
  if (!res.body) {   // no streaming: one report at the end
    const buf = await res.arrayBuffer();
    onBytes(buf.byteLength, total);
    return buf;
  }
  const reader = res.body.getReader(), chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onBytes(loaded, total);
  }
  const out = new Uint8Array(loaded);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out.buffer;
}

// Downloads a tool's files side by side. onStatus gets { stage: "download", loaded, total }.
export function fetchTool(tool, base, onStatus) {
  const files = TOOL_FILES[tool];
  const update = combinedProgress(files.map((f) => f.bytes), (loaded, total) => onStatus({ stage: "download", loaded, total }));
  update(0, 0, 0);
  return Promise.all(files.map((f, i) => fetchBytes(new URL(f.path, base).href, (n, t) => update(i, n, t))));
}
