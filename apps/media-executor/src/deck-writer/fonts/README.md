# Font measurements for the deck writer

`deck-font-metrics.json` holds advance widths and line heights, in font units, of the fonts a
brand may use (Liberation Sans, Carlito, Inter) and of the font for code (Liberation Mono). The
deck writer reads it to refuse text that would not fit its box. No font file is committed here;
each face records its font file's name and sha256.

It was made once by `make_deck_font_metrics.py`, a script kept outside this repository, from the
Debian packages `fonts-liberation`, `fonts-crosextra-carlito` and `fonts-inter`. It covers
Latin, Greek and Cyrillic letters, punctuation, currency signs, arrows, mathematical signs and
box drawing. Combining marks, invisible characters, emoji and every other script are left out on
purpose, and text that uses them is refused.

To add a font, add it to the script's list, run the script again and replace the whole file.
