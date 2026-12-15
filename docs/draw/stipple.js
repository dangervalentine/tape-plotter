// Shading: the picture's tones as pen dots. Each dot is one press of the pen, so dark areas
// get many dots and light areas few. Dots sit on a square grid one pen tip apart (so solid
// black prints close to solid), and error diffusion picks which grid cells get one, which
// spreads them evenly. The top part is pure and tested in Node.
import { toGray } from "./lineart.js";

export const DOT_SPACING = 1;      // grid pitch in pen tips: closer overlaps, wider looks grainy
export const MAX_TONE_SIDE = 1000; // picture pixels on the long side, like trace.js
export const LINE_REACH = 1 / 200; // how far (of the long side) a near-black line may be from a light pixel

export const dotPitchIn = (penMm) => (penMm / 25.4) * DOT_SPACING;

// Square cells, a whole number of them along the picture's long side, as near the pitch as
// that allows. cellPx is a cell's side in picture pixels.
export function cellGrid(w, h, longSideIn, pitchIn) {
  const long = Math.max(w, h);
  const along = Math.max(1, Math.round(longSideIn / pitchIn));
  const cellPx = long / along;
  return { cols: Math.max(1, Math.round(w / cellPx)), rows: Math.max(1, Math.round(h / cellPx)), cellPx };
}

// Grey levels (0 black..255 white) -> darkness 0..1 per cell, averaged over the pixels it
// covers. A cell smaller than a pixel takes the pixel under its centre.
export function toneGrid({ w, h, gray }, cols, rows) {
  const out = new Float32Array(cols * rows);
  const kx = w / cols, ky = h / rows;
  for (let j = 0; j < rows; j++) {
    let y0 = Math.floor(j * ky), y1 = Math.floor((j + 1) * ky);
    if (y1 <= y0) { y0 = Math.min(h - 1, Math.floor((j + 0.5) * ky)); y1 = y0 + 1; }
    for (let i = 0; i < cols; i++) {
      let x0 = Math.floor(i * kx), x1 = Math.floor((i + 1) * kx);
      if (x1 <= x0) { x0 = Math.min(w - 1, Math.floor((i + 0.5) * kx)); x1 = x0 + 1; }
      let sum = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += gray[y * w + x];
      out[j * cols + i] = 1 - sum / ((y1 - y0) * (x1 - x0) * 255);
    }
  }
  return out;
}

// Tone bands. Pen dots on tape show only a few clearly different shades, and a picture's
// own tones often sit close together (coloured fills turn into similar greys), so each pixel
// is put in one of a few bands chosen from the picture's own tones, and each band gets a
// clearly different density. Near-white is paper (bare tape) and near-black is ink (solid),
// whatever the bands. The tones in between are grouped with 1-D k-means, started at evenly
// spaced quantiles of those tones, so the bands follow the picture's own range: two fills
// only a little apart still land in different bands. Bands get densities 0, 1/(n-1) .. 1 from
// lightest to darkest. Bands that end up with the same centre merge, so a picture with fewer
// distinct tones than asked for still spans bare to solid. When the in-between tones barely
// differ at all, there is nothing to tell apart and they keep their own darkness.
export const PAPER = 0.08;         // darkness at or below this: bare tape
export const INK = 0.85;           // darkness above this: solid
export const MIN_TONES = 2, MAX_TONES = 5;
const BINS = 256;

