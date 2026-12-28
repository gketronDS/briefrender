# Try new versions on your Mac

One command turns everything on, and one turns it off. While it is on, a fix that is pushed, or a pull request that is merged, runs on your Mac about 15 seconds later. You only reload the page. A version that needs new packages takes longer.

This was tested on Linux. **It has not been run on a Mac yet.**

## Set up, once

You need [Homebrew](https://brew.sh). Then, in Terminal:

```
brew install node@24 ffmpeg@6
echo "export PATH=\"$(brew --prefix node@24)/bin:\$PATH\"" >> ~/.zshrc
echo "export PATH=\"$(brew --prefix ffmpeg@6)/bin:\$PATH\"" >> ~/.zshrc
```

Homebrew does not put these two on your `PATH` by itself; the `echo` lines do. Open a new Terminal window and check: `node --version` must say 22.18 or later, and `ffmpeg -version` must say 6.1. Plain `brew install ffmpeg` does not work here: it no longer has `drawtext`, which writes the captions.

Get the code, in a folder used only for this:

```
git clone https://github.com/gketronDS/briefrender.git ~/briefrender-try
cd ~/briefrender-try
npm ci
```

Make a video folder to try things on. This is free and needs no key:

```
npm run cli -- brief apps/media-executor/src/brief-deck/samples/week-of-pull-requests.brief.json --out ~/briefrender-videos/first
npm run cli -- plan ~/briefrender-videos/first --stand-in
```

Two services run in Docker, and the page works without them: PostgreSQL, the database for [saved projects](saved-projects.md), and Langfuse, which keeps a record of planning runs. To have them, install [Docker Desktop](https://docs.docker.com/desktop/setup/install/mac-install/) and open it once. PostgreSQL needs nothing more. For Langfuse, make its passwords, once:

```
cd ~/briefrender-try
node infra/langfuse/make-env.ts
```

If you already did this in another folder, do not make new ones: copy `infra/langfuse/.env` and `infra/langfuse/.env.cli` from there: the databases keep their first passwords. [Tracking of plan runs](tracing-with-langfuse.md#set-up-your-own-server) says how much memory and disk Langfuse wants and how to sign in.

## On and off

Each time you are at your computer, in Terminal:

```
cd ~/briefrender-try
npm run on
```

This opens Docker if it is not running, starts Langfuse and PostgreSQL in it, and starts the page. It shows how that goes, and then prints:

- the address of the page, normally <http://127.0.0.1:4180/>. Open it in your browser.
- the address of Langfuse and the name to sign in with. As soon as Docker has started Langfuse, the password it was set up with is **on your clipboard**: paste it into the sign-in page. The password is never shown, and it replaces what you had copied before. If you changed the password in Langfuse itself, use the new one.
- the address of the database. There is nothing to open there; see [the database](#the-database).

Everything runs in the background, so you can close the window. To turn it all off, in any Terminal window:

```
cd ~/briefrender-try
npm run off
```

The page finishes work that has begun; that can take minutes, and the command says so. Then Langfuse and PostgreSQL are stopped. All data is kept, and Docker itself stays open.

- **To get the password again,** type `npm run on` again. It changes nothing that runs, and it tries the services again if one did not work before. That try is cut off after three minutes; `npm run off` and then `npm run on` gives a slow download all the time it needs.
- **To watch new versions arrive:** `tail -f ~/briefrender.log`. Ctrl-C ends only the watching. This file has all that the page prints; `~/briefrender.log.1` is the one before it.
- **Another videos folder, branch or port:** first `npm run off`, then `npm run on -- <videos folder> --branch <name> --port <n>`, with only the parts you need. Without them it is `~/briefrender-videos`, the two branches [below](#which-version-runs), and 4180.
- The first start of Langfuse and of PostgreSQL downloads them, which takes some minutes. The page does not wait for that, and it works without Docker. The last lines say what is not on, and why.
- Nothing starts by itself after a restart of the Mac, except that Docker, once it is open, starts Langfuse and PostgreSQL again if you did not turn them off. Type `npm run on` again.
- **If you started Langfuse or PostgreSQL yourself before `npm run on` did,** its containers can still have an older setting: they come back when Docker restarts, even after `npm run off`. The first `npm run on` that starts the service replaces them and keeps the data; from then on, off stays off.

Both are started from your own files in `~/briefrender-try`, not from the tried version, so a push does not change what runs in Docker. Your `git pull` does.

### The database

It is the same database as in [Save a project](saved-projects.md), and only your Mac can reach it. `npm run on` does two more things for it:

- It tells the page where the database is, and that pictures of saved projects go to `~/briefrender-objects`. The web app does not save projects in it yet. Whatever `BRIEFRENDER_DATABASE_URL` and `BRIEFRENDER_OBJECTS_FOLDER` say in your Terminal, the page gets these two.
- Before a version's page starts, it makes the tables which that version needs and which are missing, with the version's own `project migrate`. If the database is not ready yet, that follows when it is. If it does not work, the log says why. Only changes that are in `main` are made. A version with one that is not merged yet, or that you edited in `trying`, leaves your database as it is, and the log says so. Back up projects that matter all the same: [Save a project](saved-projects.md#make-a-backup) shows how.

Both happen only for a page that this `npm run on` starts, not for one that `npm run try` or an older version of these commands started. If such a page is on, type `npm run off` and then `npm run on`.

To use the `project` commands in Terminal, type the two `export` lines from that guide first.

### What the page shows

A version that has the web app shows the list of all your videos; each opens in the [script editor](script-editor.md). An older version shows the script editor for one video: the folder `first` in your videos folder or, without it, the one that changed last. The address is the same for both.

## Trying a fix

1. Try things. Tell Claude what to fix.
2. When the fix is pushed, the log says `Running`, the version, its title and the time. **Copy any text you have not saved, then reload the page.** The old tab can no longer save after an update. The page is never reloaded for you, because that text exists only there.
3. If the log says that a version is not running, send Claude the output above that line. The next push is picked up by itself. If you think the fault was a passing one, turn everything off and on.

### Which version runs

Two branches are followed: `main`, where merged pull requests arrive, and the branch Claude pushes fixes to. The one with the newer last commit runs, and the `Running` line says which one that is. When `main` is the newer one but lacks some of the fixes, the log says so.

With `--branch <name>` only that one branch is followed, not `main`.

### Other commands in the version you are trying

To make the video, for example, first type `npm run off`, because an update would replace files that the command is using. Then:

```
cd ~/briefrender-try/trying
npm run cli -- render ~/briefrender-videos/first
```

## Watch one branch in the foreground

`npm run try` runs the page alone, without Docker, in the Terminal window you type it in, and shows there what happens:

```
cd ~/briefrender-try
npm run try -- ~/briefrender-videos/first --branch <name>
```

It takes a video folder, not the folder that holds them. Press Ctrl-C to stop; a second Ctrl-C ends the page at once, without finishing its work. The last line always starts with `Stopped:` and gives the reason. `npm run off` in another window ends it too. Only one of `on` and `try` can run at a time.

## Who can put code on your Mac this way

Anyone who can push to this repository on GitHub. While the page is on, what they push to a branch you follow, or merge into it, runs on your Mac, as you, without asking. **It goes on in the background until you type `npm run off`**, also when no window is open. So protect your GitHub sign-in with two-factor authentication, and turn it off when you are not using it. A pull request from someone else's fork cannot reach you: only branches of this one repository are followed.

### Keys

The page is not given keys such as `ANTHROPIC_API_KEY` and `ELEVENLABS_API_KEY`, also when they are set in your Terminal. **But it is not a sandbox**: the code runs as you, so it could read your files, your clipboard, or the keys of other programs you have running. Never paste the contents of a `.env` file into a chat, and look for keys in output before you send it.

## What it never does

- It never changes your own files in `~/briefrender-try` or switches its branch. The tried version is in the folder `trying` inside it.
- It never overwrites changes you made in `trying`. It then says which files they are and waits. Undo the changes, or copy what you want to keep and delete the folder `trying`; the update follows by itself. If you made a commit there, first run `git branch <name>` in `trying`: copying the folder does not keep a commit, a branch does.
- It never opens the browser, reloads the page or pushes anything.

The page itself does change your video folder when you save, as always. A new version can have faults, so try it on a copy of a video that matters.

## Go back, or go on after it stops

- **An earlier version:** ask Claude to push it, or follow a branch that has it. `--branch main` runs only what was merged.
- **It stopped, or the Mac was restarted:** type `npm run on` again. Only if it stopped hard (a crash, a power cut) during the very first start can the folder `trying` be half filled. The log then says that files in it were changed, or that a version is not running. If you made no changes there, delete `trying` and start again.
- **It says the port is in use:** another program has it, or a page that was left behind by a crash. Add `--port 4181`, or look: `lsof -nP -iTCP:4180 -sTCP:LISTEN` shows which program it is; end it with `kill <PID>`.
- **It says that these commands have a newer version:** what you try is updated by itself, the commands `on`, `off` and `try` are not. Get them with:

  ```
  cd ~/briefrender-try
  npm run off
  git pull
  npm run on
  ```

  If npm says that the script `off` is missing, your version is from before it existed: end the page with the command in the next point instead, then go on with `git pull`.

- **It says that an older version of these commands started the page:** `npm run off` cannot end that one, and the page stays on. Both commands print the command that does; in any Terminal window:

  ```
  kill $(lsof -t ~/briefrender-try/.git/briefrender-try/lock)
  ```

  It ends the program that holds this lock file, which is the old loop, and its page ends with it. If it is saving something, that is finished first. Then type `npm run on`.
- **It says that your Git settings replace the address:** a setting such as `url.<address>.insteadOf` sends Git to another place. This shows only which files have such a setting:

  ```
  git config --show-origin --get-regexp '^url\.' | cut -f1
  ```

  Open that file yourself and do not send its lines to anyone: such an address often has a GitHub token in it.
- **Remove it all:** `npm run off`. If you started the services, also run `docker compose --project-directory infra/langfuse down --volumes`, which deletes Langfuse's records, and `docker compose --project-directory infra/postgres down --volumes`, which deletes **all saved projects**. Their pictures are in `~/briefrender-objects`. Then delete `~/briefrender-try` and `~/briefrender.log*`. Your videos are in `~/briefrender-videos`.

## For maintainers

The loop is in `infra/try-loop`: `try-command.ts` checks what it needs and hears Ctrl-C, `try-loop.ts` decides what to do each round, `followed-branches.ts` and `tried-copy.ts` use Git, `install.ts` runs npm, `page-command.ts` chooses between the web app and the script editor, and `page-process.ts` runs the page. `loop-lock.ts` lets only one loop run and tells other commands about it.

`npm run on` and `npm run off` are in `infra/local`: `on-command.ts` starts `background-loop.ts`, which is the same loop with the services beside it; `off-command.ts` ends it. `services.ts` is the list of what runs in Docker, `database-tables.ts` runs `project migrate`, and `sign-in.ts` alone reads a password. The tests use a local repository in place of GitHub and stand-ins for Docker and the clipboard; no test starts a container. To try the loop by hand without GitHub, see `testing/try-local.ts`.
