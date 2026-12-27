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