export function toneBands(dark, tones) {
  const n = Math.min(MAX_TONES, Math.max(MIN_TONES, Math.round(tones)));
  const out = new Float32Array(dark.length);
  const bin = (v) => Math.min(BINS - 1, Math.floor(v * BINS));
  const hist = new Float64Array(BINS);
  let mids = 0, lo = 1, hi = 0;
  for (const v of dark) {
    if (v <= PAPER || v > INK) continue;
    hist[bin(v)]++; mids++;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const flat = mids === 0 || hi - lo < 0.02;
  let centres = [];
  if (!flat) {
    // Start at evenly spaced quantiles of the in-between tones.
    let seen = 0, k = 0;
    for (let b = 0; b < BINS && k < n; b++) {
      seen += hist[b];
      while (k < n && seen >= ((k + 0.5) / n) * mids) { centres.push((b + 0.5) / BINS); k++; }
    }
    for (let iter = 0; iter < 50; iter++) {
      const sum = new Float64Array(n), cnt = new Float64Array(n);
      for (let b = 0; b < BINS; b++) {
        if (!hist[b]) continue;
        const v = (b + 0.5) / BINS;
        let best = 0;
        for (let c = 1; c < n; c++) if (Math.abs(v - centres[c]) < Math.abs(v - centres[best])) best = c;
        sum[best] += v * hist[b]; cnt[best] += hist[b];
      }
      let moved = false;
      for (let c = 0; c < n; c++) {
        if (!cnt[c]) continue;
        const m = sum[c] / cnt[c];
        if (Math.abs(m - centres[c]) > 1e-6) { centres[c] = m; moved = true; }
      }
      if (!moved) break;
    }
    centres.sort((a, b) => a - b);
    centres = centres.filter((c, i) => i === 0 || c - centres[i - 1] > 1.5 / BINS);
  }
  const m = centres.length;
  for (let i = 0; i < dark.length; i++) {
    const v = dark[i];
    if (v <= PAPER) out[i] = 0;
    else if (v > INK) out[i] = 1;
    else if (flat || m < 2) out[i] = v;
    else {
      let best = 0;
      for (let c = 1; c < m; c++) if (Math.abs(v - centres[c]) < Math.abs(v - centres[best])) best = c;
      out[i] = best / (m - 1);
    }
  }
  return out;
}

// Floyd-Steinberg error diffusion, alternating direction each row (which avoids the drift
// that one-way scanning leaves). tone is 0..1 per cell; returns 1 for a cell that gets a dot.
export function dither(tone, cols, rows) {
  const err = Float32Array.from(tone), out = new Uint8Array(cols * rows);
  for (let y = 0; y < rows; y++) {
    const rtl = y % 2 === 1, dir = rtl ? -1 : 1;
    for (let k = 0; k < cols; k++) {
      const x = rtl ? cols - 1 - k : k, i = y * cols + x;
      const dot = err[i] >= 0.5 ? 1 : 0;
      out[i] = dot;
      const e = err[i] - dot;
      const nx = x + dir;
      if (nx >= 0 && nx < cols) err[i + dir] += e * 7 / 16;
      if (y + 1 < rows) {
        const below = i + cols;
        if (x - dir >= 0 && x - dir < cols) err[below - dir] += e * 3 / 16;
        err[below] += e * 5 / 16;
        if (nx >= 0 && nx < cols) err[below + dir] += e * 1 / 16;
      }
    }
  }
  return out;
}

// Near-black pixels that are part of a thin line, not a big dark area: those with a pixel that
// isn't near-black within r of them (a square window). Outlines are drawn by the pen strokes, so
// dots there would only press over them; the inside of a big dark area is still shaded solid.
// Counted with a summed-area table, so it costs the same whatever r is.
export function inkLines(dark, w, h, r) {
  const sat = new Uint32Array((w + 1) * (h + 1));   // ink pixels above and left, inclusive
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += dark[y * w + x] > INK ? 1 : 0;
      sat[(y + 1) * (w + 1) + x + 1] = sat[y * (w + 1) + x + 1] + row;
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!(dark[y * w + x] > INK)) continue;
    const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    const ink = sat[y1 * (w + 1) + x1] - sat[y0 * (w + 1) + x1] - sat[y1 * (w + 1) + x0] + sat[y0 * (w + 1) + x0];
    // The picture's border counts as dark, so a dark area running off the edge isn't a line.
    const window = (2 * r + 1) ** 2, outside = window - (x1 - x0) * (y1 - y0);
    if (ink + outside < window) out[y * w + x] = 1;
  }
  return out;
}

// A picture's grey levels -> dot centres in its pixels.
// { longSideIn, penMm (or pitchIn), shading 0..100, tones 2..5 }: each pixel's darkness is put
// in a tone band (toneBands, done per pixel so neighbouring fills don't blur together), the
// bands' densities are averaged into the dot grid, and shading scales them: 100 makes the
// darkest band solid, 0 makes no dots. Thin near-black lines (inkLines) get no dots: the pen
// strokes draw them. The line test looks LINE_REACH of the picture's long side around a pixel.
export function imageDots(tone, { longSideIn, penMm, pitchIn, shading, tones = 4 }) {
  if (!(shading > 0)) return [];
  const pitch = pitchIn ?? dotPitchIn(penMm);
  const { cols, rows } = cellGrid(tone.w, tone.h, longSideIn, pitch);
  // Darkness per pixel -> band density per pixel, written back as grey so toneGrid averages it.
  const dark = new Float32Array(tone.gray.length);
  for (let i = 0; i < dark.length; i++) dark[i] = 1 - tone.gray[i] / 255;
  const banded = toneBands(dark, tones), gray = new Uint8Array(banded.length);
  const lines = inkLines(dark, tone.w, tone.h, Math.max(2, Math.round(Math.max(tone.w, tone.h) * LINE_REACH)));
  for (let i = 0; i < banded.length; i++) if (lines[i]) banded[i] = 0;
  for (let i = 0; i < gray.length; i++) gray[i] = Math.round(255 * (1 - banded[i]));
  const density = toneGrid({ w: tone.w, h: tone.h, gray }, cols, rows), amount = Math.min(1, shading / 100);
  for (let i = 0; i < density.length; i++) density[i] *= amount;
  const cells = dither(density, cols, rows), dots = [];
  // Cell centres, scaled so the grid spans the picture exactly.
  const sx = tone.w / cols, sy = tone.h / rows;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    if (cells[y * cols + x]) dots.push([(x + 0.5) * sx, (y + 0.5) * sy]);
  }
  return dots;
}

// ------------------------------------------------------------------ browser only
// A picture's grey levels, MAX_TONE_SIDE on its long side, against white like trace.js.
// Read synchronously: drawing.js may close the ImageBitmap once it is replaced.
export function pictureTone(picture) {
  const k = Math.min(1, MAX_TONE_SIDE / Math.max(picture.width, picture.height));
  const w = Math.max(1, Math.round(picture.width * k)), h = Math.max(1, Math.round(picture.height * k));
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);
  g.drawImage(picture, 0, 0, w, h);
  return { w, h, gray: toGray(g.getImageData(0, 0, w, h).data, w * h) };
}
