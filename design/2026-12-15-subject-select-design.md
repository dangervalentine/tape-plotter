# Subject only, take two: U2-Netp guess + SlimSAM click-to-select (2026-12-15)

Follows `2026-12-14-subject-extraction-research.md`, which built option 1 (GrabCut). This
builds options 2 and 3 together and retires GrabCut.

## Problem

GrabCut splits the picture by colour alone, starting from a 5% edge band taken as background.
It often misses the subject when the subject's colours are close to the background's or the
background is busy, and painted Keep/Remove strokes only partly rescue it (a Remove stroke that
touches the subject can wipe it out). There is also no direct way to say *which* thing is the
subject.

## Goals

- The automatic first guess finds the subject far more often than GrabCut.
- The user can say what the subject is with a few clicks, and each click answers in well
  under a second once the picture has been analysed.
- Nothing extra is downloaded by people who never open Drawing mode.

Not goals: picking several separate subjects as one cut-out beyond what SAM gives from the
points; hair-level matting; GPU (WebGPU) inference.

## User-facing behaviour

- **Subject only** stays a checkbox in the picture zone. Ticking it shows U2-Netp's guess,
  with what it leaves out dimmed on the thumbnail as today.
- The **Crop / Keep / Remove** switch stays. Keep and Remove now **place points** on a click
  (no painting): Keep points are drawn as green dots, Remove points as red dots, on the
  thumbnail. Each click re-selects with SlimSAM. **Undo** removes the last point, **Clear**
  removes all of them, and with no points the mask is U2-Netp's guess again.
- Points are stored in source-picture coordinates, so they survive crop changes. Points that
  end up outside the crop are kept but not sent to the decoder.
- If a click comes before SlimSAM has analysed the picture, the point is kept and the status
  line reads "Getting ready to select…"; the mask updates once the analysis is done.
- Status line while downloading: "Downloading the subject finder · x of y MB" (same style as
  OpenCV's today); while U2-Netp runs: "Finding the subject…".
- If the result is almost empty: "Found almost nothing: click the subject in Keep mode."
- The cut-out still trims to the subject's box and is traced as a photo (`photo: true`), so
  Size and Fit to rows size the subject. Unchanged from today.

## Loading

- Files, self-hosted in `docs/models/` like the Sketch model, each with its licence file:
  - `u2netp.onnx` (about 4.6 MB, Apache-2.0, from the rembg releases)
  - SlimSAM-77 quantized encoder and decoder (about 8.9 + 4.9 MB, Apache-2.0,
    Xenova/slimsam-77-uniform)
  - plus the ONNX Runtime wasm already in `docs/vendor/ort/` (15 MB, shared with Sketch).
- A `subject` entry in `TOOL_FILES` (`loading.js`) lists them with their sizes.
- **Trigger:** the first time Drawing mode shows (the `labelmaker:tab` event, or the page
  opening in it), drawing.js tells the worker to start downloading and loading the
  three sessions. Nothing loads in Label mode.
- **When a picture is added** (including the sample), the worker starts SlimSAM's image
  encoder on the whole uncropped source and caches the embedding until the source changes.
  It also runs U2-Netp then, on the picture as currently cropped, so the guess is ready by the
  time Subject only is ticked; a crop change reruns U2-Netp (not the encoder) when Subject only
  is on.

## Architecture

### `docs/draw/subject-worker.js` (new, module worker)
Modelled on `sketch-worker.js`: ONNX Runtime WASM, `numThreads = 1`, files fetched with
`fetchTool("subject", …)` so progress is reported, wasm handed over as bytes. Holds the three
sessions, the current picture's `pid` and its SAM embedding. Requests run one at a time, in
the order they arrive. Messages (each request carries an `id`; inputs are planar Float32
arrays prepared on the page, transferred):

| In | Does | Out |
|---|---|---|
| `{ type: "load" }` | downloads and creates the sessions (idempotent) | `{ status }` messages, then `{ id }` |
| `{ type: "picture", pid, input }` | runs the SAM encoder on `input` (3 × 1024², the source padded) and keeps the embedding for this `pid`; if a newer picture arrived while it waited, it is skipped | `{ id }`, or `{ id, error: "superseded" }` |
| `{ type: "guess", input }` | runs U2-Netp on `input` (3 × 320², the cropped picture) | `{ id, prob }` (320², not yet stretched) |
| `{ type: "select", pid, coords, labels }` | runs the decoder with that picture's embedding (waits for it if needed) | `{ id, masks, scores }` (3 × 256² logits, 3 predicted IoUs) |
| any | on failure | `{ id, error }`; failed sessions are dropped so the next request retries |

Each request starts with a `{ status: { stage: "run" } }`, so the page's quiet timers (2 minutes
without news fails everything and restarts the worker) don't fire on requests queued behind a
slow one; the page shows nothing for it.

