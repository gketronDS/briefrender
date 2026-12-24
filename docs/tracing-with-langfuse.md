# Trace planning runs with your own Langfuse

The `plan` command can record each run in [Langfuse](https://langfuse.com), an open-source tool for looking at model requests. A trace shows the four planning steps (annotate, outline, narrate, assemble) and, under each step, the model requests it made: which model, how many tokens, what it cost, how long it took and whether it failed.

Tracing is off unless you turn it on, and there is no default server. Traces go to the address you name and nowhere else.

## 1. Start a Langfuse server

Follow the "Self-hosting" section of Langfuse's own documentation; its Docker Compose guide is the one for a single machine. The steps are not copied here because they change between versions. Use a current version, because traces are sent to its OpenTelemetry endpoint (`/api/public/otel`), which old versions do not have.

## 2. Create a project and its keys

Open your server in a browser, sign up, and create an organization and a project. In the project's settings, create API keys. You get a public key and a secret key. Treat the secret key like a password: keep it out of the repository and out of chat messages.

## 3. Set the variables

| Variable | Needed | Meaning |
| --- | --- | --- |
| `BRIEFRENDER_TRACING` | yes | `langfuse` turns tracing on. Unset or empty means off. |
| `LANGFUSE_BASE_URL` | yes | The address of your server, for example `http://localhost:3000`. |
| `LANGFUSE_PUBLIC_KEY` | yes | The project's public key. |
| `LANGFUSE_SECRET_KEY` | yes | The project's secret key. |
| `BRIEFRENDER_TRACE_CONTENT` | no | `1` also sends the prompt and reply text. Any other value leaves it out. |
| `BRIEFRENDER_TRACING_ALLOW_CLOUD` | no | `1` allows an address at `langfuse.com`. Without it such an address is refused. |

If the server is on another machine, use an `https://` address: over `http://` the keys and the traces travel unencrypted.

## 4. Run the free stand-in and find the trace

The stand-in needs no model key and costs nothing, so it is a good first test:

```
export BRIEFRENDER_TRACING=langfuse
export LANGFUSE_BASE_URL=http://localhost:3000
export LANGFUSE_PUBLIC_KEY=...
export LANGFUSE_SECRET_KEY=...
npm run cli -- plan path/to/output-folder --stand-in
```

The first line printed says where the traces go and whether they carry text:

```
Tracing this run to http://localhost:3000 (prompt and reply text are not included).
```

In Langfuse, open the project and its list of traces. The newest one is named `briefrender.plan`. Inside it are the four steps, with the requests `briefrender.annotate`, `briefrender.outline` and `briefrender.narration` under them.

A paid run (`--confirm-cost`) is traced the same way. `--preview` sends nothing and is not traced.

## What is sent

For each model request: the stage, its label (an element or scene id such as `el_1_2` or `scn_02`), which gateway answered (`anthropic` or `free-stand-in`), the model, the output token limit, the tokens used, the cost in dollars, whether the reply came from the cache, whether it worked, the error code if it did not, and the start and end times. Element ids are sent as labels even when the text is not, so if you write a `deck.json` by hand, do not put words you want to keep private in its ids.

For each step: its name, its times, the error code if it failed, and LangGraph's own labels for the step.

A reply from the cache is shown with the tokens it used when it was first fetched, and a cost of 0.

## What is not sent

- The deck, the plan, the prompts and the replies, unless you set `BRIEFRENDER_TRACE_CONTENT=1`.
- Error messages. Only the code is sent, because a message can quote the deck.
- Your model provider's key.

## Turning the text on

Set `BRIEFRENDER_TRACE_CONTENT=1` to see each request's full prompt and reply in Langfuse. The prompts contain the deck's text, so everyone who can open the Langfuse project can then read the deck. The steps never carry text; look at the requests under them.

## When something is wrong

A run that asks for tracing with a setting missing or not usable is refused before it starts, with one sentence that says which one.

Once a run has started, tracing cannot make it fail, and it writes the same `plan.json` as an untraced run. The traces are sent while the run goes on and once more at the end. After Ctrl-C this last delivery happens only for a paid run, where what was still in progress is marked "The run ended before this finished."; a stand-in run stops at once, and traces it had not sent yet are lost. If that last delivery fails, the command prints one line and exits as it would have:

```
The traces could not be sent to http://localhost:3000 (HTTP 401). The run itself is not affected.
```

`HTTP 401` means the server did not accept the keys. "The server could not be reached" means no connection was made; "the batch could not be delivered" means the server was there but did not take the traces. A server that cannot be reached holds up the end of the command for at most 10 seconds.

LangSmith is a different service, run by a third party. The command still refuses to plan while a LangSmith tracing variable is set; Langfuse tracing does not use those variables.

## Not built yet

Datasets, experiments and scores in Langfuse come in the next wave of work.
