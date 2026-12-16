// The Drawing tab: picture -> outline strokes -> rows of tape -> label maker.
// index.html owns the USB connection and exposes it as window.labelMaker.
import { imageToStrokes } from "./trace.js";
import { imageToSketchStrokes } from "./sketch.js";
import { buildJob, fitToRows, MAX_WIDTH_IN, MIN_LONG_SIDE_IN, MAX_OVERLAP, DEFAULT_OVERLAP_STEPS, Y_DRAW, DOT_MS } from "./layout.js";
import { imageDots, pictureTone } from "./stipple.js";
import { drawStrips, drawAssembled } from "./preview.js";
import { runJob, stopBoard } from "./plot.js";
import { fmtMB } from "./loading.js";
import { FULL, HANDLES, isFull, dragCrop, cropPixels } from "./crop.js";
import { findSubject, cutOut, maskCanvas, preloadSubject, analyseSubject, guessSubject } from "./subject.js";
import {
  loadCalibration, saveCalibration, calibrationFrom, effectiveXStepsPerInch, boxCommands, toInches, CAL_LIMITS, within,
} from "./calibrate.js";

const lm = window.labelMaker;
const $ = (id) => document.getElementById(id);
const SETTINGS_KEY = "lm-drawing";
// longSideIn is the drawing's longest side: by default it fits in a 4" box. Small cartoons and
// logos rarely need more, and a smaller drawing is fewer, shorter strips.
// vAlign places the drawing up or down in its rows: -1 top, 0 centred, 1 bottom.
// shading (0..100, 0 off) adds the picture's tones as pen dots, in `tones` clearly different
// densities taken from the picture's own range (stipple.js toneBands); penMm is the pen tip's width,
// which spaces the dots and sets the preview's line width; dotMs is how long each dot is pressed.
const DEFAULTS = {
  style: "sharp", detail: 50, cleanup: 12, longSideIn: 4, rotate: "auto", overlapSteps: DEFAULT_OVERLAP_STEPS, vAlign: 0, diameterIn: 3.2, view: "strips",
  shading: 0, tones: "4", penMm: 0.5, dotMs: DOT_MS,
};
// What a saved setting may be: a list of choices, or a number range. Anything else (an old
// version's value, a hand-edited one) falls back to the default.
const ALLOWED = {
  style: ["sharp", "sketch"], tones: ["2", "3", "4", "5"], rotate: ["auto", "off", "90"], view: ["strips", "assembled"],
  detail: [0, 100], cleanup: [0, 60], longSideIn: [MIN_LONG_SIDE_IN, MAX_WIDTH_IN], overlapSteps: [0, Math.round(MAX_OVERLAP * Y_DRAW)], vAlign: [-1, 1], diameterIn: [3.1, 12],
  shading: [0, 100], penMm: [0.2, 2], dotMs: [20, 500],
};
const LONG_ROW_SECONDS = 30 * 60;
const SHRINK_HINT_MAX = 0.15;   // offer "shrink to fit one row fewer" up to this much smaller
const PREVIEW_EVERY_MS = 250;   // redraw the preview at most 4 times a second while printing

let settings = loadSettings();
let cal = loadCalibration();
let source = null;    // ImageBitmap: the picture as added
let crop = { ...FULL }; // the part of source to draw, in fractions of it (crop.js)
let cropped = null;   // ImageBitmap: source cropped
let croppedAt = null; // the crop box cropped was cut with
let picture = null;   // ImageBitmap: what is traced: cropped, or its subject cut out
let retired = [];     // replaced ImageBitmaps, closed once nothing is using them
// Subject only (subject.js). points are the user's clicks, { kind: "keep" | "remove", u, v },
// in fractions of source, so they survive a new crop. mask is the last subject found, for the
// thumbnail, with the crop box it was found in.
let subject = { on: false, mode: "crop", points: [], mask: null, maskAt: null };
let traced = null;    // { w, h, strokes } in picture pixels
let tone = null;      // { w, h, gray } of the picture, for shading (stipple.js)
let job = null;       // from buildJob
let printing = false, stopRequested = false, progress = null;
let printingJob = null;   // the job being printed: job itself may change (a trace finishing late)
let lastAnnounced = null; // the progress text's last spoken state
let ignoreStopUntil = 0;  // a click aimed at Continue can land on Stop as the layout shifts
const STOP_GUARD_MS = 600;
let stopReply = null;     // the Stop button's STOP, until the board answers STOPPED

function validSetting(key, v) {
  const allowed = ALLOWED[key];
  if (typeof v !== typeof DEFAULTS[key]) return false;
  if (typeof v === "number") return Number.isFinite(v) && v >= allowed[0] && v <= allowed[1];
  return allowed.includes(v);
}
function loadSettings() {
  const out = { ...DEFAULTS };
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    for (const key of Object.keys(DEFAULTS)) if (validSetting(key, saved?.[key])) out[key] = saved[key];
  } catch {}
  return out;
}
// Settings the sample drawing shows differently, with the user's own values held aside: they
// are what gets saved, and they come back when the user adds a picture of their own.
let sampleKept = {};
function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...settings, ...sampleKept })); } catch {}
}
const inch = (v) => `${+v.toFixed(2)}"`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// ------------------------------------------------------------------ picture -> job
async function loadPicture(file, { sample = false } = {}) {
  if (printing || !file) return;
  if (!file.type.startsWith("image/")) {
    showDropMessage("That isn't a picture. Choose a PNG, JPG or WebP.");
    return;
  }
  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { showDropMessage("Couldn't read that picture. Try a PNG, JPG or WebP."); return; }
  // A print started while it was decoding, or the user's own picture arrived before the sample.
  if (printing || (sample && source)) { bitmap.close(); return; }
  if (!sample) leaveSample();
  if (source) retired.push(source);
  source = bitmap;
  crop = { ...FULL };
  cropRun++;   // a crop of the old picture still being made is no longer wanted
  subjectRun++;
  subject = { on: false, mode: "crop", points: [], mask: null, maskAt: null };
  showSubject();
  pictureName = file.name || "Pasted picture";
  showDropMessage("");
  showPictureZone();
  await applyCrop();   // the whole picture, for now
  prepareSubject();
  if (sample && picture && source === bitmap) { fitSampleToRows(); showSize(); replan(); }
}

// The picture to trace has changed (a new one, or a new crop): forget the old drawing now, so
// if the new one fails to trace nothing stale is printable.
function usePicture(bitmap) {
  if (picture === bitmap) return;
  if (picture) retired.push(picture);
  picture = bitmap;
  try { tone = pictureTone(bitmap); } catch (e) { tone = null; lm.log("! shading: " + e.message); }
  traced = null; job = null;
  showSize();
  render();
  retrace();
}

