# Opening a file you do not trust

A PowerPoint file, a PDF or a notebook is a program's input, and a hostile one can try to take over the program that opens it. `decompose --isolated` opens the file only inside a throwaway container:

```
docker build --file infra/app-image/Dockerfile --tag briefrender-app:local .
npm run cli -- decompose <deck.pptx | file.pdf | notebook.ipynb> --out <folder> --isolated
```

Without `--isolated` nothing changes: `decompose` reads the file directly and needs no Docker. Use that only for files you trust, such as your own.

The first line builds the image and is needed once, and again after an update. `BRIEFRENDER_READER_IMAGE` names another image. The command never downloads an image, and when Docker or the image is missing it stops; it never falls back to opening the file directly.

## What the container can reach

| | |
| --- | --- |
| Network | None. |
| Your files | None. The deck goes in on standard input and the result comes out on standard output, so no folder is shared. |
| Keys and settings | None. No environment variable is passed on. |
| Rights | An ordinary user with no privileges, and a read-only disk. |
| Limits | 4 GB of memory, 2 processors, 256 processes, 10 minutes, 200 MB in, 600 MB out. |

Each file gets a new container, so one file never meets another's data. It is removed when the reading ends, takes too long or is interrupted with Ctrl-C. If the command itself is killed first, its container can stay behind; the next isolated read removes it once its time is over.

## What happens to the result

A hostile deck may have taken the container over, so the result is not trusted either. Before anything is written, `checked-read-result.ts` checks that the deck belongs to the file that was sent, that every picture is named by the hash of its own bytes and is of the type it claims, and that nothing else came along. File names are worked out again on this side. A result that fails one check is dropped whole. The checks run in a thread of their own with a 1 GB heap and one minute, because a small result can be made to need far more; past either limit it is dropped too. The whole process can use up to about 3 GB for a moment, and can take some seconds longer to end.

## What this does not cover

- `render` still gives the pictures and sounds of a job folder to FFmpeg outside a container. Until that is isolated too, a stranger's deck must not go on to `render` on a machine that holds keys or other people's data.
- A container shares the computer's kernel. A flaw in the kernel itself could let a file out; a virtual machine per file is stronger.
- On AWS Fargate a caller has no standard input and output, and a task always has a network. The hosted service needs its own way to start this step. The program in the container and the checks of its result stay the same.

## For code that takes uploads

Call `readUntrustedFile` (`apps/media-executor/src/isolation/read-untrusted-file.ts`), never `decomposeFile`. Call it from a job, never from the web server: taking over a result that was made large on purpose can keep the calling process busy for some seconds. That process needs to start containers. Never give the app's own container the Docker socket for that: whoever holds the socket controls the whole server.

## Testing it

The checks and the way the container is started are tested everywhere. The tests that try to break out of a real container need the image:

```
BRIEFRENDER_READER_IMAGE=briefrender-app:local node --test apps/media-executor/src/isolation/real-container.test.ts
```
