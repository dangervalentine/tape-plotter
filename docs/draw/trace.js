// Picture -> outline strokes. OpenCV.js finds the edges; strokes.js turns them into pen paths.
import { maskToStrokes } from "./strokes.js";

const MAX_SIDE = 1000;   // pixels on the long side: finer than the pen can draw at 7"
let opencv = null;

// OpenCV.js is about 10 MB, so it loads the first time a picture is traced. This resolves to
// { cv } rather than cv itself: the OpenCV module has a then() method, and passing it straight
// to resolve() would make the promise wait on it forever. A failed or stalled load clears the
// cached promise so the next picture tries again.
const LOAD_TIMEOUT_MS = 60000;
function loadOpenCV() {
  if (!opencv) {
    opencv = new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail("OpenCV.js took too long to load"), LOAD_TIMEOUT_MS);
      function fail(message) { clearTimeout(timer); opencv = null; reject(new Error(message)); }
      const ready = (cv) => { clearTimeout(timer); resolve({ cv }); };
      const script = document.createElement("script");
      script.src = new URL("../vendor/opencv.js", import.meta.url).href;
      script.onerror = () => fail("couldn't load OpenCV.js");
      script.onload = () => {
        const cv = window.cv;
        if (!cv) fail("OpenCV.js didn't start");
        else if (cv instanceof Promise) cv.then(ready, (e) => fail("OpenCV.js didn't start: " + (e?.message || e)));
        else if (cv.Mat) ready(cv);
        else cv.onRuntimeInitialized = () => ready(cv);
      };
      document.head.appendChild(script);
    });
  }
  return opencv;
}

// picture: anything drawImage accepts (an ImageBitmap here). detail 0..100, cleanup in pixels.
// Returns { w, h, strokes } with strokes in the scaled picture's pixels.
export async function imageToStrokes(picture, { detail, cleanup }) {
  const { cv } = await loadOpenCV();
  const k = Math.min(1, MAX_SIDE / Math.max(picture.width, picture.height));
  const w = Math.max(1, Math.round(picture.width * k)), h = Math.max(1, Math.round(picture.height * k));
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);   // transparent PNGs trace against white
  g.drawImage(picture, 0, 0, w, h);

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
    return { w, h, strokes: maskToStrokes({ w, h, data }, { minLength: cleanup, epsilon: 1 }) };
  } finally {
    src.delete(); gray.delete(); even.delete(); edges.delete();
  }
}