The worker does no image maths beyond running the models. Inputs are prepared and outputs
turned into masks by pure helpers on the page side.

### `docs/draw/subject.js` (reworked)
Keeps: `subjectBounds`, `maskCanvas`, `cutOut`, `workSize`, and the tidy-up of specks and
holes (`tidyMask`, below).
Removes: GrabCut (`initialLabels`, `applyMarks`, `marksFromPixels`, `MARK_COLOR`,
`findSubject`'s OpenCV path). Subject only no longer needs OpenCV.

Pure helpers (tested in Node):
- `toPlanar(rgba, w, h, padW, padH)`: RGBA to the models' input, planar Float32 with ImageNet
  mean/std, zero-padded right and bottom.
- `samSize(w, h)`: the size SlimSAM sees the source at (long side 1024).
- `stretch(values)`: U2-Netp's map min-max stretched to 0..1, as rembg does.
- `resample(values, vw, vh, rect, W, H, cut)`: the part `rect` of a map, bilinear-scaled to
  W x H, then thresholded (0.5 for U2-Netp, 0 for SAM logits), so edges aren't stair-stepped.
  Also cuts the crop box out of SlimSAM's source-frame masks.
- `pointsInCrop(points, crop)`: the points inside the crop box.
- `samPrompt(points, rw, rh)`: points to the decoder's coordinates and labels.
- `cropInSamMask(crop, rw, rh)`: the crop box in SlimSAM's 256² masks.
- `iou(a, b)`: overlap over union.
- `pickMask(candidates, scores, guess, marked)`: which candidate to use (see drawing.js below).
- `withAnchor(points, guess, w, h, crop)`: with no keep point, adds one at the middle of
  U2-Netp's guess, for SlimSAM's prompt only.
- `pointPixels(points, crop, w, h)`: the pixels the points fall on, 1 keep, 0 remove.
- `tidyMask(mask, w, h, minPx, marked)`: drops small islands and fills small holes, except an
  island with a keep point on it or a hole with a remove point in it.

Browser-side functions (module functions; the module owns the worker):
- `preloadSubject()`: downloads and starts the models.
- `analyseSubject(source)`: SlimSAM looks at the source, once per picture; returns the record
  `{ pid, rw, rh, ready, done }`.
- `guessSubject(cropped)`: U2-Netp's guess, once per cropped picture.
- `findSubject(source, cropped, crop, points, status)`: the mask for the crop, reporting
  status (download, start, wait, trace).

### `docs/draw/drawing.js`
- `subject.marks` becomes `subject.points: [{ kind: "keep" | "remove", u, v }]` in fractions
  of the source picture.
- Pointer handling on the thumbnail: a click in Keep or Remove mode adds a point (no strokes,
  no brush radius) when the pointer comes up less than 6 CSS px from where it went down; a
  cancelled pointer adds nothing. Points are drawn as dots on the thumbnail.
- The mask to use: no points in the crop → U2-Netp's guess for the current crop; points →
  SlimSAM with those points. If none of them is a keep point, `withAnchor` adds one at the
  middle of the guess to SlimSAM's prompt, since SlimSAM given only Remove points selects
  nothing. The decoder returns three candidate masks, cut to the crop; `pickMask` takes the
  ones that go against the fewest points (a keep pixel left out, a remove pixel kept in), and
  of those the one that overlaps U2-Netp's guess most, or, if the guess is empty or none
  overlaps it by 0.1 IoU, the one with the best predicted score.
- The existing `subjectRun` counter discards stale results, as today.
- Calls `preloadSubject()` on the first switch to Drawing mode, and `guessSubject()` and
  `analyseSubject()` whenever the picture or crop changes there.

### `docs/index.html`
- No new hook: drawing.js already hears `labelmaker:tab` when the view changes, and checks
  whether `#drawing` is showing.
- Keep/Remove button hints and the subject help text say "click" instead of "paint".

## Errors

- A failed download or session creation: the status line shows the error and Subject only
  stays ticked; the next tick or click retries (the worker dropped the failed sessions, and
  the page forgets a failed look or guess).
- A failed run: the status line shows the error. If the last cut-out was for the same crop it
  stays; if the crop has changed since, the plain cropped picture is traced instead, so the
  old crop's cut-out can't stay printable.
- Any result whose `pid`/`id` no longer matches the current picture or run is ignored, and a
  picture superseded while queued is never encoded.
- The worker going quiet for 2 minutes fails everything in flight and restarts it.

## Trade-offs

- SlimSAM's masks are 256² over the whole source picture, so a tight crop gets only the few
  mask pixels inside it, scaled up: its edge is coarser than U2-Netp's guess, which is made on
  the cropped picture itself.

## Testing

- Unit tests in `tests/subject.test.js` for every pure helper above: input shapes and
  normalisation, coordinate round-trips (crop ↔ source ↔ 1024 frame), upscale-threshold on
  small hand-made maps, clipping, and the tidy-up with points as markers.
- Manual browser check on the sample picture and the photos from the 12-14 notes (deer,
  lifeguard chair, Flatiron, portrait, woman against a bright sky), with and without clicks.

## Step zero: timing and quality check (done 2026-12-15)

Before any UI work, a throwaway page in the scratchpad runs U2-Netp and SlimSAM single-threaded
on those photos and records: download size, session start time, U2-Netp time, encoder time,
decoder time per click, and how good the masks look.
**Go/no-go:** encoder ≤ about 8 s, decoder ≤ about 300 ms, U2-Netp ≤ about 2 s, and U2-Netp's
guess usable on most of the photos. If not, stop and revisit with the user (fallbacks: MobileSAM,
or B: SlimSAM only).
Results are added to this file.

### Results

Measured in Node 22 with the page's own ONNX Runtime build (`docs/vendor/ort`, WASM, one
thread), which runs at about the browser's speed:

| | Download | Session start | Run |
|---|---|---|---|
| U2-Netp (`u2netp.onnx`, rembg v0.0.0 release) | 4.6 MB | 0.25 s | 1.7 s |
| SlimSAM encoder (`vision_encoder_quantized.onnx`) | 8.9 MB | 0.4 s | 6.8 s |
| SlimSAM decoder (`prompt_encoder_mask_decoder_quantized.onnx`) | 4.9 MB | 0.1 s | 0.17 s, 1 to 6 points |

All within the go/no-go limits.

Model I/O as exported:
- U2-Netp: in `input.1` [1,3,320,320] (RGB/255, ImageNet mean/std); seven outputs
  [1,1,320,320], the first (`outputNames[0]`) is the fused map, already 0..1; min-max
  normalise it as rembg does.
- Encoder: in `pixel_values` [1,3,1024,1024] (long side resized to 1024, RGB/255, ImageNet
  mean/std, zero-padded right and bottom); out `image_embeddings` and
  `image_positional_embeddings`, both [1,256,64,64].
- Decoder: in `input_points` [1,1,N,2] float32 (x, y in the resized, unpadded 1024 frame),
  `input_labels` [1,1,N] int64 (1 keep, 0 remove), and the two embeddings. **There is no box
  input** (hence pick-by-overlap above). Out `iou_scores` [1,1,3] and `pred_masks`
  [1,1,3,256,256] logits over the padded 1024² frame: keep the top-left
  round(rh/4) x round(rw/4), scale up, threshold at 0.

Quality, on OpenCV's sample photos (apple, baboon, building, butterfly, messi5, starry_night)
and the bundled line-art sample, with one automatic keep click at the guess's centre:
- U2-Netp's guess alone was clean on the apple, the baboon's face, the butterfly and the
  footballer against a busy crowd: on the last two it beat every single-click SAM candidate.
- Picking the SAM candidate by IoU with the guess chose the right one in every case.
- Weak: the building (no clear subject; both models struggle), and line art, where SAM selects
  the white inside the lines. Subject only isn't meant for line art.