// ------------------------------------------------------------------ crop
// The crop box is dragged over the thumbnail (it moves at once) and the picture is cut and
// re-traced when the drag ends. Arrow keys move the focused handle, or the whole box, and
// re-trace once they stop for a moment. The drawing keeps its size: a crop zooms in.
const KEY_STEP = 0.01, KEY_STEP_BIG = 0.1, KEY_SETTLE_MS = 400;
const HANDLE_NAME = { nw: "top-left corner", n: "top edge", ne: "top-right corner", e: "right edge",
  se: "bottom-right corner", s: "bottom edge", sw: "bottom-left corner", w: "left edge" };
let cropRun = 0, cropsRunning = 0, cropKeyTimer = null;

async function applyCrop() {
  if (!source || printing) return;
  const run = ++cropRun, src = source, at = { ...crop };
  const { sx, sy, sw, sh } = cropPixels(at, src.width, src.height);
  cropsRunning++;
  let bitmap = null;
  try { bitmap = await createImageBitmap(src, sx, sy, sw, sh); }
  catch (e) { lm.log("! crop: " + e.message); }
  finally { cropsRunning--; }
  if (bitmap && (run !== cropRun || src !== source || printing)) { bitmap.close(); bitmap = null; }
  if (bitmap) {
    if (cropped) retired.push(cropped);
    cropped = bitmap;
    croppedAt = at;
    await updatePicture();
  }
  closeRetiredPictures();
}

// ------------------------------------------------------------------ subject only
// The models run each time the cropped picture, the points or the toggle change. Points are
// clicked on the thumbnail in Keep or Remove mode; the crop box steps aside meanwhile.
// They download the first time Drawing mode shows, and each picture is looked at as soon as
// it's added there, so Subject only is usually ready by the time it's ticked.
let subjectRun = 0, subjectsRunning = 0, subjectPreloaded = false;
const CLICK_SLOP_PX = 6;   // a click on the thumbnail may move less than this (CSS pixels)

function prepareSubject() {
  if ($("drawing").hidden) return;
  if (!subjectPreloaded) {
    subjectPreloaded = true;
    preloadSubject().catch((e) => { subjectPreloaded = false; lm.log("! subject finder: " + (e.message || e)); });
  }
  // U2-Netp first: the worker runs requests in order, and SlimSAM's look takes several seconds.
  // Both read their pictures at once, which can throw.
  try {
    if (cropped) guessSubject(cropped).catch(() => {});
    if (source) analyseSubject(source).done.catch(() => {});
  } catch (e) {
    lm.log("! subject finder: " + (e.message || e));
  }
}

async function updatePicture() {
  const base = cropped, at = croppedAt;
  if (!base) return;
  const run = ++subjectRun;
  if (!subject.on) {
    subjectStatus("");
    usePicture(base);
    drawThumb();
    return;
  }
  subjectsRunning++;
  let finished = false;
  subjectStatus("Finding the subject…");
  try {
    // Downloads go on after one of them fails: their progress mustn't cover the error.
    const found = await findSubject(source, base, at, subject.points, (st) => { if (run === subjectRun && !finished) subjectLoading(st); });
    if (run !== subjectRun || base !== cropped) return;
    const cut = await cutOut(base, found);
    if (run !== subjectRun || base !== cropped || printing) { cut.close(); return; }
    subject.mask = found;
    subject.maskAt = at;
    subject.maskView = null;
    const kept = found.mask.reduce((a, v) => a + v, 0) / found.mask.length;
    // A Keep point may pick out something small on purpose: only hint when there's none.
    const hint = kept < 0.01 && !subject.points.some((p) => p.kind === "keep");
    subjectStatus(hint ? "Found almost nothing: click the subject in Keep mode." : "");
    usePicture(cut);
    drawThumb();
  } catch (e) {
    if (run !== subjectRun) return;
    subjectStatus("Couldn't find the subject: " + (e.message || e));
    lm.log("! subject: " + (e.message || e));
    // The last cut-out is of another crop: trace the plain cropped picture rather than leave
    // that one printable.
    const was = subject.maskAt;
    if (base === cropped && (!was || ["x", "y", "w", "h"].some((k) => was[k] !== at[k]))) {
      usePicture(base);
      drawThumb();
    }
  } finally {
    finished = true;
    subjectsRunning--;
    closeRetiredPictures();
  }
}

function subjectStatus(text) { $("subjectStatus").textContent = text; }
function subjectLoading(st) {
  if (st.stage === "download") subjectStatus(`Downloading the subject finder · ${fmtMB(st.loaded)} of ${fmtMB(st.total)} MB`);
  else if (st.stage === "start") subjectStatus("Starting the subject finder");
  else if (st.stage === "wait") subjectStatus("Getting ready to select…");
  else subjectStatus("Finding the subject…");
}

function showSubject() {
  $("subjectBox").hidden = !source;
  $("subjectOn").checked = subject.on;
  $("subjectTools").hidden = !subject.on;
  $("markSeg").querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.value === subject.mode)));
  $("crop").classList.toggle("pointing", subject.on && subject.mode !== "crop");
  $("markUndo").disabled = printing || !subject.points.length;
  $("markClear").disabled = printing || !subject.points.length;
  if (!subject.on) subjectStatus("");
}

function bindSubject() {
  $("subjectOn").addEventListener("change", () => {
    if (printing) return;
    subject.on = $("subjectOn").checked;
    if (!subject.on) subject.mode = "crop";
    showSubject();
    updatePicture();
  });
  $("markSeg").querySelectorAll("button").forEach((b) => {
    b.onclick = () => { subject.mode = b.dataset.value; showSubject(); };
  });
  const pointsChanged = () => { showSubject(); drawThumb(); updatePicture(); };
  $("markUndo").onclick = () => { if (!printing) { subject.points.pop(); pointsChanged(); } };
  $("markClear").onclick = () => { if (!printing) { subject.points = []; pointsChanged(); } };

  // A click in Keep or Remove mode adds a point there, when the pointer comes up near where it
  // went down (a drag, or a touch the browser takes for a scroll, adds nothing).
  const box = $("crop");
  let press = null;   // { id, x, y }
  box.addEventListener("pointerdown", (e) => {
    if (!subject.on || subject.mode === "crop" || printing || !source || e.button !== 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();   // not a crop drag
    press = { id: e.pointerId, x: e.clientX, y: e.clientY };
    box.setPointerCapture(e.pointerId);
  }, true);
  box.addEventListener("pointerup", (e) => {
    if (!press || e.pointerId !== press.id) return;
    const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    press = null;
    if (moved >= CLICK_SLOP_PX || !subject.on || subject.mode === "crop" || printing || !source) return;
    const r = $("dropThumb").getBoundingClientRect();
    const u = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const v = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    subject.points.push({ kind: subject.mode, u, v });
    pointsChanged();
  });
  box.addEventListener("pointercancel", (e) => { if (press && e.pointerId === press.id) press = null; });
}


function buildCropHandles() {
  const rect = $("cropRect");
  for (const h of HANDLES) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "crop-h" + (h === "n" || h === "s" ? " edge-ns" : h === "e" || h === "w" ? " edge-ew" : "");
    b.dataset.handle = h;
    b.setAttribute("aria-label", `Crop: ${HANDLE_NAME[h]}. Arrow keys move it, Shift for bigger steps`);
    // Where on the box it sits, in percent of the box
    b.style.left = (h.includes("w") ? 0 : h.includes("e") ? 100 : 50) + "%";
    b.style.top = (h.includes("n") ? 0 : h.includes("s") ? 100 : 50) + "%";
    rect.appendChild(b);
  }
}

