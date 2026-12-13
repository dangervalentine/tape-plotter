// Line art (dark lines on a light background) is traced from the ink itself rather than its
// edges. Edge detection finds both sides of every pen line, which would draw each line twice;
// the ink, thinned to its centre line (strokes.js), draws it once. Pure, tested in Node.

// RGBA bytes -> grey levels 0..255.
export function toGray(rgba, n) {
  const gray = new Uint8Array(n);
  for (let i = 0; i < n; i++) gray[i] = Math.round(0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2]);
  return gray;
}

// Otsu's threshold: the grey level that best splits the pixels into a dark and a light group.
export function otsu(gray) {
  const hist = new Array(256).fill(0);
  for (const v of gray) hist[v]++;
  const n = gray.length;
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * hist[i];
  let sumDark = 0, countDark = 0, best = 0, bestT = 128;
  for (let t = 0; t < 256; t++) {
    countDark += hist[t];
    if (!countDark) continue;
    const countLight = n - countDark;
    if (!countLight) break;
    sumDark += t * hist[t];
    const meanDark = sumDark / countDark, meanLight = (sumAll - sumDark) / countLight;
    const between = countDark * countLight * (meanDark - meanLight) ** 2;
    if (between > best) { best = between; bestT = t; }
  }
  return bestT;
}

// What makes a picture line art: a light background, a small share of dark ink, and a clear
// gap between them. A photo, or a drawing with shading, fails one of these and gets edges.
export const LINE_ART = { maxInk: 0.2, minInk: 0.001, minPaper: 190, minContrast: 110 };

// Returns { lineArt, threshold } for grey levels.
export function classify(gray) {
  const t = otsu(gray);
  let ink = 0, inkSum = 0, paperSum = 0;
  for (const v of gray) { if (v <= t) { ink++; inkSum += v; } else paperSum += v; }
  const paper = gray.length - ink;
  const share = ink / gray.length;
  const inkMean = ink ? inkSum / ink : 0, paperMean = paper ? paperSum / paper : 0;
  const lineArt = share >= LINE_ART.minInk && share <= LINE_ART.maxInk
    && paperMean >= LINE_ART.minPaper && paperMean - inkMean >= LINE_ART.minContrast;
  return { lineArt, threshold: t };
}

// The ink as a mask: 1 where a pixel is at or below the threshold.
export function inkMask(gray, threshold) {
  const mask = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) mask[i] = gray[i] <= threshold ? 1 : 0;
  return mask;
}
