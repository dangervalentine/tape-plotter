# Label Maker

![Label Maker: three strips of masking tape printed in Blackletter, Serif and Digital](art/label-maker.webp)

New firmware and a browser front end for the [CrunchLabs Hack Pack Label Maker](https://www.crunchlabs.com/products/label) (Hack Pack box 3), a small pen plotter that draws on masking tape.

**Open the app:** https://dangervalentine.github.io/label-maker/

## What you need

- **The label maker**, built from the kit. The [product page](https://www.crunchlabs.com/products/label) and the [Hack Pack IDE](https://ide.crunchlabs.com/editor/label-maker) have the build and the stock code.
- **A computer with Chrome or Edge** (Windows, Mac, Linux or ChromeOS). Firefox, Safari and phones don't support Web Serial.
- **The USB cable** from the kit, plus masking tape and a pen in the holder.
- **The [Arduino IDE](https://www.arduino.cc/en/software)** for a one-time firmware upload (below). The stock firmware doesn't understand the web app's commands.
- **A CH340 driver**, only if the label maker doesn't show up as a serial port. Windows 10/11 usually installs it automatically; older Macs can get it from the chip maker, [WCH](https://www.wch-ic.com/).

To go back to the stock firmware at any time, upload the Label Maker from the [Hack Pack IDE](https://ide.crunchlabs.com/editor/label-maker).

## What it adds

- **Three fonts, picked from a menu at start-up:** Blackletter, Serif, and a 14-segment Digital face. Upper and lower case, digits, and `! ? , . # @`.
- **Print from Chrome over USB:** type a label (or a whole list), see a preview drawn from the exact strokes the pen will follow, and press Print. Uses the Web Serial API, so there is nothing to install.
- **Stable memory use:** the stock sketch filled 83% of the Uno's 2 KB of RAM before it started, which showed up as random glitches. Fonts and text now live in flash; this version uses about 38% of RAM.
- **The joystick still works.** Choose a font with the joystick, type with up/down, print with the button. Push left on an empty label to get back to the font menu.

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

Anything else gets `ERR <reason>`. Opening the port restarts the board; it homes the pen and sends `READY` after about 10 seconds.

## Changing the fonts

The fonts are generated, not hand-written. `tools/make_fonts.py` converts single-stroke [Hershey fonts](https://en.wikipedia.org/wiki/Hershey_fonts) into a compact point list and writes it twice, to `Label_fonts/fonts.h` for the board and `docs/fonts.js` for the page, so the preview and the plotter always agree.

```sh
pip install Hershey-Fonts pillow
python tools/make_fonts.py --preview preview.png
```

Edit the `FONTS` list at the top of the script to swap a face (for example `hershey:futural` for a modern sans or `hershey:scripts` for cursive), then re-upload the sketch. Flash is the limit: the three current fonts bring the sketch to about 85% of the Uno's 32 KB.

## Layout

```
Label_fonts/   Arduino sketch and the generated fonts.h
docs/          the web app, served by GitHub Pages
tools/         font converter
art/           title art and its HTML source
```

## Credits

- Based on the CrunchLabs LabelMaker code, MIT licensed. See [LICENSE](LICENSE).
- Hershey fonts by Dr. A. V. Hershey (U.S. National Bureau of Standards, 1967), read through the [Hershey-Fonts](https://pypi.org/project/Hershey-Fonts/) Python package.
