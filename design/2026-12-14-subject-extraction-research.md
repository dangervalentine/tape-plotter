# Subject extraction: research notes (2026-12-14)

Goal: remove the background so only the subject is traced. Constraints: static site on GitHub
Pages (no COOP/COEP, so single-threaded WASM), and we already ship onnxruntime-web (WASM) and
OpenCV.js 4.x.

## How it fits the pipeline

`drawing.js` now builds the traced picture as `source → crop → picture`. A subject mask adds
one more step, `source → crop → mask → picture`, with alpha set to 0 outside the subject.
`trace.js`, `sketch.js` and `pictureTone` already draw transparent pixels against white, so
nothing downstream needs to change. The mask should be computed on the cropped picture, and the
crop box is a free hint about where the subject is.

## Options

### 1. Zero download: OpenCV GrabCut
- `cv.grabCut` is in the default opencv.js build (imgproc whitelist in `opencv_js.config.py`).
- API: `cv.grabCut(rgb /*CV_8UC3*/, mask, rect, bgdModel, fgdModel, iters, cv.GC_INIT_WITH_RECT | GC_INIT_WITH_MASK)`.
  Convert our RGBA with `COLOR_RGBA2RGB` first.
- Automatic start: a rectangle inset 5–10% inside the crop. The crop box doubles as the "box
  around the subject" prompt.
- Refinement: paint user clicks or strokes into the mask as `GC_FGD`/`GC_BGD` and re-run with
  `GC_INIT_WITH_MASK`.
- Slow on big images, so downscale to about 400–500 px, then upscale and feather the mask.
  Timing is unmeasured; my guess is 0.3–2 s.
- Works best when the subject's colours differ from the background's. It is weak on busy
  backgrounds.

### 2. Automatic, "smart": a small salient-object model
| Model | Size | License (weights) | Notes |
|---|---|---|---|
| **U2-Netp** | 4.6 MB | Apache-2.0 | 320² input, general objects; `u2netp.onnx` in rembg releases |
| MODNet | 6.6 MB uint8 / 26 MB | Apache-2.0 | people only (portrait matting); Xenova/modnet |
| ISNet general-use | 179 MB (44 MB int8 repack) | Apache-2.0 (DIS repo) | much better edges, 1024²; around 15 s single-threaded (img.ly measurement) |
| BiRefNet-lite | 115 MB fp16 | MIT | best quality, out-of-memory reports at 1024², impractical here |
| RMBG-1.4 / 2.0 | 44–1000 MB | **non-commercial** | avoid |
| @imgly/background-removal | 42–168 MB | **AGPL-3.0** | avoid |

U2-Netp is the right first try. It is about the size of the CSS and would run in the existing
`sketch-worker.js` pattern (same ORT runtime, so no second 15 MB wasm download once Sketch has
loaded). Its output is a soft 0..1 saliency map at 320², so threshold it, or better, use it to
seed GrabCut (`PR_FGD`/`PR_BGD`, with an eroded core as `FGD`) for crisp edges at full size.

### 3. Select the subject with a tool: SAM-family click and box prompts
| Model | Encoder + decoder | License | Notes |
|---|---|---|---|
| **SlimSAM-77** (quantized) | 8.9 + 4.9 MB | Apache-2.0 | Xenova/slimsam-77-uniform |
| MobileSAM (quantized) | 11 MB + SAM decoder | Apache-2.0 | rembg `mobile_sam.*.onnx` |
| SAM 2.1 tiny int8 | 53 + 8.7 MB | Apache-2.0 | external `.onnx_data`, heavier |
| EdgeSAM | — | non-commercial | avoid |

The encoder runs once per picture (estimated at a few seconds on one thread, not yet measured).
The decoder (about 4M parameters) runs on each click, probably in tens of ms. Prompts are points
(include/exclude) and a box, and the crop box can be the box prompt. The UI would be: click the
thumbnail to add a green "keep" point, Alt-click or a toggle for a red "remove" point, and show
the mask live.

## Recommendation

1. **First step (no download):** a "Subject only" toggle that runs GrabCut with the crop box
   as the rectangle. Then add keep/remove clicks on the thumbnail that paint into the GrabCut
   mask. This reuses OpenCV, which Sharp edges already loads.
2. **Smart automatic:** add U2-Netp (4.6 MB, Apache-2.0) as the default "Find subject", with
   its mask refined by GrabCut. Add it to `TOOL_FILES` so the loading card shows its download.
3. **Best click-to-select:** SlimSAM-77 quantized (about 14 MB, Apache-2.0) with keep/remove
   points plus the crop box as the box prompt. Do this if GrabCut's clicks prove too weak on
   busy photos.

Benchmark each one with `ort.env.wasm.numThreads = 1` before committing to it. Apart from
img.ly's ISNet figure, the timings above are estimates.

## What was built (option 1, GrabCut)

`docs/draw/subject.js`, with "Subject only" in the picture zone:
- **Speed:** measured on 800×600 photos, GrabCut at a 300 px working size with 5 iterations
  takes about 0.4–0.8 s on the main thread. At 400 px it takes about 1.3 s.
- **First guess:** the edge band (5%) counts as *sure* background. A band of only "probably
  background" often kept 70–100% of the picture. With a sure band, a deer, a lifeguard chair,
  the Flatiron building and a portrait came out clean. A woman against a bright sky did not:
  the sky stayed until Remove was painted over it.
- **Marks:** Keep and Remove strokes become sure subject and sure background. A Remove stroke
  that touches the subject teaches GrabCut the subject's colours as background and can wipe it
  out, so Undo matters.
- **Trim:** the cut-out is trimmed to the subject's box, so Size and "Fit to rows" size the
  subject. trace.js is told it's a photo (`photo: true`): otherwise the cut-out, mostly white,
  passes for line art and is traced as a blob.

## Sources
U2-Net license: github.com/xuebinqin/U-2-Net · rembg models: github.com/danielgatis/rembg ·
DIS/ISNet: github.com/xuebinqin/DIS · BiRefNet: github.com/ZhengPeng7/BiRefNet ·
MODNet: huggingface.co/Xenova/modnet · RMBG: huggingface.co/briaai/RMBG-1.4 ·
img.ly (AGPL, WASM timings): img.ly/blog/browser-background-removal-using-onnx-runtime-webgpu ·
SlimSAM: huggingface.co/Xenova/slimsam-77-uniform · MobileSAM: github.com/ChaoningZhang/MobileSAM ·
SAM 2.1: huggingface.co/onnx-community/sam2.1-hiera-tiny-ONNX · EdgeSAM license:
github.com/chongzhou96/EdgeSAM · GrabCut in opencv.js: opencv/platforms/js/opencv_js.config.py
