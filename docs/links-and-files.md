# Start from a link or a file

```
npm run cli -- take <link or file> --out <new folder> [--whole-folder] [--isolated]
```

This is the first step of a new video when you have something to explain. It works out what you gave it, reads it, and writes what it says into a new folder. It uses no AI and costs nothing.

## What you can give it

| You give | You get |
| --- | --- |
| A link to a public GitHub repository, or to a folder in one | `source.json`, as with [`read`](reading-a-repository.md) |
| A link to a file in a public GitHub repository, also through nbviewer or Colab | the same as for that file |
| A link to a folder of notebooks on GitHub | a list, to choose one from; with `--whole-folder` the folder is read as a part of its repository |
| A link to a public web page | `source.json` |
| A Word (`.docx`), Markdown, plain text or saved HTML file | `source.json` |
| A PowerPoint deck, a PDF or a Jupyter notebook | `deck.json` and its pictures, as with `decompose` |

`source.json` holds the source's own words in passages, each with the headings above it and the place it came from. Its format is in `packages/contracts/src/source-material.ts`. What could not be read, such as pictures or footnotes, is listed under `gaps` and printed. A limit that cuts a long document is listed there too.

## What it refuses

- **Anything behind a sign-in**: Google Docs, SharePoint, private repositories, and links that send us to a sign-in page. Download the file and give it that instead.
- **Spreadsheets, pictures, videos and archives.** The sentence says what to do.
- **Pages that show their text only after running a program.** Save the page as a PDF.
- **Files with a password, damaged files, and files over 50 MB** (10 MB for text).

## How a link is opened safely

Our computer opens the link, not the user's browser. So a link could try to reach something that only our computer can. These rules are in `apps/orchestrator/sources/intake/safe-fetch.ts`:

- Only `http` and `https` on their usual ports, and no user name in the link.
- The site's name is looked up first. If any of its addresses belongs to this computer, a private network or a cloud provider's own services, nothing is sent.
- The connection goes to the address that was checked, so the name cannot point elsewhere a moment later.
- Each redirect is checked the same way, and there are at most five.
- At most 50 MB, counted after unpacking, and at most 60 seconds for everything.
- No cookies, keys or tokens are sent, also not to GitHub.

What comes back is read as text. No script in it runs, and nothing it names is fetched. Text that a page or a Word file hides is left out, because a person who opens it would not see it. So are the footer of a page and words meant only for screen readers. The page is asked for as a browser would, because some sites answer other programs with a text written for AI agents.

## Limits

- GitHub answers one computer 60 times an hour without an account. Listing a folder takes one of these; explaining a repository takes many, so only a few repositories an hour can be read. Links to single files do not count.
- Raised signs are written on the line: 10⁶ becomes `10^6`, so that it is never taken for 106. Footnote marks are dropped, or written as `[3]` behind an amount.
- The numbers of steps are kept from web pages and Markdown. Word computes them when it shows a file, so from Word each step has a bullet.
- When a page holds the same long words twice, one of them is left out and listed under `gaps`.
- A web page is read without menus, but a notice in the middle of the text can still come along.
- The program connects directly and does not use a company's web proxy.