function showCrop() {
  const rect = $("cropRect");
  rect.style.left = crop.x * 100 + "%";
  rect.style.top = crop.y * 100 + "%";
  rect.style.width = crop.w * 100 + "%";
  rect.style.height = crop.h * 100 + "%";
  $("cropReset").hidden = isFull(crop);
  drawThumb();
}

// The smallest box: 5% of the picture, but never under 16 screen pixels.
function minCrop() {
  const c = $("dropThumb");
  return [Math.max(0.05, 16 / (c.clientWidth || 1)), Math.max(0.05, 16 / (c.clientHeight || 1))];
}

function bindCrop() {
  buildCropHandles();
  const box = $("crop");
  let drag = null;   // { id, handle, start, x, y, w, h }
  box.addEventListener("pointerdown", (e) => {
    const handle = e.target.closest("[data-handle]")?.dataset.handle;
    if (!handle || printing || !source || e.button !== 0) return;
    e.preventDefault();
    const r = $("dropThumb").getBoundingClientRect();
    drag = { id: e.pointerId, handle, start: { ...crop }, x: e.clientX, y: e.clientY, w: r.width, h: r.height };
    box.setPointerCapture(e.pointerId);
  });
  box.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    crop = dragCrop(drag.start, drag.handle, (e.clientX - drag.x) / drag.w, (e.clientY - drag.y) / drag.h, ...minCrop());
    showCrop();
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const moved = ["x", "y", "w", "h"].some((k) => crop[k] !== drag.start[k]);
    drag = null;
    if (moved) applyCrop();
  };
  box.addEventListener("pointerup", end);
  box.addEventListener("pointercancel", end);
  box.addEventListener("keydown", (e) => {
    const handle = e.target.dataset?.handle;
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!handle || !dir || printing || !source) return;
    e.preventDefault();
    const step = e.shiftKey ? KEY_STEP_BIG : KEY_STEP;
    crop = dragCrop(crop, handle, dir[0] * step, dir[1] * step, ...minCrop());
    showCrop();
    clearTimeout(cropKeyTimer);
    cropKeyTimer = setTimeout(applyCrop, KEY_SETTLE_MS);
  });
  $("cropReset").onclick = () => {
    if (printing || isFull(crop)) return;
    crop = { ...FULL };
    showCrop();
    applyCrop();
    $("cropRect").focus();   // the button hides itself
  };
}

