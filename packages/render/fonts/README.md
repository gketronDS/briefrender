# The caption font

`Inter-SemiBold.otf` is the one font used to draw captions and the watermark. There is no
fallback font (decision D11): text with a character this font cannot draw is refused before
anything is drawn, naming the characters.

- What it is: Inter 4.0, SemiBold, as packaged by Debian (`fonts-inter 4.0+ds-1`), copied
  byte for byte. sha256 `bd68706b7bf8b3c580ae57685a2116bb1704b3a9998309ccfec7cd486f8a593e`,
  624,244 bytes, 2,048 units per em.
- Licence: SIL Open Font License 1.1, in `OFL.txt` beside it (copied from Debian's copyright
  file for the package). The licence allows bundling the font with software.
- Why it is committed: the manifest pins the font by its sha256, so a caption is broken into
  lines with the same widths the export draws it with, on any machine. The export refuses to
  run with a different file.

## The metrics file

`inter-semibold.metrics.json` holds the font's character coverage and advance widths (in font
units), its units per em, ascender and descender. The render code reads only this file to
measure text; it needs no font library.

It was made once from the committed font by a script kept outside this repository (no Python is
committed), with fontTools 4.69.1 (the file's `origin` field says so):

```bash
uv run --no-project --with fonttools python <campaign folder>/parity/make_font_metrics.py \
    --font packages/render/fonts/Inter-SemiBold.otf --out packages/render/fonts/inter-semibold.metrics.json
```

Kerning is not in the metrics. FFmpeg kerns when it draws, so a drawn line is 0.3 % to 3.4 %
narrower than the sum of its advances (measured). Breaking lines by advances is therefore on
the safe side, and each line is centred by FFmpeg on its drawn width.

The font and the metrics file are replaced together or not at all: a test checks that the
metrics' `font_sha256` is the font file's sha256.

# The slide fonts

The slides of a brief are drawn with these fonts: Liberation Sans (regular and bold), Carlito
(regular and bold), Inter (regular and bold) and, for code, Liberation Mono. They are committed
so that a slide looks the same on every machine, whatever fonts it has installed.

- Where they come from: the Debian packages `fonts-liberation 2.1.5-3`, `fonts-crosextra-carlito
  20230309-2` and `fonts-inter 4.0+ds-1`, copied byte for byte.
- Licence: SIL Open Font License 1.1 for all of them, with the copyright notices of the packages:
  `OFL-Liberation.txt`, `OFL-Carlito.txt`, and `OFL.txt` for Inter.
- Their measurements: `deck-font-metrics.json` holds advance widths and line heights in font
  units, and the name and sha256 of the file each was read from. A test compares those hashes
  with the files here. The code reads the measurements to break text into lines and to refuse
  text that would not fit its box.

The measurements were made once by `make_deck_font_metrics.py`, a script kept outside this
repository. They cover Latin, Greek and Cyrillic letters, punctuation, currency signs, arrows,
mathematical signs and box drawing. Combining marks, invisible characters, emoji and every other
script are left out on purpose, and text that uses them is refused. To add a font, add it to the
script's list, run the script again, replace the whole file and add the font file and its licence.
