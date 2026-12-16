# Tape Plotter

![Tape Plotter: a line drawing split across three strips of tape, beside labels printed in Blackletter, Serif and Digital](art/tape-plotter.webp)

New firmware and a browser app that turn the [CrunchLabs Hack Pack Label Maker](https://www.crunchlabs.com/products/label) (Hack Pack box 3) into a pen plotter for tape. Print labels in three fonts, or turn a picture into line art and draw it strip by strip on the roll, then lay the strips back together into one image.

**Open the app:** https://dangervalentine.github.io/tape-plotter/

## What you need

- **The label maker**, built from the kit. The [product page](https://www.crunchlabs.com/products/label) and the [Hack Pack IDE](https://ide.crunchlabs.com/editor/label-maker) have the build and the stock code.
- **A computer with Chrome or Edge** (Windows, Mac, Linux or ChromeOS). Firefox, Safari and phones don't support Web Serial.
- **The USB cable** from the kit, plus masking tape and a pen in the holder.
- **The [Arduino IDE](https://www.arduino.cc/en/software)** for a one-time firmware upload (below). The stock firmware doesn't understand the web app's commands.
- **A CH340 driver**, only if the label maker doesn't show up as a serial port. Windows 10/11 usually installs it automatically; older Macs can get it from the chip maker, [WCH](https://www.wch-ic.com/).

To go back to the stock firmware at any time, upload the Label Maker from the [Hack Pack IDE](https://ide.crunchlabs.com/editor/label-maker).

## What it adds

### Labels

- **Three fonts, picked from a menu at start-up:** Blackletter, Serif, and a 14-segment Digital face. Upper and lower case, digits, and `! ? , . # @`.
- **Print from Chrome over USB:** type a label (or a whole list), see a preview drawn from the exact strokes the pen will follow, and press Print. Uses the Web Serial API, so there is nothing to install.
- **Stable memory use:** the stock sketch filled 83% of the Uno's 2 KB of RAM before it started, which showed up as random glitches. Fonts and text now live in flash; this version uses about 39% of RAM, drawing mode included.
- **The joystick still works.** Choose a font with the joystick, type with up/down, print with the button. Push left on an empty label to get back to the font menu.

### Drawings

- **Picture to line art in the browser:** drop in a picture and the page traces its outlines. *Sharp edges* uses OpenCV.js (Canny edge detection); *Sketch* runs a small neural network ([informative-drawings](https://github.com/carolineec/informative-drawings), ONNX Runtime) for a hand-drawn look. Nothing is uploaded. Each tool downloads once, the first time it's used (about 10 MB for Sharp edges, 32 MB for Sketch), with progress on the page. Drawing mode opens with a sample line drawing so there's something to preview straight away. *Subject only* cuts the background away: [U2-Netp](https://github.com/xuebinqin/U-2-Net) guesses the subject, and [SlimSAM](https://github.com/czg1225/SlimSAM) selects it from clicks (about 33 MB, downloaded when Drawing mode first opens).
- **Shading with dots:** a Shading slider adds the picture's tones as pen dots on an even grid (error diffusion), more where it is darker. Pen dots on tape show only a few clearly different shades, so the picture's tones are grouped into 2 to 5 bands taken from its own range (near-white stays bare, large near-black areas are solid, and thin black outlines are left to the pen lines), and each band prints as its own even density. Fills only a little apart in the picture still come out clearly different on tape. Set the Pen tip width so the dots are spaced for your pen (a fine liner and a Sharpie need very different spacing); the preview draws lines and dots at that width. Dots are slow (a few per second), so the time estimate updates as you move the sliders. The press time is under Calibration.
- **Sized in inches, split into strips:** pick the size (up to 7" along the tape, 4" by default). Anything taller than one strip is cut into rows, and tall pictures can be turned sideways to use fewer strips. A position slider and *Fit to 1/2/3 rows* buttons balance the drawing across strips, with optional overlap.
- **Strip by strip:** the X motor turns the spool, so the tape stays on the roll. After each row the plotter waits while you tear the strip off, then carries on when you press the joystick button or **Continue**. Every strip is the same length and has an alignment mark at each end for laying them back together.
- **Preview first:** see the strips and the assembled drawing, with the stroke count and an estimated time, before anything moves. Progress shows on the page and the LCD while it draws.
- **Calibration:** draw a test box, measure it with a ruler and enter the roll's diameter, and sizes come out true.

## Hardware

The Hack Pack label maker: an Uno-compatible board (ATmega328P with a CH340 USB chip), two 28BYJ-48 steppers, a servo for the pen, a 16x2 I2C LCD and a joystick. No changes to the wiring.

## Flashing the firmware

1. Install the [Arduino IDE](https://www.arduino.cc/en/software).
2. Install these libraries from the Library Manager: **ezButton**, **LiquidCrystal I2C** (Frank de Brabander), **Servo**, **Stepper**.
3. Open `Label_fonts/Label_fonts.ino`, choose **Arduino Uno** and the label maker's port, and upload.

Or with `arduino-cli`:

```sh
arduino-cli lib install ezButton "LiquidCrystal I2C" Servo Stepper
arduino-cli compile --fqbn arduino:avr:uno Label_fonts
arduino-cli upload  --fqbn arduino:avr:uno -p COM7 Label_fonts
```

Only one program can hold the serial port at a time: close the IDE's Serial Monitor before connecting from the web page, and disconnect the page before uploading.

## USB commands

The page speaks a small line protocol at 9600 baud. You can type these into any serial monitor too.

| Send | Reply |
|---|---|
| `PING` | `READY` |
| `FONTS` | `FONTS Blackletter\|Serif\|Digital` |
| `FONT <n>` | `OK FONT <n>` (0-based) |
| `PRINT <text>` | `BUSY`, then `DONE` when the pen is finished (1 to 40 characters) |

Drawings stream one move at a time. Heights are motor steps from 0 at the tape's bottom edge to 4000 at its top edge; the firmware adds the gap between the carriage's bottom stop and the tape (`Y_TAPE_BOTTOM`).

| Send | Reply |
|---|---|
| `M <x> <y>` | `OK` after moving there with the pen up |
| `D <x> <y>` | `OK` after drawing a line to there |
| `P <x> <y> [ms]` | `OK` after moving there with the pen up and pressing a dot for `ms` (default 80, up to 1000) |
| `MARK` | `OK` after an alignment mark across the tape at the current X |
| `ROWEND <n> <total>` | `WAIT` while the strip is torn off, then `RESUMED` after the button or `CONTINUE` |
| `CONTINUE` | ends the wait; `IGNORED` if nothing is waiting |
| `DRAWEND` | `OK` once the pen is up and the motors are off |
| `STOP` | `STOPPED`: pen up, drawing abandoned |

Anything else gets `ERR <reason>`. Opening the port restarts the board; it homes the pen and sends `READY` after about 15 seconds.

## Changing the fonts

The fonts are generated, not hand-written. `tools/make_fonts.py` converts single-stroke [Hershey fonts](https://en.wikipedia.org/wiki/Hershey_fonts) into a compact point list and writes it twice, to `Label_fonts/fonts.h` for the board and `docs/fonts.js` for the page, so the preview and the plotter always agree.

```sh
pip install Hershey-Fonts pillow
python tools/make_fonts.py --preview preview.png
```

Edit the `FONTS` list at the top of the script to swap a face (for example `hershey:futural` for a modern sans or `hershey:scripts` for cursive), then re-upload the sketch. Flash is the limit: the three fonts and drawing mode bring the sketch to about 91% of the Uno's 32 KB.

## Running it locally

The page needs a real web server (ES modules and the Sketch model's worker don't run from `file://`), and Python's built-in server on Windows sends `.mjs` files with the wrong type. Use the included one:

```sh
python tools/serve.py 8770     # then open http://localhost:8770/
```

## Tests

The drawing pipeline (tracing, strip layout, calibration and the print loop) has unit tests that run on Node 20 or newer:

```sh
npm test
```

## Layout

```
Label_fonts/   Arduino sketch and the generated fonts.h
docs/          the web app, served by GitHub Pages
docs/draw/     drawing mode: tracing, strip layout, preview, calibration and printing
docs/vendor/   OpenCV.js and ONNX Runtime Web, loaded only when a drawing needs them
docs/models/   ONNX models: Sketch, and Subject only's U2-Netp and SlimSAM
tests/         unit tests for docs/draw
tools/         font converter and local server
design/        drawing-mode design notes and plan
art/           title art, its HTML source and the traced line drawing
```

## Credits

- Based on the CrunchLabs LabelMaker code, MIT licensed. See [LICENSE](LICENSE).
- Hershey fonts by Dr. A. V. Hershey (U.S. National Bureau of Standards, 1967), read through the [Hershey-Fonts](https://pypi.org/project/Hershey-Fonts/) Python package.
- [OpenCV](https://opencv.org/) (OpenCV.js 4.10.0), Apache 2.0. See `docs/vendor/LICENSE-opencv.txt`.
- [U²-Net](https://github.com/xuebinqin/U-2-Net) (U2-Netp, ONNX export from [rembg](https://github.com/danielgatis/rembg)), Apache 2.0. See `docs/models/LICENSE-u2netp.txt`.
- [SlimSAM](https://github.com/czg1225/SlimSAM) (SlimSAM-77, [Xenova's quantized ONNX export](https://huggingface.co/Xenova/slimsam-77-uniform)), Apache 2.0. See `docs/models/LICENSE-slimsam.txt`.
- [ONNX Runtime Web](https://onnxruntime.ai/) 1.31.1, MIT. See `docs/vendor/ort/LICENSE-onnxruntime.txt`.
- The Sketch model is the contour style from [Learning to generate line drawings that convey geometry and semantics](https://github.com/carolineec/informative-drawings) (Chan, Durand and Isola, CVPR 2022), MIT. See `docs/models/LICENSE-informative-drawings.txt`.
- Title art line drawing by Danger Valentine.