// ------------------------------------------------------------------ picture zone
// Empty: an icon, "Add a picture" and a Choose button. Loaded: a thumbnail of the picture, its
// name and a Replace button. Either way the file input covers the whole zone (see .drop in
// index.html), so the buttons are drawn under it and every click lands on the input.
let pictureName = "";
const THUMB_MAX_H = 200;
const CROPPED_AWAY = "rgb(1 22 39 / 0.62)";   // over what the crop leaves out
const THUMB_KEEP = "#7fdbca", THUMB_REMOVE = "#ef5350";   // points on the thumbnail
const POINT_PX = 5;   // a point's radius on screen
function showPictureZone() {
  const loaded = !!source;
  $("drop").dataset.state = loaded ? "loaded" : "empty";
  $("dropIcon").style.display = loaded ? "none" : "";
  $("crop").hidden = !loaded;
  $("dropTitle").textContent = loaded ? pictureName : "Add a picture";
  $("dropBtn").textContent = loaded ? "Replace" : "Choose a picture";
  $("dropText").textContent = loaded ? "Drag the picture's edges to crop it · or drop or paste another picture"
    : "or drop it here · paste with Ctrl+V · PNG, JPG or WebP";
  $("pictureFile").setAttribute("aria-label", loaded ? `Replace the picture (${pictureName})` : "Choose a picture to draw");
  if (loaded) showCrop();
}
// The thumbnail shows the whole picture as added, fitting the zone's width and THUMB_MAX_H,
// drawn at the screen's pixel density, with what the crop leaves out darkened.
function drawThumb() {
  const canvas = $("dropThumb"), zone = $("drop");
  if (!source || $("drawing").hidden) return;   // no width to measure while the tab is hidden
  const pad = parseFloat(getComputedStyle(zone).paddingLeft) || 0;
  const maxW = Math.max(40, zone.clientWidth - 2 * pad);
  const scale = Math.min(maxW / source.width, THUMB_MAX_H / source.height);
  const w = Math.max(1, Math.round(source.width * scale)), h = Math.max(1, Math.round(source.height * scale));
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.round(w * dpr), ch = Math.round(h * dpr);
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
  canvas.style.width = w + "px"; canvas.style.height = h + "px";
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.clearRect(0, 0, cw, ch);
  ctx.drawImage(source, 0, 0, cw, ch);
  if (!isFull(crop)) {
    ctx.fillStyle = CROPPED_AWAY;
    ctx.beginPath();
    ctx.rect(0, 0, cw, ch);
    ctx.rect(crop.x * cw, crop.y * ch, crop.w * cw, crop.h * ch);
    ctx.fill("evenodd");
  }
  if (!subject.on) return;
  // What the subject leaves out, darkened more than what the crop leaves out, so the subject
  // stands out even in a dark photo
  const m = subject.mask, at = subject.maskAt;
  if (m && at && ["x", "y", "w", "h"].every((k) => at[k] === crop[k])) {
    subject.maskView ??= maskCanvas(m, [1, 22, 39, 220], 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(subject.maskView, at.x * cw, at.y * ch, at.w * cw, at.h * ch);
  }
  // The points: keep in the pen's colour, remove in red, ringed in white to show on any photo
  for (const p of subject.points) {
    ctx.beginPath();
    ctx.arc(p.u * cw, p.v * ch, POINT_PX * dpr, 0, 2 * Math.PI);
    ctx.fillStyle = p.kind === "keep" ? THUMB_KEEP : THUMB_REMOVE;
    ctx.fill();
    ctx.lineWidth = 1.5 * dpr;
    ctx.strokeStyle = "#fff";
    ctx.stroke();
  }
}
function showDropMessage(text) {
  $("dropMsg").textContent = text;
  $("dropMsg").hidden = !text;
}

let traceTimer = null, tracePending = false, traceRun = 0, tracesRunning = 0;
const tracing = () => tracePending || tracesRunning > 0 || subjectsRunning > 0;
function retrace() {
  clearTimeout(traceTimer);
  tracePending = true;
  $("drawConfirm").hidden = true;   // the job is about to change: ask again
  traceTimer = setTimeout(async () => {
    tracePending = false;
    if (!picture) return;
    const run = ++traceRun;
    const sketch = settings.style === "sketch";
    startLoading(sketch ? "sketch" : "sharp");
    tracesRunning++;
    try {
      const status = (st) => { if (run === traceRun) loadingStatus(st); };
      // A cut-out subject is a photo on white: trace.js mustn't take it for line art
      const options = { detail: settings.detail, cleanup: settings.cleanup, status, photo: picture !== cropped };
      const t = await (sketch ? imageToSketchStrokes(picture, options) : imageToStrokes(picture, options));
      if (run !== traceRun) return;   // a newer slider position or picture has started
      endLoading();
      traced = t;
      replan();
    } catch (e) {
      if (run !== traceRun) return;   // a stale run's error is no longer news
      traced = null; job = null;
      render();
      failLoading(e.message);
      lm.log("! " + e.message);
    } finally {
      tracesRunning--;
      closeRetiredPictures();
    }
  }, 150);
}

// ------------------------------------------------------------------ loading state
// While a picture is traced, a card over the preview says what is happening: the first time,
// the tool downloads (with real progress), starts up, then draws lines. A quick re-trace over a
// preview that is already there (a slider moving) gets only a small "Redrawing" pill. Nothing
// shows for traces faster than LOADER_DELAY_MS, so dragging a slider doesn't flicker.
const LOADER_DELAY_MS = 200;
const STAGES = ["download", "start", "trace"];
const TOOL_NAME = { sketch: "the Sketch model", sharp: "the edge finder" };
let loading = null;        // { tool, stage, loaded, total, shown, error } while tracing
let loaderTimer = null, loaderFrame = 0, loaderPicFor = null;

function startLoading(tool) {
  clearTimeout(loaderTimer);
  loading = { tool, stage: null, loaded: 0, total: 0, shown: false, error: null };
  loaderTimer = setTimeout(() => { if (loading) { loading.shown = true; showLoader(); } }, LOADER_DELAY_MS);
}
function loadingStatus(st) {
  if (!loading) return;
  loading.stage = st.stage;
  if (st.stage === "download") { loading.loaded = st.loaded; loading.total = st.total; }
  // A download or a start-up is worth seeing at once; drawing lines waits out the delay.
  if (st.stage !== "trace" && !loading.shown) { clearTimeout(loaderTimer); loading.shown = true; }
  if (loading.shown && !loaderFrame) loaderFrame = requestAnimationFrame(() => { loaderFrame = 0; showLoader(); });
}
function endLoading() {
  clearTimeout(loaderTimer);
  loading = null;
  showLoader();
}
function failLoading(message) {
  clearTimeout(loaderTimer);
  loading = { ...(loading || { tool: "sharp", stage: null }), shown: true, error: message };
  showLoader();
}

function showLoader() {
  const wrap = $("drawWrap"), card = $("loader"), pill = $("redrawPill");
  const l = loading?.shown ? loading : null;
  // Over a preview, a trace that is only drawing lines is a re-trace: the pill says enough.
  const full = !!l && (l.error || !job || l.stage === "download" || l.stage === "start");
  card.hidden = !full;
  pill.hidden = !l || full;
  wrap.classList.toggle("busy", !!l);
  placeOverPreview();
  if (!full) return;

  const name = TOOL_NAME[l.tool], stage = l.stage || "trace", at = STAGES.indexOf(stage);
  card.classList.toggle("failed", !!l.error);
  $("loaderRetry").hidden = !l.error;
  drawLoaderPic();
  $("loaderSteps").querySelectorAll("li").forEach((li, i) => {
    li.className = l.error ? "" : i < at ? "done" : i === at ? "active" : "";
  });
  const bar = $("loaderBar"), fill = $("loaderFill");
  let title, detail;
  if (l.error) {
    title = l.stage === "download" || l.stage === "start" ? `Couldn't load ${name}` : "Couldn't trace this picture";
    detail = l.error.charAt(0).toUpperCase() + l.error.slice(1) + ".";
  } else if (stage === "download") {
    const pct = l.total ? Math.min(100, Math.round(100 * l.loaded / l.total)) : 0;
    title = `Downloading ${name}`;
    detail = `${fmtMB(l.loaded)} of ${fmtMB(l.total)} MB · only the first time`;
    fill.style.width = pct + "%";
    bar.setAttribute("aria-valuenow", String(pct));
    bar.setAttribute("aria-valuetext", `${pct}%, ${fmtMB(l.loaded)} of ${fmtMB(l.total)} MB`);
  } else if (stage === "start") {
    title = `Starting ${name}`;
    detail = l.tool === "sketch" ? "Getting the model ready to run" : "Almost ready";
  } else {
    title = l.tool === "sketch" ? "Sketching lines" : "Finding the lines";
    detail = l.tool === "sketch" ? "The model draws the picture as line art: a few seconds" : "Tracing the outlines into pen strokes";
  }
  const determinate = stage === "download" && !l.error;
  bar.classList.toggle("indeterminate", !determinate);
  if (!determinate) { fill.style.width = ""; bar.removeAttribute("aria-valuenow"); bar.removeAttribute("aria-valuetext"); }
  // Only the title is a live region, so a screen reader hears each step once, not every byte.
  if ($("loaderTitle").textContent !== title) $("loaderTitle").textContent = title;
  $("loaderDetail").textContent = detail;
}

// The tape in the preview is often narrower than the space it sits in: the card centres on the
// tape (at least CARD_MIN_W wide, kept inside the space) and the pill sits at its top right.
const CARD_MIN_W = 440, CARD_MAX_W = 560;
function placeOverPreview() {
  const wrap = $("drawWrap"), canvas = $("drawPreview");
  if (canvas.hidden) return;
  // The tape's box inside the canvas (preview.js marks it), else the whole canvas.
  const W = wrap.clientWidth;
  const left = canvas.offsetLeft + (+canvas.dataset.contentLeft || 0);
  const pw = +canvas.dataset.contentWidth || canvas.offsetWidth;
  const w = Math.min(W - 24, Math.max(CARD_MIN_W, Math.min(CARD_MAX_W, pw - 24)));
  const x = Math.max(12, Math.min(W - 12 - w, left + (pw - w) / 2));
  wrap.style.setProperty("--over-left", x + "px");
  wrap.style.setProperty("--over-width", w + "px");
  wrap.style.setProperty("--over-right", Math.max(0, W - left - pw) + "px");
}

// The picture being read, behind the scan line: its dark parts as pen ink on tape, so line art
// and photos alike look like something the pen could draw.
function drawLoaderPic() {
  const c = $("loaderPic"), box = c.parentElement;
  if (!picture || loaderPicFor === picture || !box.clientWidth) return;   // hidden: nothing to measure
  loaderPicFor = picture;
  const k = Math.min(box.clientWidth / picture.width, box.clientHeight / picture.height);
  const dpr = window.devicePixelRatio || 1;
  c.width = Math.max(1, Math.round(picture.width * k * dpr));
  c.height = Math.max(1, Math.round(picture.height * k * dpr));
  c.style.width = c.width / dpr + "px"; c.style.height = c.height / dpr + "px";
  const g = c.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);   // transparent parts read as paper
  g.drawImage(picture, 0, 0, c.width, c.height);
  const img = g.getImageData(0, 0, c.width, c.height), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const dark = 1 - (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
    d[i] = 127; d[i + 1] = 219; d[i + 2] = 202;            // --pen
    d[i + 3] = Math.round(255 * Math.min(1, dark * 1.4));
  }
  g.putImageData(img, 0, 0);
}

