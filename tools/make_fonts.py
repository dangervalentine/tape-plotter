"""
Generates the font data for the label maker:
  Label_fonts/fonts.h  (the Arduino sketch)
  docs/fonts.js        (the web page preview; same bytes)

Each font is stored in flash (PROGMEM) as a list of points, 2 bytes per point:
  byte 0: x in font units; bit 7 set = "move here with the pen UP" (start of a stroke)
  byte 1: y in font units, measured up from the lowest descender (0 = bottom of the tape area)
Every glyph also has a start index into that list and an advance width.

Usage:  python make_fonts.py            -> writes both files
        python make_fonts.py --preview out.png   -> also renders every font from the generated data
Needs:  pip install Hershey-Fonts pillow
"""
import sys, os
from HersheyFonts import HersheyFonts

# Characters the label maker can print (space is handled as advance-only).
CHARSET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!?,.#@ "

# (name shown on the LCD, max 12 chars) , source
FONTS = [
    ("Blackletter", "hershey:gothiceng"),
    ("Serif",       "hershey:rowmant"),
    ("Digital",     "segments"),
]

RAW_BOTTOM = 16   # Hershey's descender line (raw y grows downward)

# ---------------------------------------------------------------- Hershey fonts
def hershey_glyphs(key):
    f = HersheyFonts(); f.load_default_font(key)
    out = {}
    for c in CHARSET:
        g = list(f.glyphs_for_text(c))[0]
        strokes = []
        for s in f.strokes_for_text(c):
            pts = []
            for (x, y) in s:
                p = (int(round(x)), int(round(RAW_BOTTOM - y)))   # flip so y grows upward
                if not pts or pts[-1] != p:
                    pts.append(p)
            if len(pts) == 1:          # single point -> pen tap (zero-length line)
                pts.append(pts[0])
            if pts:
                strokes.append(pts)
        w = int(g.char_width)
        if strokes and w <= 0:      # some Hershey glyphs (e.g. Roman Triplex 'J') ship with width 0
            xs = [x for st in strokes for x, _ in st]
            strokes = [[(x - min(xs) + 1, y) for x, y in st] for st in strokes]
            w = max(xs) - min(xs) + 3
        out[c] = (strokes, w)
    return out

# ---------------------------------------------------------------- 14-segment LED font
# Box: x 2..14, y 7 (baseline) .. 28 (cap height), middle at y 18, centre x 8.
L, R, CX, B, T, M = 2, 14, 8, 7, 28, 18
SEG = {
    'top': [(L, T), (R, T)],   'bot': [(L, B), (R, B)],
    'ul':  [(L, T), (L, M)],   'll':  [(L, M), (L, B)],
    'ur':  [(R, T), (R, M)],   'lr':  [(R, M), (R, B)],
    'ml':  [(L, M), (CX, M)],  'mr':  [(CX, M), (R, M)],
    'vu':  [(CX, T), (CX, M)], 'vd':  [(CX, M), (CX, B)],
    'dul': [(L, T), (CX, M)],  'dur': [(R, T), (CX, M)],
    'dll': [(L, B), (CX, M)],  'dlr': [(R, B), (CX, M)],
    'vl':  [(L, M), (CX, B)],  'vr':  [(CX, B), (R, M)],     # lower half of a V
}
LED = {
    'A': 'top ur lr ll ul ml mr',      'B': 'top ur lr bot vu vd mr',
    'C': 'top ul ll bot',              'D': 'top ur lr bot vu vd',
    'E': 'top ul ll bot ml',           'F': 'top ul ll ml',
    'G': 'top ul ll bot lr mr',        'H': 'ul ll ur lr ml mr',
    'I': 'top bot vu vd',              'J': 'ur lr bot ll',
    'K': 'ul ll ml dur dlr',           'L': 'ul ll bot',
    'M': 'ul ll ur lr dul dur',        'N': 'ul ll ur lr dul dlr',
    'O': 'top ur lr bot ll ul',        'P': 'top ul ll ur ml mr',
    'Q': 'top ur lr bot ll ul dlr',    'R': 'top ul ll ur ml mr dlr',
    'S': 'top ul ml mr lr bot',        'T': 'top vu vd',
    'U': 'ul ll bot lr ur',            'V': 'ul vl vr ur',
    'W': 'ul ll ur lr dll dlr',        'X': 'dul dur dll dlr',
    'Y': 'dul dur vd',                 'Z': 'top dur dll bot',
    '0': 'top ur lr bot ll ul dur dll','1': 'ur lr',
    '2': 'top ur mr ml ll bot',        '3': 'top ur lr bot mr',
    '4': 'ul ml mr ur lr',             '5': 'top ul ml mr lr bot',
    '6': 'top ul ll bot lr mr ml',     '7': 'top ur lr',
    '8': 'top ur lr bot ll ul ml mr',  '9': 'top ul ur ml mr lr bot',
    '?': 'top ur mr vd*',              '!': 'vu vd*',
    '#': 'ml mr vu vd ur lr ul ll',    '@': 'top ur ll ul bot mr vd',
    ',': '', '.': '', ' ': '',
}
def led_glyphs():
    out = {}
    for c in CHARSET:
        spec = LED.get(c.upper(), '')
        strokes = []
        for name in spec.split():
            short = name.endswith('*')          # '*' = stop above the baseline, leave room for a dot
            seg = list(SEG[name.rstrip('*')])
            if short:
                seg[1] = (seg[1][0], B + 5)
            strokes.append(seg)
        if c in '!?.':
            strokes.append([(CX, B), (CX, B)])        # dot
        if c == ',':
            strokes.append([(CX, B + 2), (CX - 2, B - 3)])
        out[c] = (strokes, 17)
    return out

