# Background jobs

Planning and making a video take minutes. A job does such work outside the web page and outside the program that serves it, so it goes on when the page is closed, the connection drops or a program is restarted. An AI request that a job has sent is never sent a second time unless a person agrees.

This part is for programmers. Nothing in the app uses it yet: the pages and the command that runs a worker come next.

```
 page or command             PostgreSQL                       worker
 ───────────────             ──────────                       ──────
 startJob  ───────────────►  jobs: queued
                             jobs: running      ◄───────────  claimNextJob, then a sign of life
                                                              every 15 seconds
                             job_model_calls:   ◄───────────  1. "I am about to send this"
                               sent                           2. sends the AI request
                               answered         ◄───────────  3. keeps the answer
 readJob   ◄───────────────  jobs: succeeded    ◄───────────  endJob
```

## The states of a job

| State | Meaning | What comes next |
| --- | --- | --- |
| `queued` | Waits for a worker. | `running`, `cancelled` |
| `running` | A worker has it. | any other state |
| `needs_input` | An AI request was sent and its answer never came. A person decides whether to send it again. | `queued` with `resumeJob`, `cancelled` |
| `failed` | It could not be finished. | `queued` with `resumeJob`, `cancelled` |
| `succeeded` | Done; the result is in the job. | nothing |
| `cancelled` | A person stopped it. | nothing |

A project has at most one job that is queued, running or waiting for a person.

## When something breaks

| What happens | What the job does |
| --- | --- |
| The page is closed, or the connection drops | It goes on. `readLatestJob` finds it again from the project. |
| The start button is pressed twice | The same `requestId` gives the same job. |
| The worker is killed | Its lease ends after a minute without a sign of life. Another worker takes the job and starts from the beginning, with the answers that are kept. After three such ends the job fails, because the job itself may be the cause. |
| The worker only seemed dead | Every job has an attempt number that goes up when it is taken. The older worker can change nothing any more, except to add an answer it was still waiting for. |
| The worker is shut down | It waits for the answers under way, sends nothing new and puts the job back. |
| The database is away for a moment | Keeping an answer is tried for about a minute. If it takes longer than the lease, the worker stops by itself before the lease ends, and the job goes back to the queue. |
| It dies after saving the plan and before ending the job | The plan was saved under the id of the job, so the next worker finds it and does not save it twice. |

## Never paying twice, and its limit

A program cannot send a request and write down that it was sent in one step. So the job writes first. If a worker dies after that, the record says `sent` and there is no answer: perhaps the request was paid for, perhaps it never left. Nobody can tell, and guessing could cost money. The job then stops at `needs_input` and shows how many requests would be sent again and the most they can cost. `resumeJob` takes exactly that price as the approval and raises the limits of the job by it. The approval holds for one more try: if that fails too, even at the same price, the person is asked again.

The approved cost and number of requests count for all attempts of a job together. A request whose cost is not known counts with the most it can cost.

What is kept of a request is its hash, its cost and its answer, never the prompt. The answers are deleted when the job has succeeded or was cancelled.

## Adding a kind of job

Write a `JobHandler` (`packages/server/src/jobs/worker.ts`) and give it to `runWorker`. `apps/orchestrator/jobs/plan-job.ts` is the example. The rules:

- It may run again from the start, so doing it twice must do no harm. Save under the id `job:<job id>`.
- Every AI request goes through `withDurableCalls` (`apps/orchestrator/gateway/durable-gateway.ts`). Wait for `allSettled()` before the handler ends.
- When `signal` is aborted, start nothing new, and throw.
- Throw a `JobFailure` with sentences for the person. The message of any other error is not shown and not logged, because it may repeat what is in a customer's file.

To erase a project, lock its rows in `jobs` first, then delete its `job_model_calls`, its `jobs` and the project. A worker that is busy with one notices that the job is gone, stops, and its result is thrown away.

## Why the queue is a table

A queue service such as SQS would be one more thing to run and pay for, and would tie the app to one provider. The state of a job has to be in the database in any case. A worker asks once a second, which costs a small database nothing worth counting. Any number of workers can ask at the same time and each gets a different job. If that is ever too slow, a queue service can wake the workers, and this table stays the truth.

## Not built yet

- The command that starts a worker, and the pages that start and follow a job.
- Making the video as a job. Planning is the only kind so far.
- Work at fixed times, and limits for each workspace.
- An edit that is saved while a plan is being written wins: the plan cannot be saved then, although it was paid for. The pages should not offer editing while a job runs.

## Tests

`npm run test:database` runs them with a throwaway PostgreSQL. `apps/database-tests/plan-job.test.ts` starts workers as programs of their own and kills them, once while a request waits for its answer and once just before the plan is saved. The model service in it is a small server on your own computer, so the tests cost nothing.
