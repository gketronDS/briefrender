# Opening a file you do not trust

A PowerPoint file, a PDF, a web page or a picture is a program's input, and a hostile one can try to take over the program that opens it. With `--isolated` such files are opened only inside a throwaway container. Four commands know it:

```
docker build --file infra/app-image/Dockerfile --tag briefrender-app:local .
npm run cli -- decompose <deck.pptx | file.pdf | notebook.ipynb> --out <folder> --isolated
npm run cli -- take <link or file> --out <new folder> --isolated
npm run cli -- render <folder> --isolated
npm run cli -- app --isolated
```

`decompose` and `take` read the file in the container. `render` runs FFmpeg there, which opens the pictures, the sounds and the camera videos of the job. `app` does both: for the files and web pages that are dropped or linked on its pages, and for the videos it makes; it does not start when the container cannot be used.

Without `--isolated` nothing changes: the files are opened directly and no Docker is needed. Use that only for files you trust, such as your own.

The first line builds the image and is needed once, and again after an update. `BRIEFRENDER_READER_IMAGE` names another image. A command never downloads an image, and when Docker or the image is missing it stops; it never falls back to opening the file directly. `render` finds that out before it removes an earlier video.

## What the container can reach

| | |
| --- | --- |
| Network | None. |
| Your files | None. What is needed goes in on standard input and the result comes out on standard output, so no folder is shared. For a video that is the manifest and the files it names. |
| Keys and settings | None. No environment variable is passed on. |
| Rights | An ordinary user with no privileges, and a read-only disk. |
| Limits | 4 GB of memory and 2 processors. For reading: 256 processes, 10 minutes, 200 MB in, 600 MB out. For a video: 4096 processes, because FFmpeg starts several for each picture; the time grows with the video's length; 450 MB in, 450 MB out. |

A video of 60 scenes with a picture each, at 1080p, took 2.8 GB of the memory. Much longer ones do not fit.

Each file gets a new container, so one file never meets another's data. It is removed when the reading ends, takes too long or is interrupted with Ctrl-C. If the command itself is killed first, its container can stay behind; the next one removes it once its time is over.

## What happens to the result

A hostile deck may have taken the container over, so the result is not trusted either. Before anything is written, `checked-read-result.ts` checks that the deck belongs to the file that was sent and says no more about its source than a reader does, that every picture is named by the hash of its own bytes and is of the type it claims, and that nothing else came along. File names are worked out again on this side. A result that fails one check is dropped whole. The checks run in a thread of their own with a 1 GB heap and one minute, because a small result can be made to need far more; past either limit it is dropped too. The whole process can use up to about 3 GB for a moment, and can take some seconds longer to end.

The same holds for the two other results. A document's `source.json` must belong to the file that was sent, and every address in it must be the one the file came from. A video must fit the manifest by the container's own account, and begin like an MP4 file. It is not decoded on this side, because that would let it attack the FFmpeg here; so a taken-over container could still give a video that shows something else, to the person whose files these are.

## What this does not cover

- **Recordings.** What the microphone and the camera recorded is still converted by FFmpeg outside a container, also with `app --isolated`. Until that is isolated too, strangers must not be able to record.
- A brief (JSON) and a repository behind a GitHub link are read as text in the program itself. No other program opens them.
- A container shares the computer's kernel. A flaw in the kernel itself could let a file out; a virtual machine per file is stronger.
- On AWS Fargate a caller has no standard input and output, and a task always has a network. The hosted service needs its own way to start this step. The program in the container and the checks of its result stay the same.

## For code that takes uploads

Call `readUntrustedSource`, or `readUntrustedFile` for decks alone (`apps/media-executor/src/isolation/read-untrusted-file.ts`), never `decomposeFile` or `readDocument`; `takeIn` does so when it is given `isolation`. To make a video from such files, call `exportVideoInContainer` (`export-in-container.ts`), never `exportVideo`. All of them take an `AbortSignal` that stops the container, and can be run again for the same input. Call them from a job, never from the web server: taking over a result that was made large on purpose can keep the calling process busy for some seconds. That process needs to start containers. Never give the app's own container the Docker socket for that: whoever holds the socket controls the whole server.

## Testing it

The checks and the way the container is started are tested everywhere. The tests that try to break out of a real container need the image:

```
BRIEFRENDER_READER_IMAGE=briefrender-app:local node --test apps/media-executor/src/isolation/real-container.test.ts
```
