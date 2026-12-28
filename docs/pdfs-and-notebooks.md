# From a PDF or a notebook to a video

`decompose` reads three kinds of file: a PowerPoint deck, a PDF and a saved Jupyter notebook. It tells them apart by their content. `plan` and `render` then work the same way for all three.

```
npm run cli -- decompose path/to/report.pdf --out path/to/job
npm run cli -- decompose path/to/analysis.ipynb --out path/to/job
```

The file itself is not needed afterwards. What the video needs is in `deck.json`, with a picture only where there is nothing else to draw from: each PDF page, and each chart of a notebook.

Whatever could not be read or trusted is printed under `Left out or unsure` and kept in `deck.json` as `source.gaps`, for example:

```
Left out or unsure, 2 cases:
  the output of cell 7 may be out of date: cell 6, above it, was run after it
  cell 8 was not run, so it has no result
```

## Notebooks

**The code in a notebook is never run.** The video shows what the notebook holds: the results from the last time somebody ran and saved it. So run all cells and save before you use it. A notebook with code and no saved results at all is refused, and the message says to do that.

- **Texts** (markdown cells) are drawn as slides under their nearest heading. Lists and paragraphs stay; bold, links and the like become plain words. Common formulas become readable text (`$\beta X_i$` is shown as β X_i); a formula with a command that is not known stays as it was typed. Pictures inside a text are left out and listed. Signs such as ✅, ❌ and ⚠ become (yes), (no) and (warning); other emoji are left out and listed. A text in a script that the font does not have, such as Hebrew or Japanese, is left out and listed. So are raw cells.
- **Printed results and tables** are drawn as text, at most 12 lines of 80 characters. What is longer is cut after a whole word, the cut is shown with `…`, and it is listed.
- **Charts** are shown as the saved PNG picture. They are not read. Narration can cite their title and axis labels as the code sets them. If one cell makes several charts (an output saved only as HTML counts as one), nobody can tell which title belongs to which, so none can be cited, and that is listed. See-through parts become white.
- **HTML, JavaScript and widgets** in a result are never opened as a page. Only the words of a table are taken out of HTML, and only when the table has no plain text beside it, as with the regression tables of statsmodels. Words around such a table are left out and listed. If a result has nothing else, it is listed as left out. So are pictures in other formats, such as JPEG, SVG and Plotly. Warnings and errors are left out and listed too.
- **Old results.** Cells have run numbers. If a cell above was run after a cell below, or a cell was never run, that is listed, and the planning model is told to take care. The same goes for two cells with the same run number, which were run in different sessions. A cell that was edited after its last run cannot be recognised: the file does not say so.

The code of a cell is sent to the planning model as context, because a bare number means little without it. It is never proof: narration cannot cite it. What looks like a key is taken out first: quoted values and runs with a digit of 20 or more characters without a space, quoted values given to names such as `password` or `api_key`, and `%env` settings. That is a safety net and not a promise, and printed results are not searched: do not keep keys in a notebook.

Only notebooks in format 4 are read (every Jupyter since 2015 saves it), up to 64 MB, 5,000 cells and 200 parts.

## PDFs

You need poppler, which `decompose` already uses for slide pictures (`poppler-utils` on Debian and Ubuntu, `poppler` on Homebrew). It was tested with version 24.02.

- **Each page** becomes one scene with a picture of the page, 1920 pixels on its longer side.
- **Its texts** are joined into at most five regions, so that the camera can point at them and narration can cite them. Small numbers at the top or bottom edge are taken for page numbers and left out.
- **Charts and photos** are visible but not read, so narration cannot cite what they show.
- **A page with no text**, such as a scan, is listed. Nothing reads text out of pictures (no OCR).
- Text that a PDF holds but does not show, such as the hidden layer of a scan, counts as text.
- Turned and cropped pages are handled as a PDF viewer shows them.

A PDF that needs a password, does not allow its text to be copied, is damaged, or has more than 200 pages or 100 MB is refused, and nothing is written.

## Good to know

- Captions cover the bottom of a page, as they do on slides. A notebook's charts are placed above them.
- A changed file is a new deck, even under the same name: `render` refuses a plan that was made from the earlier one. Keeping earlier choices when only one page changes is not built yet.
- You cannot choose pages or cells yet. A video has at most 60 scenes. `decompose` says so when a file has more pages or parts than that. A long document is best cut first.
- Without `--isolated`, only use files you trust. Nothing in a file reaches a command line and nothing in a notebook is run, but poppler then opens a PDF as it is. With `--isolated` the file is opened only inside a throwaway container; see [untrusted-files.md](untrusted-files.md).