// A replaced picture may still be read by a trace that started before it was replaced, a
// replaced source by a crop being cut from it and a replaced crop by a subject being found in
// it, so they are closed only once none of those is running. A bitmap retired from one role
// may still be in use in another (picture is cropped when Subject only is off): it stays.
function closeRetiredPictures() {
  if (tracesRunning || cropsRunning || subjectsRunning) return;
  const inUse = new Set([source, cropped, picture]);
  retired.filter((b) => !inUse.has(b)).forEach((b) => b.close());
  retired = retired.filter((b) => inUse.has(b));
}

// Slider drags fire many input events and a busy photo takes a moment to lay out.
let replanTimer = null;
function replanSoon() {
  clearTimeout(replanTimer);
  replanTimer = setTimeout(replan, 60);
}

// What buildJob and fitToRows need from the settings and calibration.
function layoutSettings() {
  return {
    longSideIn: settings.longSideIn,
    rotate: settings.rotate,
    overlap: settings.overlapSteps / Y_DRAW,
    vAlign: settings.vAlign,
    rowHeightIn: cal.rowHeightIn,
    xStepsPerInch: effectiveXStepsPerInch(cal, settings.diameterIn),
    dotMs: settings.dotMs,
    penIn: settings.penMm / 25.4,
  };
}

// Shading dots for the current picture and size, in the traced picture's pixels (the trace
// and the tone may be scaled a little differently).
function shadingDots() {
  if (!traced || !tone || !settings.shading) return [];
  const kx = traced.w / tone.w, ky = traced.h / tone.h;
  return imageDots(tone, { longSideIn: settings.longSideIn, penMm: settings.penMm, shading: settings.shading, tones: +settings.tones })
    .map(([x, y]) => [x * kx, y * ky]);
}

function replan() {
  $("drawConfirm").hidden = true;   // the job is about to change: ask again
  try {
    job = traced && buildJob(traced.strokes, traced.w, traced.h, layoutSettings(), shadingDots());
  } catch (e) {
    job = null;
    lm.log("! " + e.message);
    render();
    $("sizeLine").textContent = "Couldn't lay out the drawing: " + e.message;
    return;
  }
  render();
}

// ------------------------------------------------------------------ display
function render() {
  if (job) {
    const n = job.rows.length;
    // The size as the drawing looks (upright), then how it goes on the tape.
    const [w, h] = job.rotated ? [job.heightIn, job.widthIn] : [job.widthIn, job.heightIn];
    let line = `${inch(w)} × ${inch(h)}${job.rotated ? " · rotated" : ""} · ${plural(n, "row")}`;
    if (job.rotated) line += ` (unrotated: ${plural(job.rowsUnrotated, "row")})`;
    else if (job.rowsRotated < n) line += ` (rotated: ${plural(job.rowsRotated, "row")})`;
    line += ` · strips ${inch(job.widthIn + 2 * job.marginIn)} long`;
    // Sharp edges on line art traces the ink itself (trace.js), so Detail has nothing to change.
    if (traced?.lineArt && settings.style === "sharp") line += " · line art: traced as drawn";
    $("sizeLine").textContent = line;
    showShrinkHint(n);
    const slow = job.rows.some((r) => r.seconds > LONG_ROW_SECONDS);
    const dots = job.dotCount ? ` · ${plural(job.dotCount, "dot")}` : "";
    const fix = job.dotCount ? "less Shading, a thicker pen, or less Detail" : "less Detail or more Clean up";
    $("drawEstimate").textContent = `${plural(job.strokeCount, "stroke")}${dots} · about ${lm.fmtTime(job.totalSeconds)}`
      + (slow ? ` · a row takes over 30 min: try ${fix}` : "");
    $("drawEstimate").className = "hint" + (slow ? " warn" : "");
    const sel = $("startRow"), keep = Math.min(+sel.value || 0, n - 1);
    sel.innerHTML = job.rows.map((_, i) => `<option value="${i}">${i + 1}</option>`).join("");
    sel.value = String(keep);
  } else {
    $("sizeLine").textContent = "";   // callers with something to say set it after render()
    showShrinkHint(0);
    $("drawEstimate").textContent = "";
    $("startRow").innerHTML = "";
  }
  showOverlap();   // its size in inches follows the calibration
  $("calStatus").textContent = cal.measured
    ? `Calibrated: rows are ${inch(cal.rowHeightIn)} tall, measured on a ${inch(cal.diameterIn)} roll.`
    : "Using an estimated scale, so sizes are approximate until you calibrate.";
  updateFitButtons();
  showStackHint();
  drawPreview();
  updateDrawButtons();
}

// The picture's size in pixels: only its proportions matter to fitToRows.
const pictureDims = () => (traced ? [traced.w, traced.h] : picture ? [picture.width, picture.height] : null);
function fitFor(rows) {
  const dims = pictureDims();
  return dims && fitToRows(rows, dims[0], dims[1], layoutSettings());
}

// "1 row", "2 rows", "3 rows": each sizes the drawing to the largest that fills that many rows,
// keeping the Rotate setting. A count that can't be reached exactly is greyed out.
function updateFitButtons() {
  for (const rows of [1, 2, 3]) {
    const b = $("fit" + rows), fit = !printing && fitFor(rows);
    b.disabled = !fit || fit.rows !== rows;
    b.title = !fit ? "" : fit.rows === rows ? `Make it ${inch(fit.longSideIn)} on its long side`
      : `Even at ${inch(MAX_WIDTH_IN)} it fills only ${plural(fit.rows, "row")}`;
  }
  $("shrinkBtn").disabled = printing;
}

