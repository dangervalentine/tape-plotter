// Cropping the picture: a box over the thumbnail whose edges, corners and middle can be dragged.
// The box is kept in fractions of the picture (0..1), so it doesn't care how big the thumbnail
// is drawn. Pure, and tested in Node.

export const FULL = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });
export const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

export const isFull = (c) => c.x <= 0 && c.y <= 0 && c.x + c.w >= 1 && c.y + c.h >= 1;

// Drags `handle` of the box `start` by (dx, dy), in fractions of the picture. "move" slides
// the whole box; an edge or corner moves only its own sides. The box stays inside the picture
// and never gets smaller than minW x minH: a side pushed past that stops there, it doesn't flip.
export function dragCrop(start, handle, dx, dy, minW = 0.05, minH = 0.05) {
  let x0 = start.x, y0 = start.y, x1 = start.x + start.w, y1 = start.y + start.h;
  if (handle === "move") {
    const mx = Math.min(1 - x1, Math.max(-x0, dx)), my = Math.min(1 - y1, Math.max(-y0, dy));
    return { x: x0 + mx, y: y0 + my, w: start.w, h: start.h };
  }
  if (handle.includes("w")) x0 = Math.min(x1 - minW, Math.max(0, x0 + dx));
  if (handle.includes("e")) x1 = Math.max(x0 + minW, Math.min(1, x1 + dx));
  if (handle.includes("n")) y0 = Math.min(y1 - minH, Math.max(0, y0 + dy));
  if (handle.includes("s")) y1 = Math.max(y0 + minH, Math.min(1, y1 + dy));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// The box in a W x H picture's whole pixels, at least one pixel each way and inside the picture.
export function cropPixels(c, W, H) {
  const sx = Math.max(0, Math.min(W - 1, Math.round(c.x * W)));
  const sy = Math.max(0, Math.min(H - 1, Math.round(c.y * H)));
  const sw = Math.max(1, Math.min(W - sx, Math.round((c.x + c.w) * W) - sx));
  const sh = Math.max(1, Math.min(H - sy, Math.round((c.y + c.h) * H) - sy));
  return { sx, sy, sw, sh };
}
