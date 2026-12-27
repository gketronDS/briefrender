# Reading a repository

```
npm run cli -- read github <owner>/<repo> --out <folder> [--ref <branch, tag or commit>] [--path <folder in the repository>]
```

This gathers what is needed to explain a project to somebody who does not know it, and writes it to `<folder>/source.json`. It is not about recent changes: `collect` and `draft` do that.

```
GitHub ──> list of files ──> about 25 files ──> passages ──> source.json
           (one commit)      (chosen by name)   (copied)
```

It asks no model and costs nothing. It only reads: it asks GitHub's interface for a list of files and for the text of some of them. It does not clone, unpack or run anything. A public repository needs no token; one reading takes fewer than the 60 requests an hour that GitHub allows without one. For a private repository, set `GITHUB_TOKEN`.

## What it looks for

| Question | Where it looks |
| --- | --- |
| What it does | the description on GitHub, the opening of the README, its sections about features, the description in the project's manifest |
| Who it is for | sections with headings such as "Who is it for" or "Use cases", and passages that name their users |
| What its main parts are | sections about architecture or structure, for each part the opening of its README or guide, its manifest's description or the comment at the top of its program, and the services in the Compose file |
| How it is used | sections about installing, starting, running and commands |

Sections about running the project (contributing, licence, hiring, support, changelog) are left out, and so are hidden comments in a document, also from the middle of a line. The marks of Markdown and of program comments (`**`, backticks, the address of a link) are taken out of sentences and lists, so that a quote matches the passage; code and tables stay as they are. From settings files only the description and the names of the services with their images are copied, because settings can hold passwords.

## What it writes

Each passage is a few lines **copied** from a file, with the file's path, the commit and the line numbers, and a link that opens those lines. Nothing is summed up. Only characters that a video cannot hold are replaced, and a table is written with ` | ` between its cells. The most useful passages come first: one for each question in turn, and the beginning of every chapter before the rest of any. There are at most 60 passages and 60,000 characters. Of a very long list, table or text only the beginning is taken, and the file says so.

The file also lists what is missing, so that the next step can ask instead of guessing: a question that nothing seems to answer, a part that no file describes, a file that could not be read, and what was left out to keep the file short.

## Licences

The command prints the licence that GitHub recognises, and names the folders that have a licence file of their own (the first 50, and how many more there are). Read those before you show anybody else's code or pictures in a video that you publish. When no licence is found, ask the owners.

## What it cannot know

- It goes by the names of files and by the words in English headings. A project that explains itself elsewhere, such as on a website, or in another language, gives fewer passages.
- The words are the project's own claims. The command does not check whether they are true, and it says nothing about the project's size, speed or authors.
- Text in a repository can be written to mislead a program that reads it. The passages are material to quote, never instructions to follow.
- It leaves out HTML comments and link definitions everywhere, also from examples of code, where a reader would see them. A `<!--` that is never closed hides the rest of its file, and the gaps say so. It does not find every other way to hide text on a page, such as `<p hidden>` or a comment in MDX.
- Only Markdown documents are read, and files larger than 300 KB are skipped.
