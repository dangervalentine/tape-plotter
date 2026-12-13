// Edge pixels -> pen strokes. Pure functions, no browser APIs, so Node can test them.
// A mask is { w, h, data } where data is a Uint8Array with 1 for a line pixel.
// A stroke is an array of [x, y] points.

// Neighbour offsets, 4-connected first so traced lines prefer straight steps.
const N8 = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]];

// Zhang-Suen thinning: shrink every line to one pixel wide, so one edge becomes one pen pass.
export function thin({ w, h, data }) {
  const img = Uint8Array.from(data);
  for (let x = 0; x < w; x++) { img[x] = 0; img[(h - 1) * w + x] = 0; }
  for (let y = 0; y < h; y++) { img[y * w] = 0; img[y * w + w - 1] = 0; }
  const del = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      del.length = 0;
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          if (!img[i]) continue;
          const p2 = img[i - w], p3 = img[i - w + 1], p4 = img[i + 1], p5 = img[i + w + 1];
          const p6 = img[i + w], p7 = img[i + w - 1], p8 = img[i - 1], p9 = img[i - w - 1];
          const b = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (b < 2 || b > 6) continue;
          const a = (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6) +
                    (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2);
          if (a !== 1) continue;
          const ok = pass === 0 ? (p2 * p4 * p6 === 0 && p4 * p6 * p8 === 0)
                                : (p2 * p4 * p8 === 0 && p2 * p6 * p8 === 0);
          if (ok) del.push(i);
        }
      }
      for (const i of del) img[i] = 0;
      if (del.length) changed = true;
    }
  }
  return { w, h, data: img };
}

// Walk one-pixel-wide lines into strokes: open lines from their ends, then closed loops.
export function trace({ w, h, data }) {
  const seen = new Uint8Array(w * h);
  const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && data[y * w + x] === 1;
  const degree = (x, y) => N8.reduce((n, [dx, dy]) => n + (on(x + dx, y + dy) ? 1 : 0), 0);
  const walk = (x, y) => {
    const pts = [[x, y]];
    seen[y * w + x] = 1;
    for (;;) {
      let next = null;
      for (const [dx, dy] of N8) {
        const nx = x + dx, ny = y + dy;
        if (on(nx, ny) && !seen[ny * w + nx]) { next = [nx, ny]; break; }
      }
      if (!next) return pts;
      [x, y] = next;
      seen[y * w + x] = 1;
      pts.push([x, y]);
    }
  };
  const strokes = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (on(x, y) && !seen[y * w + x] && degree(x, y) === 1) strokes.push(walk(x, y));
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (on(x, y) && !seen[y * w + x]) {
        const s = walk(x, y);
        const [ex, ey] = s[s.length - 1];
        if (s.length > 2 && Math.abs(ex - x) <= 1 && Math.abs(ey - y) <= 1) s.push([x, y]);
        strokes.push(s);
      }
  return strokes;
}

// Ramer-Douglas-Peucker: drop points that sit within eps of the line through their neighbours.
export function simplify(pts, eps) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      const d = len ? Math.abs(dy * px - dx * py + bx * ay - by * ax) / len : Math.hypot(px - ax, py - ay);
      if (d > best) { best = d; bi = i; }
    }
    if (best > eps) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

export function strokeLength(pts) {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return len;
}

// The whole pipeline: thin, trace, drop short strokes (and lone pixels), simplify.
export function maskToStrokes(mask, { minLength = 8, epsilon = 1 } = {}) {
  return trace(thin(mask))
    .filter((s) => s.length >= 2 && strokeLength(s) >= minLength)
    .map((s) => simplify(s, epsilon));
}
