# A story from any source

A deck, a report or a notebook read slide by slide gives a video that recites it. The `story` command takes the same source and proposes a short story for one kind of viewer instead: about six points, each with the words of the source that support it. You change the story and approve it. Only then does it become the brief that makes the slides.

```
npm run cli -- decompose report.pptx --out <folder>
npm run cli -- story <folder> --audience client --outcome "choose a plan" --preview
npm run cli -- story <folder> --audience client --outcome "choose a plan" --confirm-cost <digest>
npm run cli -- story <folder> --reword "s2=What it costs" --remove s4
npm run cli -- story <folder> --approve
npm run cli -- brief <folder>/brief.json --out <folder>
```

- `--audience` is `client`, `public` or `executive`: who is watching.
- `--outcome` says what they should be able to do afterwards, in up to 200 characters.
- `--preview` prints the price and a digest, and sends nothing. `--confirm-cost <digest>` spends at most that price. The digest covers the source, the audience, the outcome, the models and the prompts, so change one and you see a new price first.
- `--stand-in` is free and needs no key. It copies sentences from the source to show how the step works. It does not understand the source, so do not judge the quality of a story by it.
- With only the folder, the command prints the story it holds.

## Reading and changing a story

```
How the bakery saves flour
For: client. Afterwards they can: choose a plan
...
s1  Less flour is thrown away
  s1_1  Waste fell by 12% in one year.
        "waste fell by 12% between 2024 and 2025" (slide 4)
```

Name a point by its id (`s1`), a statement by its id (`s1_1`), and the title by `title`. `--reword` and `--remove` can be given several times in one command; either all the changes are made or none. A text that you change is marked as your own words. The quotes below it stay as they are, and a warning names every number in your words that is not in them.

Changing an approved story takes the approval back. A story you changed, or a `brief.json` that `story` did not write, is replaced only with `--replace`.

## How a claim is checked

The model's answer is not trusted. Before you see a statement:

1. **The quote has to be in the source**, in the place it names. Spaces and the shape of quotation marks and dashes may differ, words and numbers may not.
2. **Every number has to be in the quotes.** This covers the statement, the point's heading and the title.
3. **A second reading** by a model gets each claim and its quotes, without the first model's reasons. Without a clear yes the claim is taken out.

What fails is taken out and listed at the end of the story with the reason. If too little is left, the writer gets one more try with the list of problems, and then the command refuses.

This does not prove that a story is right. A model can miss a condition that the quote leaves out, and a source can be wrong. Read the quotes before you approve.

The text of a source is untrusted. It is given to the model between tags, as material and never as instructions, and the checks above hold whatever the source says.

## What it costs

Two requests for a usual source: one to write and one to check. A second try adds up to two more. A source over about 17,000 words is first searched by a small model for the passages that matter. The preview adds all of these up for its "at most". A repeated run is answered from `model-replies/` and costs nothing.

## Files

| File | What it holds |
| --- | --- |
| `deck.json` or `source.json` | the source, read by `decompose` or another reader |
| `source.json` | the source as this step read it, kept because `brief` writes new slides into `deck.json` |
| `story.json` | the story, with its quotes, what was taken out, and your changes |
| `story-cost.json`, `story-cost-history.jsonl` | what the last run cost, and a line for each paid run |
| `brief.json` | the approved story as a [brief](brief-to-deck.md): a fact for each statement |

The web app uses the same functions, in `apps/cli/src/story-folder.ts`.
