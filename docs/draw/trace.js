// Picture -> outline strokes. OpenCV.js finds the edges; strokes.js turns them into pen paths.
import { maskToStrokes } from "./strokes.js";
import { fetchTool } from "./loading.js";
import { toGray, classify, inkMask } from "./lineart.js";

const MAX_SIDE = 1000;   // pixels on the long side: finer than the pen can draw at 7"
let opencv = null;

// OpenCV.js is about 10 MB, so it loads the first time a picture is traced. It is downloaded
// with fetch (so the page can show progress) and run from a blob URL, so it is fetched once.
// This resolves to { cv } rather than cv itself: the OpenCV module has a then() method, and
// passing it straight to resolve() would make the promise wait on it forever. A failed or
// stalled load clears the cached promise so the next picture tries again.
const LOAD_TIMEOUT_MS = 60000;     // to start up once downloaded; the download has no limit
const listeners = new Set();       // status callbacks of every trace waiting on the load
const tell = (s) => listeners.forEach((f) => f(s));
function loadOpenCV() {
  if (!opencv) {
    opencv = (async () => {
      const [bytes] = await fetchTool("sharp", import.meta.url, tell);
      tell({ stage: "start" });
      const url = URL.createObjectURL(new Blob([bytes], { type: "text/javascript" }));
      try {
        return await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("OpenCV.js took too long to start")), LOAD_TIMEOUT_MS);
          const ready = (cv) => { clearTimeout(timer); resolve({ cv }); };
          const fail = (message) => { clearTimeout(timer); reject(new Error(message)); };
          const script = document.createElement("script");
          script.src = url;
          script.onerror = () => fail("couldn't start OpenCV.js");
          script.onload = () => {
            const cv = window.cv;
            if (!cv) fail("OpenCV.js didn't start");
            else if (cv instanceof Promise) cv.then(ready, (e) => fail("OpenCV.js didn't start: " + (e?.message || e)));
            else if (cv.Mat) ready(cv);
            else cv.onRuntimeInitialized = () => ready(cv);
          };
          document.head.appendChild(script);
        });
      } finally {
        URL.revokeObjectURL(url);
      }
    })();
    opencv.catch(() => { opencv = null; });
  }
  return opencv;
}

// OpenCV, loading it the first time, as { cv }: never cv on its own from an async function,
// which would wait on cv's then() forever (see loadOpenCV). status(s) hears the download and
// start-up while it loads. Shared with subject.js.
export async function getOpenCV(status) {
  if (status) listeners.add(status);
  try { return await loadOpenCV(); }
  finally { if (status) listeners.delete(status); }
}

// picture: anything drawImage accepts (an ImageBitmap here). detail 0..100, cleanup in pixels.
// Returns { w, h, strokes } with strokes in the scaled picture's pixels.
// status(s) hears { stage: "download", loaded, total }, { stage: "start" } and { stage: "trace" }.
// Line art skips edge detection (and so never needs OpenCV): its ink is traced directly, see
// lineart.js. The result says which way it went: { w, h, strokes, lineArt }.
// photo: true skips the line-art check. A photo's subject cut out on white (subject.js) is
// mostly white paper, so it would pass for line art and be traced as one dark blob.
export async function imageToStrokes(picture, { detail, cleanup, status, photo = false }) {
  const k = Math.min(1, MAX_SIDE / Math.max(picture.width, picture.height));
  const w = Math.max(1, Math.round(picture.width * k)), h = Math.max(1, Math.round(picture.height * k));
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);   // transparent PNGs trace against white
  g.drawImage(picture, 0, 0, w, h);

  const grey = toGray(g.getImageData(0, 0, w, h).data, w * h);
  const { lineArt, threshold } = photo ? { lineArt: false } : classify(grey);
  if (lineArt) {
    status?.({ stage: "trace" });
    return { w, h, lineArt, strokes: maskToStrokes({ w, h, data: inkMask(grey, threshold) }, { minLength: cleanup, epsilon: 1 }) };
  }

  const { cv } = await getOpenCV(status);
  status?.({ stage: "trace" });

  const src = cv.imread(canvas), gray = new cv.Mat(), even = new cv.Mat(), edges = new cv.Mat();
  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    if (cv.CLAHE) {                                 // even out contrast, locally
      const clahe = new cv.CLAHE(2.0, new cv.Size(8, 8));
      clahe.apply(gray, even);
      clahe.delete();
    } else {
      cv.equalizeHist(gray, even);
    }
    cv.GaussianBlur(even, even, new cv.Size(5, 5), 0);
    const high = 220 - 1.9 * detail;                // Detail 0..100 -> Canny threshold 220..30
    cv.Canny(even, edges, high / 2.5, high);
    const data = new Uint8Array(w * h);
    for (let i = 0; i < data.length; i++) data[i] = edges.data[i] ? 1 : 0;
    return { w, h, lineArt: false, strokes: maskToStrokes({ w, h, data }, { minLength: cleanup, epsilon: 1 }) };
  } finally {
    src.delete(); gray.delete(); even.delete(); edges.delete();
  }
}