// A drawing just too big for one row fewer: offer the small shrink that saves a strip.
let shrinkTo = null;
function showShrinkHint(n) {
  const fit = n >= 2 && fitFor(n - 1);
  const ratio = fit && fit.rows === n - 1 ? fit.longSideIn / settings.longSideIn : 0;
  const show = ratio < 1 && ratio >= 1 - SHRINK_HINT_MAX;
  shrinkTo = show ? fit.longSideIn : null;
  $("shrinkBtn").hidden = !show;
  if (show) $("shrinkBtn").textContent = `Shrink ${Math.max(1, Math.round(100 * (1 - ratio)))}% to fit ${plural(n - 1, "row")}`;
}

function applySize(longSideIn) {
  if (printing || !picture || !(longSideIn > 0)) return;
  delete sampleKept.longSideIn;
  settings.longSideIn = Math.min(MAX_WIDTH_IN, Math.max(MIN_LONG_SIDE_IN, longSideIn));
  saveSettings();
  showSize();
  replan();
}

let previewQueued = false;
function drawPreview() {
  if (previewQueued) return;
  previewQueued = true;
  requestAnimationFrame(() => {
    previewQueued = false;
    const canvas = $("drawPreview");
    if ($("drawing").hidden) return;   // no width to measure while the tab is hidden
    const shown = printing ? printingJob : job;
    canvas.hidden = !shown;
    if (!shown) return;
    if (settings.view === "assembled") drawAssembled(canvas, shown, progress);
    else drawStrips(canvas, shown, progress, lm.fmtTime);
    placeOverPreview();   // the tape may have moved under the loading card
  });
}

// Progress arrives with every command, several a second on short moves: the bar and text
// keep up, the preview (a full canvas redraw) catches up at most PREVIEW_EVERY_MS later.
let previewTimer = null;
function drawPreviewSoon() {
  if (previewTimer) return;
  previewTimer = setTimeout(() => { previewTimer = null; drawPreview(); }, PREVIEW_EVERY_MS);
}

function updateDrawButtons() {
  const can = lm.connected && !lm.busy;
  // Not connected, it says Connect or Reconnect and connects (see showPrintButton in index.html).
  lm.showPrintButton($("drawPrintBtn"), "Print drawing", !!job);
  $("calBoxBtn").disabled = !can;
  $("calSaveBtn").disabled = printing;
  $("drawStopBtn").hidden = !printing;
  if (!can || !job) $("drawConfirm").hidden = true;
}

// While printing, nothing that changes the picture or the layout is live: the job on the
// tape must stay the job on the screen. The Strips/Assembled toggle stays usable.
const LAYOUT_CONTROLS = ["pictureFile", "detail", "cleanup", "shading", "penMm", "dotMs", "overlap", "vAlign", "vAlignReset", "diameterIn", "startRow", "calH", "calW", "calUnit", "calD"];
function lockControls(locked) {
  for (const id of LAYOUT_CONTROLS) $(id).disabled = locked;
  for (const seg of ["styleSeg", "rotateSeg", "tonesSeg"]) $(seg).querySelectorAll("button").forEach((b) => { b.disabled = locked; });
  $("crop").querySelectorAll("button").forEach((b) => { b.disabled = locked; });
  $("crop").classList.toggle("locked", locked);
  $("cropReset").disabled = locked;
  $("subjectOn").disabled = locked;
  $("markSeg").querySelectorAll("button").forEach((b) => { b.disabled = locked; });
  showSubject();
  showSize();   // Width x Height: also disabled while there is no picture
  updateFitButtons();
  updateDrawButtons();
}

// ------------------------------------------------------------------ printing
function askToPrint() {
  if (!job) return;
  const from = +$("startRow").value || 0, n = job.rows.length;
  const secs = job.rows.slice(from).reduce((a, r) => a + r.seconds, 0);
  const which = from ? `rows ${from + 1} to ${n}` : plural(n, "row");
  $("confirmText").textContent = `Print ${which}, ${inch(job.widthIn)} of drawing each, about ${lm.fmtTime(secs)} `
    + "plus the time to tear off each strip. Put fresh tape under the pen first.";
  $("drawConfirm").hidden = false;
}

function showProgress(p) {
  progress = p;
  const n = printingJob.rows.length;
  const pct = p.grand ? Math.round(100 * p.done / p.grand) : 100;
  $("progressBar").style.width = pct + "%";
  if (!stopRequested) {
    const box = $("waitBox"), appearing = p.waiting && box.hidden;
    if (!p.waiting && !box.hidden) ignoreStopUntil = performance.now() + STOP_GUARD_MS;
    box.hidden = !p.waiting;
    if (appearing) $("continueBtn").focus();
    // The text is a live region: say it when the row changes or the percentage passes a 10% step.
    const key = p.waiting ? `wait${p.row}` : `${p.row}:${Math.floor(pct / 10)}`;
    if (key !== lastAnnounced) {
      lastAnnounced = key;
      $("progressText").textContent = p.waiting ? `Row ${p.row + 1} of ${n} done.` : `Row ${p.row + 1} of ${n} · ${pct}%`;
    }
  }
  drawPreviewSoon();
}

// Where to pick up after a stop or an error. During the tear-off wait the row just drawn is
// complete, so that is the next row.
function resumeRow(fromRow) {
  if (!progress) return { row: fromRow, finished: false };
  if (progress.waiting) return { row: Math.min(progress.row + 1, printingJob.rows.length - 1), finished: true };
  return { row: progress.row, finished: false };
}

async function startPrint() {
  $("drawConfirm").hidden = true;
  // The confirm panel may have sat open while the board disconnected or the job changed.
  if (!lm.connected || lm.busy || !job || printing) return;
  if (tracing()) {   // a finishing trace would replace the job mid-print
    $("drawProgress").hidden = false;
    $("progressText").textContent = "Still finding lines — try again in a moment.";
    return;
  }
  const fromRow = +$("startRow").value || 0;
  printingJob = job;
  printing = true; stopRequested = false; stopReply = null; progress = null;
  lm.setBusy(true);
  lm.setStatus("busy", "Drawing");
  lockControls(true);
  $("drawProgress").hidden = false;
  $("progressBar").style.width = "0%";
  $("progressText").textContent = "";
  lastAnnounced = null;
  $("drawStopBtn").disabled = false;
  $("progressText").focus();   // not Stop: a stray Enter or Space shouldn't cancel the print
  window.dispatchEvent(new CustomEvent("labelmaker:printing", { detail: { printing: true } }));
  let message, stoppedAt = null, ok = true;
  try {
    const result = await runJob(printingJob, lm, { fromRow, isStopped: () => stopRequested, onProgress: showProgress });
    if (result === "stopped") {
      const at = resumeRow(fromRow);
      stoppedAt = at.row;
      message = at.finished
        ? `Row ${at.row} finished; stopped before row ${at.row + 1}. Use Start at row to print from there.`
        : `Stopped in row ${at.row + 1}. Use Start at row to print from there.`;
    } else {
      message = "Done. Tear off the last strip.";
    }
  } catch (e) {
    ok = false;
    const at = resumeRow(fromRow);
    stoppedAt = at.row;
    message = at.finished
      ? `Row ${at.row} finished; stopped before row ${at.row + 1} (${e.message}). Use Start at row to print from there.`
      : `Stopped at ${e.message}. Use Start at row to print from there.`;
    lm.log("! " + e.message);
  }
  // The board answers in order: until the Stop button's STOPPED is in, it could be taken as
  // the reply to the next print's first move. stopBoard never rejects (null: no STOPPED).
  if (stopReply) {
    const reply = await stopReply;
    if (reply === null) {
      ok = false;
      message = "The label maker didn't confirm Stop. Disconnect and reconnect before printing again.";
    }
  }
  stopReply = null;
  if (ok) lm.setStatus("ok", "Ready");
  else if (lm.connected) lm.setStatus("err", "Error");
  printing = false;
  window.dispatchEvent(new CustomEvent("labelmaker:printing", { detail: { printing: false } }));
  progress = null;
  $("progressText").textContent = message;
  $("waitBox").hidden = true;
  lockControls(false);
  lm.setBusy(false);
  if (stoppedAt !== null) $("startRow").value = String(stoppedAt);
  else if (ok) $("startRow").value = "0";   // finished: the next print starts from the top
  drawPreview();
  updateDrawButtons();
}