# ---------------------------------------------------------------- build + emit
def build():
    fonts = []
    for name, src in FONTS:
        g = hershey_glyphs(src.split(':')[1]) if src.startswith('hershey:') else led_glyphs()
        fonts.append((name, g))
    ymin = min(y for _, g in fonts for s, _ in g.values() for st in s for _, y in st)
    ymax = max(y for _, g in fonts for s, _ in g.values() for st in s for _, y in st)
    xmin = min(x for _, g in fonts for s, _ in g.values() for st in s for x, _ in st)
    assert xmin >= 0, "negative x"
    return fonts, ymin, ymax

def encode(glyphs, ymin):
    pts, idx, wid = [], [], []
    for c in CHARSET:
        strokes, w = glyphs[c]
        idx.append(len(pts) // 2)
        wid.append(w)
        for st in strokes:
            for k, (x, y) in enumerate(st):
                assert 0 <= x < 128 and 0 <= y - ymin < 256, (c, x, y)
                pts += [x | (0x80 if k == 0 else 0), y - ymin]
    idx.append(len(pts) // 2)
    return pts, idx, wid

def write_header(path, fonts, ymin, ymax):
    L = ["// AUTO-GENERATED by tools/make_fonts.py -- edit that script, not this file.",
         "#pragma once", "#include <avr/pgmspace.h>", "",
         f"#define NUM_FONTS {len(fonts)}",
         f"#define FONT_NCHARS {len(CHARSET)}",
         f"#define FONT_YTOP {ymax - ymin}   // font units from lowest descender to highest ascender",
         f"#define FONT_BASELINE {7 - ymin}  // font units from bottom to the writing line", "",
         'const char FONT_CHARSET[] PROGMEM = "%s";' % CHARSET.replace('\\', '\\\\').replace('"', '\\"'), ""]
    total = 0
    for i, (name, g) in enumerate(fonts):
        pts, idx, wid = encode(g, ymin)
        total += len(pts) + 2 * len(idx) + len(wid)
        L.append(f"// ---- font {i}: {name} ({len(pts)//2} points)")
        L.append(f"const uint8_t font{i}_pts[] PROGMEM = {{")
        for k in range(0, len(pts), 24):
            L.append("  " + ",".join(str(v) for v in pts[k:k+24]) + ",")
        L.append("};")
        L.append(f"const uint16_t font{i}_idx[] PROGMEM = {{{','.join(map(str, idx))}}};")
        L.append(f"const uint8_t font{i}_w[] PROGMEM = {{{','.join(map(str, wid))}}};")
        L.append("")
    L.append("const uint8_t* const FONT_PTS[NUM_FONTS] = {%s};" % ",".join(f"font{i}_pts" for i in range(len(fonts))))
    L.append("const uint16_t* const FONT_IDX[NUM_FONTS] = {%s};" % ",".join(f"font{i}_idx" for i in range(len(fonts))))
    L.append("const uint8_t* const FONT_W[NUM_FONTS] = {%s};" % ",".join(f"font{i}_w" for i in range(len(fonts))))
    L.append("const char* const FONT_NAMES[NUM_FONTS] = {%s};" % ",".join(f'"{n}"' for n, _ in fonts))
    open(path, "w", encoding="utf-8", newline="\n").write("\n".join(L) + "\n")
    return total

def write_js(path, fonts, ymin, ymax):
    """Same encoded data as fonts.h, for the web page's preview (docs/fonts.js)."""
    import json
    data = {"charset": CHARSET, "ytop": ymax - ymin, "baseline": 7 - ymin, "fonts": []}
    for name, g in fonts:
        pts, idx, wid = encode(g, ymin)
        data["fonts"].append({"name": name, "pts": pts, "idx": idx, "w": wid})
    open(path, "w", encoding="utf-8", newline="\n").write(
        "// AUTO-GENERATED by tools/make_fonts.py -- same data as fonts.h\n"
        "window.LABEL_FONTS = " + json.dumps(data, separators=(",", ":")) + ";\n")

def preview(path, fonts, ymin, ymax):
    """Render every font by DECODING the same byte arrays the Arduino will use."""
    from PIL import Image, ImageDraw, ImageFont
    s, rowh = 2.4, int((ymax - ymin) * 2.4) + 30
    lines = [CHARSET[0:26], CHARSET[26:52], CHARSET[52:].strip(), "Workshop Tools  #42"]
    W, H = 2000, 60 + len(fonts) * (60 + len(lines) * rowh)
    img = Image.new("RGB", (W, H), "white"); d = ImageDraw.Draw(img)
    try: lab = ImageFont.truetype("arialbd.ttf", 28)
    except Exception: lab = ImageFont.load_default()
    y0 = 20
    for name, g in fonts:
        pts, idx, wid = encode(g, ymin)
        d.text((30, y0), name, font=lab, fill=(150, 30, 30)); y0 += 50
        for text in lines:
            x = 40; base = y0 + rowh - 10
            for c in text:
                ci = CHARSET.index(c)
                prev = None
                for p in range(idx[ci], idx[ci + 1]):
                    bx, by = pts[2 * p], pts[2 * p + 1]
                    move = bx & 0x80; bx &= 0x7F
                    cur = (x + bx * s, base - by * s)
                    if not move and prev:
                        d.line([prev, cur], fill=(20, 20, 20), width=3)
                        if prev == cur: d.ellipse([cur[0]-2, cur[1]-2, cur[0]+2, cur[1]+2], fill=(20, 20, 20))
                    prev = cur
                x += wid[ci] * s + 4 * s
            y0 += rowh
    img.save(path)

if __name__ == "__main__":
    here = os.path.dirname(os.path.abspath(__file__))
    fonts, ymin, ymax = build()
    root = os.path.join(here, "..")
    total = write_header(os.path.join(root, "Label_fonts", "fonts.h"), fonts, ymin, ymax)
    print(f"fonts.h written: {total} bytes of flash, y range {ymin}..{ymax}")
    write_js(os.path.join(root, "docs", "fonts.js"), fonts, ymin, ymax)
    print("docs/fonts.js written")
    if "--preview" in sys.argv:
        out = sys.argv[sys.argv.index("--preview") + 1]
        preview(out, fonts, ymin, ymax); print("preview:", out)
