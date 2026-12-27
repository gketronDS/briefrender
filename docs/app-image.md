# The app's Docker image

One image holds the app and every program it uses: Node.js, FFmpeg, LibreOffice, poppler and fonts. It is meant for a server. On a Mac, keep running the app outside Docker while you develop: changes show up faster, and the free Mac voice works only there.

Build it from the repository's root, then try it:

```
docker build -f infra/app-image/Dockerfile -t briefrender-app:local .
infra/app-image/try-image.sh
```

The second command makes a short video from the sample brief and draws the slides of a sample deck, all inside the image and for free. It does so under the limits that a server sets: no network, a disk that can only be read, no special rights, and an unknown user.

The image takes about 1.6 GB of disk and 400 MB to download.

## What it promises

- **One image, several uses.** Give it the command to run, for example `node apps/cli/src/main.ts render /videos/first`. Without a command it prints the usage.
- **Only `/tmp` must be writable**, plus the folder with the videos, which you attach yourself. With `docker run --read-only`, `/tmp` stays writable.
- **It runs as the user `node` (number 1000)**, and works as any other user too. The app's own files belong to root, so the app cannot change them.
- **It holds no secrets.** Only what `Dockerfile.dockerignore` names is copied into it. Settings and keys are given when it starts.
- **It uses Ubuntu 24.04**, like the checks on GitHub, so FFmpeg and LibreOffice are the versions the tests know. The npm packages and the images it starts from are fixed. Ubuntu's own packages are the newest of the day; build with `--no-cache` to take security updates.

## Limits

- **Do not publish the image yet.** Ubuntu's FFmpeg contains libx264, which is under the GPL. Using it on our own server is a different matter from handing the image to others. Which FFmpeg the hosted service uses is still the owner's decision.
- The app answers only at `127.0.0.1`, also inside a container. On a Linux server `--network host` makes that the server's own `127.0.0.1`. The app has no sign-in, so it must not be opened to a network.
- The image does not make it safe to open a stranger's file. That takes a separate container with no keys and no network.

The `Dockerfile` in the repository's root and `docker-compose.yml` belong to the older Python version. This image does not use them.