function requestStop() {
  if (!printing || stopRequested || performance.now() < ignoreStopUntil) return;
  stopRequested = true;
  $("drawStopBtn").disabled = true;
  $("waitBox").hidden = true;
  $("progressText").textContent = "Stopping…";
  stopReply = stopBoard(lm);
}

// Hide the wait box (and so Continue) at once: a second CONTINUE would reach the board after
// the wait is over. Focus moves to the progress text, not Stop, so it isn't lost with the
// hidden button and a repeated Enter can't stop the print.
function continueRow() {
  $("waitBox").hidden = true;
  ignoreStopUntil = performance.now() + STOP_GUARD_MS;
  $("progressText").focus();
  lm.send("CONTINUE").catch(() => {});
}

// ------------------------------------------------------------------ calibration
async function drawTestBox() {
  if (!lm.connected || lm.busy) return;
  lm.setBusy(true);
  lm.setStatus("busy", "Drawing test box");
  try {
    for (const c of boxCommands()) {
      const r = await lm.command(c, (l) => l === "OK" || l === "STOPPED" || l.startsWith("ERR"), 120000);
      if (r !== "OK") throw new Error(r === "STOPPED" ? "stopped" : r.slice(4) || "error");
    }
    lm.setStatus("ok", "Ready");
    $("calHint").textContent = "Measure the box's outside height and width, then enter them below.";
  } catch (e) {
    // Lift the pen and wait for STOPPED, so it can't answer the next print's first move.
    await stopBoard(lm);
    if (lm.connected) lm.setStatus("err", "Error");
    lm.log("! " + e.message);
    $("calHint").textContent = "The test box didn't finish: " + e.message;
  }
  lm.setBusy(false);
}

function saveCal() {
  const unit = $("calUnit").value;
  const heightIn = toInches(parseFloat($("calH").value), unit);
  const widthIn = toInches(parseFloat($("calW").value), unit);
  const diameterIn = parseFloat($("calD").value);
  if (!(heightIn > 0 && widthIn > 0 && diameterIn > 0)) {
    $("calHint").textContent = "Enter the height, width and roll diameter as numbers above zero.";
    return;
  }
  if (!within(heightIn, CAL_LIMITS.height) || !within(widthIn, CAL_LIMITS.width)) {
    $("calHint").textContent = `That box is ${inch(heightIn)} tall and ${inch(widthIn)} wide; expected about `
      + `0.2–1.5" tall and 0.5–6" wide. Check the Units: inches or mm?`;
    return;
  }
  if (!within(diameterIn, CAL_LIMITS.diameter)) {
    $("calHint").textContent = "The roll diameter should be 3.1 to 12 inches. Measure it in inches, not mm.";
    return;
  }
  try { cal = calibrationFrom({ heightIn, widthIn, diameterIn }); }
  catch (e) { $("calHint").textContent = "Couldn't save: " + e.message; return; }
  saveCalibration(cal);
  $("calHint").textContent = "Saved.";
  replan();
}

// ------------------------------------------------------------------ size
// Width x Height describe the drawing as it looks (upright) and keep the picture's proportions:
// both come from the one setting, longSideIn. Until a picture is loaded they show the box it
// will fit in, greyed out.
const round2 = (v) => +v.toFixed(2);
function pictureLongSide() { return Math.max(picture.width, picture.height); }
function showSize(except) {
  const off = printing || !picture;
  for (const id of ["sizeW", "sizeH"]) {
    const el = $(id);
    el.disabled = off;
    el.placeholder = round2(settings.longSideIn);
    if (id === except) continue;
    el.value = picture ? round2(settings.longSideIn * (id === "sizeW" ? picture.width : picture.height) / pictureLongSide()) : "";
  }
}
// Typing in one box updates the other and the preview; leaving it tidies both up.
function bindSize() {
  for (const id of ["sizeW", "sizeH"]) {
    const el = $(id);
    const longSideFrom = () => {
      const v = parseFloat(el.value);
      if (!picture || !(v > 0)) return null;
      const side = id === "sizeW" ? picture.width : picture.height;
      return Math.min(MAX_WIDTH_IN, Math.max(MIN_LONG_SIDE_IN, v * pictureLongSide() / side));
    };
    el.addEventListener("input", () => {
      const v = longSideFrom();
      if (v === null) return;
      delete sampleKept.longSideIn;
      settings.longSideIn = v; saveSettings(); showSize(id); replanSoon();
    });
    el.addEventListener("change", () => {
      const v = longSideFrom();
      if (v !== null) { delete sampleKept.longSideIn; settings.longSideIn = v; saveSettings(); }
      showSize(); replanSoon();
    });
  }
  showSize();
}

// ------------------------------------------------------------------ wiring
function bindRange(id, key, after) {
  const el = $(id);
  el.value = settings[key];
  el.addEventListener("input", () => { settings[key] = +el.value; saveSettings(); after(); });
}
function bindNumber(id, key, min, max) {
  const el = $(id);
  el.value = settings[key];
  el.addEventListener("change", () => {
    const v = Math.min(max, Math.max(min, parseFloat(el.value) || settings[key]));
    settings[key] = v; el.value = v; saveSettings(); replan();
  });
}
function bindSeg(id, key, after) {
  const buttons = [...$(id).querySelectorAll("button[data-value]")];
  const show = () => buttons.forEach((b) => b.setAttribute("aria-checked", b.dataset.value === settings[key]));
  buttons.forEach((b) => {
    b.onclick = () => { delete sampleKept[key]; settings[key] = b.dataset.value; saveSettings(); show(); after(); };
  });
  show();
  return show;
}

