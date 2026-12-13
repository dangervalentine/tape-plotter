# Sketch model notes

## What we ship

`docs/models/informative-drawings-contour.onnx` (17,217,765 bytes, about 16.4 MiB, fp32, sha256 `d8f1e00078260e241f452889a0b8f0ece8e15411addef22f3b27382100b54731`).

This is the **contour_style** generator from Chan, Durand and Isola, "Learning to generate line drawings that convey geometry and semantics" (CVPR 2022). I exported it to ONNX myself. It is opset 17 and has a dynamic batch, height and width.

License text: `docs/models/LICENSE-informative-drawings.txt`.

## Sources

- Code: https://github.com/carolineec/informative-drawings
- Weights: the repo README links to `model.zip` on Google Drive: https://drive.google.com/file/d/1MIdHzecxz-z0uY3ARL_R40DlKcuQxiDk/view. It holds `model/{contour_style,anime_style,opensketch_style}/netG_A_latest.pth`, each 17,173,511 bytes. The contour_style file's sha256 is `e8b6ec6d...3ece5f`.
- Author's Hugging Face Space: https://huggingface.co/spaces/carolineec/informativedrawings. Its `model.pth` is byte-identical to anime_style (sha256 `c686ced2...`), and its `model2.pth` is byte-identical to opensketch_style (`30a53478...`). The Space does not include contour_style.
- Existing ONNX conversion: https://huggingface.co/rocca/informative-drawings-line-art-onnx (josephrocca, used by the demo at https://github.com/josephrocca/image-to-line-art-js). I ran it, and its output is numerically identical to my anime_style export, so it is the anime style. It is not contour_style. That HF repo has no license field and its README only says "All credit to this repo". I did not use it.
- Other ONNX copies found on HF but not checked: `backnotprop/informative-drawings-image-to-opensketch-onnx` and `Luoaho/image-to-line-drawing-onnx`.

## License findings

- The GitHub repo LICENSE is MIT, "Copyright (c) 2022 Caroline Chan" (https://github.com/carolineec/informative-drawings/blob/main/LICENSE). The GitHub API also reports `spdx_id: MIT`.
- The README says only "Pre-trained model is available [here](drive link)". It makes **no separate statement** about the weights' license.
- The author's HF Space README front matter declares `license: mit`, and that Space redistributes two of the three weight files.
- Verdict: the weights are distributed by the author from an MIT-licensed repository, and the author's own MIT-tagged Space redistributes sibling weights. That is reasonable grounds to treat them as MIT and redistribute them with the MIT notice. Strictly speaking, though, there is no sentence that explicitly says "the weights are MIT". The training data (photos and drawing datasets) carry their own terms, and the repo says nothing about them. If we want certainty, the clean fix is to ask the author or open an issue on the repo.

## Conversion

- I copied the generator class from the Space's `app.py`: `Generator(3, 1, n_residual_blocks=3, sigmoid=True)`. It has reflection pads, InstanceNorm, two stride-2 downsamples, three residual blocks, two ConvTranspose upsamples and a sigmoid.
- Export call: `torch.onnx.export(..., opset_version=17, dynamo=False)` with a 1x3x512x512 dummy input and dynamic axes.
- Ops used: Conv, ConvTranspose, InstanceNormalization, Pad (reflect), Relu, Sigmoid, Add, plus shape helpers. All of them ran in onnxruntime-web 1.31.1 (wasm).
- Tools: Python 3.13, torch 2.15.0+cpu, onnx 1.23.2, onnxruntime 1.32.0.
- The script is in the scratch folder: `C:\Users\victo\AppData\Local\Temp\claude\c8e753c23eadc3bd\e1feb91e-7bca-48c9-9fea-c4e0e68b1382\scratchpad\sketchmodel\scripts\convert.py`.

## Tensor I/O

- **Input** `input`: float32, `[N, 3, H, W]` with dynamic N, H and W. Channels are RGB in NCHW layout. Values are in 0..1, which is pixel/255 with **no** mean/std normalization (the Space uses plain `ToTensor()`).
- **Output** `output`: float32, `[N, 1, H, W]`, 0..1 after the sigmoid. **Lines are dark on white**: background is about 1.0 and line cores are about 0.0. Contour_style output is nearly binary.
- H and W should be multiples of 4. Otherwise the output comes back rounded up (a 513x387 input gives a 516x388 output). H and W must also be at least 4 or so, because the reflect pad fails on tiny inputs.

## Pre- and post-processing

1. Resize so the long side is about 512 to 768 px, with both sides rounded to a multiple of 4. The paper trained at 256, so larger inputs give finer, more detailed lines, and smaller inputs give bolder, simpler ones. Draw the image to a canvas, read the RGBA, drop alpha and write planar R, G, B floats divided by 255.
2. Run the model.
3. Threshold with `line = value < 0.5`. This is stable because the output is almost binary; 0.3 to 0.6 all give similar results. On the cat photo, 18% of pixels are under 0.5.
4. Strokes are thick (several px at 512 to 768), so thinning before tracing is required. Small specks and blobs appear in textured regions (fur, foliage). Drop connected components below a few dozen pixels before thinning.

## Performance

- Python onnxruntime CPU on this PC: about 150 to 170 ms at 512x384, about 320 to 380 ms at 768x512, and about 730 ms at 1024x768 (median of 3 runs after warm-up).
- onnxruntime-web 1.31.1, wasm, **single thread** under Node: about 6.4 s at 512x384. That is roughly 40x slower than native.
- Multi-threaded wasm needs cross-origin isolation (COOP/COEP headers), which GitHub Pages cannot set without a service-worker shim such as coi-serviceworker. The WebGPU execution provider would be much faster where the browser has it.
- In practice: run it once per photo in a Web Worker with a progress indicator, and cache the result while the user tweaks threshold or trace settings.

## Sample output

- Photo: `C:\Users\victo\AppData\Local\Temp\claude\c8e753c23eadc3bd\e1feb91e-7bca-48c9-9fea-c4e0e68b1382\scratchpad\sketchmodel\photos\cat.jpg`. Source: Wikimedia Commons "Cat November 2010-1a.jpg" by Alvesgaspar, CC BY-SA 3.0.
- Contour output: `C:\Users\victo\AppData\Local\Temp\claude\c8e753c23eadc3bd\e1feb91e-7bca-48c9-9fea-c4e0e68b1382\scratchpad\sketchmodel\photos\sample_output_contour.png`
- Same folder: `bike_*.png` (Commons "Left side of Flying Pigeon.jpg", CC BY 2.0), `bridge_*.png` (Commons "Golden Gate Bridge as seen from Battery East.jpg", CC BY-SA 4.0), and `*_anime_style.png` / `*_opensketch_style.png` for comparison.

## Observations and surprises

- **contour_style** gives clean, uniform-width outlines of object silhouettes and main features. It is the best fit for threshold, thin and trace. Its weakness is blobby filled patches in heavily textured areas (tabby fur, trees).
- **anime_style** (the one in josephrocca's ONNX and the Space's "style 1") gives thin, pencil-like lines with a lot of hatching and texture. It looks nicer as an image but produces many short noisy strokes on a plotter.
- **opensketch_style** gives loose construction-line sketches with long stray lines. It is not suitable here.
- All three weight files share the same architecture and size, so we could add another style later as a second 17 MB file.
- An fp16 conversion would roughly halve the file size, but fp16 support on the wasm backend is uneven, so I kept fp32.
