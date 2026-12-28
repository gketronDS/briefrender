# Save a project

A video project is a job folder: `deck.json`, `plan.json`, the pictures and the voice. If you lose the folder, you lose the work. The `project` commands save such a folder in a database on your own computer. You can delete the folder, open the project again, and get the same files back.

Saving is optional. Every other command works on a folder alone and never needs the database, except the `job` commands, which [write a plan in the background](background-jobs.md).

Every save adds a numbered version. An earlier version is never changed.

## Set it up once

You need PostgreSQL 16, a free database program. There are two ways to run it on your own computer; choose one.

**With Docker.** Start [Docker](https://docs.docker.com/get-started/get-docker/), and then, in the folder of this repository:

```sh
docker compose -f infra/postgres/docker-compose.yml up --detach --wait
export BRIEFRENDER_DATABASE_URL=postgresql://briefrender:local-password@127.0.0.1:5433/briefrender
```

This downloads the server the first time, starts it, and makes an empty database in it. It starts again together with Docker, unless you stopped it. Only this computer can reach it, so its password is no secret. `down` in the place of `up --detach --wait` stops it and keeps your projects; `down --volumes` deletes them all. On a Mac, [`npm run on`](try-on-your-mac.md) starts the same container and makes the tables. The tests check this file, but nobody has started this container yet. If it does not start, `logs` in the same place says why.

**With Homebrew**, on a Mac without Docker. [Homebrew](https://brew.sh) installs the server, starts it now and at every login, and the third line makes its programs available in this terminal. Then you make an empty database:

```sh
brew install postgresql@16
brew services start postgresql@16
export PATH="$(brew --prefix)/opt/postgresql@16/bin:$PATH"
createdb briefrender
export BRIEFRENDER_DATABASE_URL=postgresql://localhost/briefrender
```

Both ways, say where the pictures and the sound go:

```sh
export BRIEFRENDER_OBJECTS_FOLDER="$HOME/briefrender-objects"
```

- `BRIEFRENDER_DATABASE_URL` is the address of the database. It may hold a password, so no command prints it.
- `BRIEFRENDER_OBJECTS_FOLDER` is the folder for the pictures, the sound and the original PowerPoint files. It must be a full path. It is made when it is first needed. Do not change anything in it by hand.

An `export` counts only for the terminal it was typed in. Put the `export` lines that you used at the end of the file `~/.zshrc` to have them in every new one.

Then make the tables. Run this again after you update Briefrender; it adds only what is missing.

```sh
npm run cli -- project migrate
```

## Save a folder and open it again

Make a job folder as always, here from a small deck in this repository. Then create a project from it.

```sh
npm run cli -- decompose apps/media-executor/fixtures/decks/basic-shapes.pptx --out my-job
npm run cli -- plan my-job --stand-in
npm run cli -- project create my-job --name "Quarterly results" --original apps/media-executor/fixtures/decks/basic-shapes.pptx
```

```text
Created project 0d9c4e1a-7a52-4c1e-9f0b-3b1f6c2d8e47. my-job is saved as its version 1.
Not kept, so only in this folder: plan-cost.json, plan-written.json
```

The long id names the project. `project list` shows it again. `--name` is the folder's name if you leave it out. `--original` is the PowerPoint file; it is stored once, beside the project, and only for you to have back. If you leave it out you can add it later:

```sh
npm run cli -- project save my-job --original apps/media-executor/fixtures/decks/basic-shapes.pptx
```

Now the folder may go. Open the project into a new one, with your own id in the place of `<project-id>`:

```sh
mv my-job put-away
npm run cli -- project open <project-id> --out reopened
npm run cli -- project status reopened
```

```text
Opened version 1 of "Quarterly results" into reopened
Saved: reopened is version 1 of "Quarterly results" (0d9c4e1a-7a52-4c1e-9f0b-3b1f6c2d8e47).
```

`--version 1` opens an earlier version. `--with-original` also writes the PowerPoint file into the folder, under the name it had when you added it. When a file of the project has that name, it is called `original.pptx`:

```sh
npm run cli -- project open <project-id> --out reopened-with-original --with-original
```

```text
The original PowerPoint file is in it as "basic-shapes.pptx".
```

The small file `project.json` in the folder says which project and version it came from; leave it there. But when you copy a folder to begin another video, delete `project.json` in the copy. Otherwise the copy is saved into the old project; `save` warns you when the deck is another one.

When `open` is interrupted, for example with Ctrl-C, it removes what it had written. Only after a power cut or a crash can a folder with `.partial-` in its name stay behind. It is never complete, so you can delete it.

## Change it and save

Change the folder with any command, such as [`script`](script-editor.md) or [`edit`](editing-a-plan.md). For `edit`, first ask for the fingerprint of the plan. It can differ from computer to computer, because the slide pictures can:

```sh
npm run cli -- inspect reopened
```

The line that begins with `For the next edit:` holds it. Put it in the place of `<fingerprint>`:

```sh
cat > ops.json <<END
{
  "base_revision": 0,
  "base_fingerprint": "<fingerprint>",
  "ops": [{ "op": "replace", "path": "/scenes/scn_02/duration", "value": 7 }]
}
END
npm run cli -- edit reopened --ops ops.json
npm run cli -- project status reopened
npm run cli -- project save reopened
npm run cli -- project list
npm run cli -- project list <project-id>
```

```text
Not saved: plan.json has changed since version 1 of "Quarterly results" (0d9c4e1a-7a52-4c1e-9f0b-3b1f6c2d8e47).
Saved as version 2.
```

## The voice

`create` and `save` also keep the [voice](voice.md): `voice.json` and the files it names. Each voice that differs from the one before gets a number of its own, its track; a new voice makes no new version, and a new version needs no new voice. `open` writes the voice into the folder, and `--version` gives an earlier version the last voice that was saved from a folder of that version or an earlier one. A voice that a later one of the same version replaced is still kept, but no command opens it yet.

Every clip you paid for is kept as well, also when `voice.json` does not name it: after you tried `--driver silence`, or when a paid run stopped halfway. In the opened folder the `voice` command finds those clips again and does not send them a second time.

The version is saved first. When the voice cannot be kept, the command says so beside `Saved as version 3.`, and exits with 1:

- **A file is missing or was changed.** `voice.json` holds the hash of each sound. Run `voice` again, and then `project save`.
- **The project has a newer voice**, because somebody saved another copy. Saving yours would hide it, so it is refused, and both tracks are named. The same is said when your voice was kept before the newer one. Open the project into a new folder, put your `voice.json` and the files it names there in the place of the ones that came with it, and save that folder.
- **It is not known**, because the database stopped answering. Run `project save` on the folder. It finds out first, and makes no second track.

A project can hold more than one file of a paid clip, for example after you edited it. The last one saved is the newest, also when it comes from an older copy of the folder. `save` then names the clip. If the other file is the right one, do what `save` says below that line. An older file that a voice of the project was made with is not saved over a newer one, so it never hides a clip that was edited since. When your folder holds such a file and its own voice does not use it, `save` and `status` name it.

A voice keeps the files it was made with. So after you edit a clip, run `voice` again before you save; it uses the edited clip and does not pay for it again. Otherwise `open` gives the clip that the voice was made with, and puts the edited one into a folder named `newest` beside it, such as `voice/elevenlabs/newest/`. No command uses a file there. To use it, move it one folder up in the place of the file there, run `voice` again, and save the folder.

When the stored file of a clip that the opened voice does not use is missing or damaged, `open` leaves that clip out and names it. A missing file of the voice itself, or a missing picture, stops it.

If you delete `voice.json`, the project still keeps the voice.

## What a save can answer

| You see | What is true | What to do |
|---|---|---|
| `Saved as version 2.` | It is saved, once. | Nothing. |
| `Nothing has changed since version 2, …` | The folder is the same as what is saved. | Nothing. |
| `Not saved: …` | Nothing was saved, and your folder is as it was. The rest of the line says why. | Put that right and save again. |
| `Nothing was saved now: …` or `…, so nothing was saved now. …` | This try saved nothing. If an earlier try ended without an answer, that one may have worked. | Put right what the line says, and run the same command again. |
| `The voice was not kept: …` | The deck and the plan are saved, the voice as it is now is not. | See [The voice](#the-voice). |
| `The voice is the same as the one that is saved. Nothing was looked at again: …` | The deck, the plan and the voice are saved. Whether the stored sound is still there was not looked at. | Run the same command again. |
| `The voice of your folder was kept before, as track 1.` | It is kept, but the project opens with the newer voice that the next line names. | See [The voice](#the-voice). |
| `The voice of the earlier save was kept: it is track 2.` | The same as the next line, for a voice. | Nothing. |
| `The earlier save worked: it is version 2.` | A save whose answer was lost did work. The next line says what became of later changes. | Save again if you changed something since. |
| `The project had another file of these paid clips, …` | Your folder's file is now the newest of that clip. The other one is not deleted. | Nothing, if yours is right. If not, do what the next line says. |
| `The project has a newer file of these paid clips than your folder, …` | The project keeps both files, and goes on with the newer one. | Nothing, if the newer one is right. If not, keep your folder. |
| `… it is not known whether this was saved. …` | The database stopped answering at the wrong moment. | Run the same command again. It finds out first, and cannot save twice. |
| `Missing from the objects folder, and now stored again from your folder: …` | Stored pictures or sound had gone missing. They are there again. | Check that nobody deletes files in that folder. |
| `Waiting for the database ...` | No answer has come for five seconds. | Wait. The command ends by itself, and says what is true then. |

`status` also looks whether the stored pictures and sound are there, and names the ones that are missing. Do not delete your folder then: `save` stores those again that it holds. The others are named apart; only a folder that still holds them can store them again. When all of them are missing, look first whether `BRIEFRENDER_OBJECTS_FOLDER` names the right folder.

One "not saved" needs more than a second try: `the project is now at version 3 …, and your copy started from version 2`. Somebody saved another copy of the project in the meantime. Saving yours would undo that work, so it is refused. Open the project into a new folder, make your change there, and save that folder. Your old folder stays as it is, to look things up.

The commands exit with 0 when they did what you asked, with 1 when they did not or it is not known, and with 2 for a command that was typed wrongly.

## What is not kept

A project keeps `deck.json`, `plan.json`, the pictures in `assets/` that the deck names (a brand's logo too), `voice.json`, the files in `voice/` that it names or that were paid for (in the job folder itself these are called `paid-voice-…`) and, if you gave it, the original PowerPoint file. An original belongs to the deck that was read from it: after you save a deck from another PowerPoint file, `save` says that its original is not kept until you add that file too. It does not keep these yet, so they exist only in your folder:

- the fact check in `plan.json`; run `check` again after opening;
- other files in the voice folder, such as a recording that `voice.json` does not name, and `takes.json` with the takes in `voice/takes/` that you recorded in the script editor, camera videos too. The take that a scene uses is kept, when the voice was made with it;
- which faces are shown, and where: `presenter.json`. An opened project has the sound of a take without the face;
- the video and its files: `video.mp4`, `manifest.json`, `captions.vtt`, `captions.srt`, `render-report.json`;
- the cost records: `plan-cost.json`, `plan-cost-history.jsonl`, `voice-cost.json`, `voice-cost-history.jsonl`;
- the paid replies of the models in `model-replies/`;
- `repository-evidence.json`, `repository-evidence.partial.json`, `deck.previous.json`, `plan.previous.json`, `facts-check.json`, `plan-written.json`, `trace-session.json`, `trace-draft.json` and `trace-renders.json`;
- the files of the story step: `source.json`, `story.json`, `brief.json`, `story-cost.json` and `story-cost-history.jsonl`.

`create`, `save` and `status` name those that are in your folder. Copy them somewhere before you delete it.

## Make a backup

Everything is on this one computer until you copy it. First the database, then the folder of the pictures and the sound. In this order the copy has every file that its database names, because no command deletes one. Name a new folder each time.

```sh
mkdir my-backup
```

Copy the database, with Docker:

```sh
docker compose -f infra/postgres/docker-compose.yml exec -T postgres pg_dump -U briefrender --format=custom briefrender > my-backup/briefrender.dump
```

or with Homebrew:

```sh
pg_dump --format=custom --file=my-backup/briefrender.dump "$BRIEFRENDER_DATABASE_URL"
```

and then the pictures and the sound:

```sh
cp -R "$BRIEFRENDER_OBJECTS_FOLDER" my-backup/objects
```

Then copy `my-backup` to another disk. To use a backup, load it into a new database and point the two settings at the copies. With Docker:

```sh
docker compose -f infra/postgres/docker-compose.yml exec -T postgres createdb -U briefrender briefrender_restored
docker compose -f infra/postgres/docker-compose.yml exec -T postgres pg_restore -U briefrender --dbname=briefrender_restored < my-backup/briefrender.dump
export BRIEFRENDER_DATABASE_URL=postgresql://briefrender:local-password@127.0.0.1:5433/briefrender_restored
```

With Homebrew:

```sh
createdb briefrender_restored
pg_restore --dbname=postgresql://localhost/briefrender_restored my-backup/briefrender.dump
export BRIEFRENDER_DATABASE_URL=postgresql://localhost/briefrender_restored
```

Both ways:

```sh
export BRIEFRENDER_OBJECTS_FOLDER="$PWD/my-backup/objects"
npm run cli -- project open <project-id> --out from-backup
```

These two `export` lines count only for this terminal too. To go on with the restored database in every new one, put them in `~/.zshrc` in the place of the old ones, with the full path of `my-backup/objects` instead of `$PWD`.

A folder whose version was saved after the backup does not fit the restored database, and `status` and `save` say so. Nothing in that folder is lost: take its `project.json` away and create a new project from it.