// Sharp edges re-traces while the Detail slider moves. Sketch re-runs a slow model, so it
// waits for the slider to be let go.
bindRange("detail", "detail", () => { if (settings.style !== "sketch") retrace(); });
$("detail").addEventListener("change", () => { if (settings.style === "sketch") retrace(); });
bindRange("cleanup", "cleanup", retrace);
// Shading and the pen tip only change the dots, which are quick to remake: no re-trace.
function showShading() {
  $("shadingVal").textContent = settings.shading ? `${settings.shading}%` : "off";
  $("penMmVal").textContent = `${settings.penMm} mm`;
}
bindRange("shading", "shading", () => { showShading(); replanSoon(); });
bindSeg("tonesSeg", "tones", replanSoon);
bindRange("penMm", "penMm", () => { showShading(); replanSoon(); });
showShading();
bindNumber("dotMs", "dotMs", ALLOWED.dotMs[0], ALLOWED.dotMs[1]);
// Overlap is set in Y motor steps (a fixed distance on the tape, whatever the row height),
// shown with its size in inches.
function showOverlap() {
  const steps = settings.overlapSteps;
  $("overlapVal").textContent = steps ? `${steps} steps · ${inch(steps * cal.rowHeightIn / Y_DRAW)}` : "none";
}
$("overlap").max = String(ALLOWED.overlapSteps[1]);
bindRange("overlap", "overlapSteps", () => { showOverlap(); replanSoon(); });
showOverlap();
bindSize();
for (const rows of [1, 2, 3]) $("fit" + rows).onclick = () => { const f = fitFor(rows); if (f) applySize(f.longSideIn); };
$("shrinkBtn").onclick = () => applySize(shrinkTo);

// Position: -100..100 on the slider is vAlign -1..1. It snaps to the centre near it.
function showPosition() {
  const v = settings.vAlign, el = $("vAlign");
  el.value = String(Math.round(v * 100));
  el.setAttribute("aria-valuetext", v === 0 ? "centred"
    : `${Math.round(Math.abs(v) * 100)}% toward the ${v < 0 ? "top" : "bottom"}`);
}
$("vAlign").addEventListener("input", () => {
  const raw = +$("vAlign").value;
  settings.vAlign = Math.abs(raw) <= 3 ? 0 : raw / 100;
  saveSettings(); showPosition(); replanSoon();
});
$("vAlignReset").onclick = () => { settings.vAlign = 0; saveSettings(); showPosition(); replanSoon(); };
showPosition();
bindNumber("diameterIn", "diameterIn", 3.1, 12);
const showRotate = bindSeg("rotateSeg", "rotate", replan);
const showStyle = bindSeg("styleSeg", "style", retrace);
// How to lay strips together: only for the assembled view of more than one strip.
const showStackHint = () => { $("stackHint").hidden = settings.view !== "assembled" || (job?.rows.length ?? 0) < 2; };
const showView = bindSeg("viewSeg", "view", () => { showStackHint(); drawPreview(); });
showStackHint();

// The file input covers the drop zone (see .drop in index.html), so clicking it (or the Choose /
// Replace button drawn under it), Enter or Space on it all go to the browser's own file picker.
const drop = $("drop");
$("pictureFile").onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = "";   // so choosing the same file again still fires change
  loadPicture(file);
};
drop.addEventListener("dragover", (e) => { e.preventDefault(); if (!printing) drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
// The zone handles a drop itself (preventDefault stops the input taking it too), so a dropped
// file goes through the same checks as a pasted one, and a drop while printing is refused.
drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); loadPicture(e.dataTransfer.files[0]); });
// A file dropped anywhere else would make the browser open it, leaving the page (and a print).
const outsideDrop = (e) => !drop.contains(e.target);
document.addEventListener("dragover", (e) => { if (outsideDrop(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "none"; } });
document.addEventListener("drop", (e) => { if (outsideDrop(e)) e.preventDefault(); });
window.addEventListener("beforeunload", (e) => { if (printing) { e.preventDefault(); e.returnValue = ""; } });
document.addEventListener("paste", (e) => {
  if ($("drawing").hidden || printing) return;
  const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith("image/"));
  if (item) loadPicture(item.getAsFile());
});

$("loaderRetry").onclick = () => { loading = null; showLoader(); retrace(); };
$("drawPrintBtn").onclick = () => (lm.connected ? askToPrint() : lm.connect());
$("confirmGo").onclick = startPrint;
$("confirmCancel").onclick = () => { $("drawConfirm").hidden = true; };
$("continueBtn").onclick = continueRow;
$("drawStopBtn").onclick = requestStop;
$("startRow").addEventListener("change", () => { $("drawConfirm").hidden = true; });
$("calBoxBtn").onclick = drawTestBox;
$("calSaveBtn").onclick = saveCal;
$("calD").value = settings.diameterIn;
// The test box is usually drawn on the roll that's in now.
$("calDetails").addEventListener("toggle", () => { if ($("calDetails").open) $("calD").value = settings.diameterIn; });

bindCrop();
bindSubject();
window.addEventListener("labelmaker:state", updateDrawButtons);
window.addEventListener("labelmaker:tab", () => { drawPreview(); drawThumb(); prepareSubject(); });
prepareSubject();   // the page may open in Drawing mode
window.addEventListener("resize", () => { drawPreview(); drawThumb(); placeOverPreview(); });
render();

// Start with a sample drawing so the preview shows what drawing mode does before anyone has a
// picture to hand. It shows in Sharp edges, upright and assembled: the whole picture, as it
// will look. The user's Rotate and Line style are held aside meanwhile, and anything they add
// first wins.
// The sample fills SAMPLE_ROWS rows, whatever size the user last chose (that size is kept).
const SAMPLE_ROWS = 3;
function fitSampleToRows() {
  const fit = fitFor(SAMPLE_ROWS);
  if (!fit || fit.rows !== SAMPLE_ROWS) return;
  if (!("longSideIn" in sampleKept)) sampleKept.longSideIn = settings.longSideIn;
  settings.longSideIn = fit.longSideIn;
}
function leaveSample() {
  if (!Object.keys(sampleKept).length) return;
  Object.assign(settings, sampleKept);
  sampleKept = {};
  showRotate();
  showStyle();
  showSize();
}
(async () => {
  try {
    const res = await fetch(new URL("sample.png", import.meta.url));
    if (!res.ok || source) return;
    const file = new File([await res.blob()], "Sample line drawing.png", { type: "image/png" });
    if (source || printing) return;
    sampleKept = { rotate: settings.rotate, style: settings.style };
    settings.rotate = "off";
    settings.style = "sharp";   // it's line art: traced as drawn, with nothing to download
    settings.view = "assembled";
    saveSettings();
    showRotate(); showStyle(); showView(); showStackHint();
    await loadPicture(file, { sample: true });
  } catch {}
})();
