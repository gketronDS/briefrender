// The loop itself: looks for a push, and brings the page to it.
import { setTimeout as wait } from 'node:timers/promises';
import { printableLine, printableSentence } from '../../packages/contracts/src/printable-text.ts';
import { fetchBranch, lookAtBranch } from './followed-branch.ts';
import type { BranchLook } from './followed-branch.ts';
import { installIfNeeded } from './install.ts';
import type { InstallCommand } from './install.ts';
import { startPage } from './page-process.ts';
import type { Page } from './page-process.ts';
import { checkOutCopy, findReasonToWait, lookAtCopy, readCopyBranch, readSubject } from './tried-copy.ts';
import type { TriedCopy } from './tried-copy.ts';

export interface TryLoopOptions {
  copy: TriedCopy;
  // Where the branch is fetched from.
  address: string;
  branch: string;
  jobFolder: string;
  port: number;
  intervalMs: number;
  installCommand: InstallCommand;
  now: () => Date;
  say: (line: string) => void;
  // Output of the page and of npm, passed through as it is.
  onOutput: (chunk: Buffer) => void;
  stop: AbortSignal;
}

const WAITING = 'Waiting for the next push.';

// Runs until `stop` fires; the result is then null. Any other result is the reason why the loop
// could not begin.
export async function runTryLoop(options: TryLoopOptions): Promise<string | null> {
  const loop = new TryLoop(options);
  try {
    return await loop.run();
  } finally {
    await loop.endPage();
  }
}

class TryLoop {
  private readonly options: TryLoopOptions;
  private page: Page | null = null;
  // The commit that was last brought to the page, also when it did not start. It is not tried
  // again; the next push has another one.
  private handledCommit: string | null = null;
  // The commit that was last fetched. It differs from the one above while an update is held up.
  private fetchedCommit: string | null = null;
  private didInstallFail = false;
  // What was said last about GitHub and about the user's changes, so that it is said once.
  private lastLookStatus: BranchLook['status'] = 'found';
  private lastReasonToWait = '';

  constructor(options: TryLoopOptions) {
    this.options = options;
  }

  async run(): Promise<string | null> {
    const problem = await this.begin();
    if (problem !== null) {
      return problem;
    }
    while (!this.options.stop.aborted) {
      // Ends early, with an error, when the loop is stopped.
      await wait(this.options.intervalMs, undefined, { signal: this.options.stop }).catch(() => undefined);
      await this.lookOnce();
    }
    return null;
  }

  private async begin(): Promise<string | null> {
    const { copy, branch, stop } = this.options;
    const found = await lookAtCopy(copy);
    if (found.status === 'foreign') {
      return `${this.shownPath()} exists but is not this repository's worktree. Move or delete it, then start again.`;
    }
    const isFromBranch = found.status === 'ours' && (await readCopyBranch(copy)) === branch;
    const look = await this.lookForCommit();
    if (stop.aborted) {
      return null;
    }

    if (look.status !== 'found') {
      if (!isFromBranch) {
        return this.describeLook(look);
      }
      this.reportLook(look);
      this.options.say('Running the version that was fetched last.');
      await this.runWhatIsThere();
      return null;
    }
    await this.update(look.commit);
    const isHeld = this.lastReasonToWait !== '';
    if (isHeld && isFromBranch && !stop.aborted) {
      this.options.say('Running what is in the folder trying now, with your changes.');
      await this.runWhatIsThere();
    }
    return null;
  }

  private async lookOnce(): Promise<void> {
    if (this.options.stop.aborted) {
      return;
    }
    const look = await this.lookForCommit();
    if (this.options.stop.aborted) {
      return;
    }
    this.reportLook(look);
    if (look.status === 'found') {
      await this.update(look.commit);
    }
  }

  // Where the branch stands; fetched when that is new.
  private async lookForCommit(): Promise<BranchLook> {
    const { copy, address, branch, stop } = this.options;
    const look = await lookAtBranch(copy.root, address, branch, stop);
    if (look.status !== 'found' || stop.aborted) {
      return look;
    }
    if (look.commit === this.handledCommit || look.commit === this.fetchedCommit) {
      return look;
    }
    const fetched = await fetchBranch(copy.root, address, branch);
    if (fetched.status === 'found') {
      this.fetchedCommit = fetched.commit;
    }
    return fetched;
  }

  private describeLook(look: BranchLook): string {
    if (look.status === 'unreachable') {
      return `GitHub cannot be reached (${look.problem}).`;
    }
    return `There is no branch ${printableLine(this.options.branch, { maxLength: 300 })} on GitHub.`;
  }

  // Says it once when GitHub or the branch goes away, and once when it is back.
  private reportLook(look: BranchLook): void {
    const { say } = this.options;
    if (look.status === this.lastLookStatus) {
      return;
    }
    this.lastLookStatus = look.status;
    if (look.status === 'found') {
      say('GitHub can be reached again and has the branch.');
      if (this.didInstallFail) {
        // npm probably missed the same connection, so this version gets one more try.
        this.handledCommit = null;
      }
      return;
    }
    say(`${this.describeLook(look)} Trying again until it works. ${this.describePage()}`);
  }

  private describePage(): string {
    return this.page?.isRunning() ? 'The running page stays as it is.' : 'No page is running.';
  }

  private async update(target: string): Promise<void> {
    const { copy, branch, stop } = this.options;
    const found = await lookAtCopy(copy);
    const isDeleted = found.status === 'missing';
    if (target === this.handledCommit && !isDeleted) {
      // Also after a push that took the branch back to the version already here.
      this.lastReasonToWait = '';
      return;
    }

    // At the start the newest version can be here already. Nothing is replaced then, so changes
    // of the user's hold nothing up.
    const isAlreadyHere = found.status === 'ours' && found.commit === target;
    const reason = isAlreadyHere ? null : await findReasonToWait(copy, target);
    if (reason !== null) {
      this.reportReasonToWait(reason);
      return;
    }
    if (isAlreadyHere) {
      const changes = (await findReasonToWait(copy, target)) ?? [];
      changes.forEach((line) => this.options.say(line));
      if (changes.length > 0) {
        this.options.say('The newest version is already here, so nothing is replaced. The page runs with your changes.');
      }
    }
    if (this.lastReasonToWait !== '') {
      this.lastReasonToWait = '';
      this.options.say('Nothing is in the way of the update any more.');
    }

    if (this.page?.isRunning()) {
      this.options.say(`Version ${target.slice(0, 7)} has arrived; restarting the page.`);
    }
    await this.endPage();
    if (stop.aborted) {
      return;
    }
    // Looked at again: ending the page can take minutes, and the user may have typed meanwhile.
    const lateReason = isAlreadyHere ? null : await findReasonToWait(copy, target);
    const problem = lateReason === null ? await checkOutCopy(copy, target, branch) : null;
    if (lateReason !== null || problem !== null) {
      await this.runWhatIsThere();
      if (lateReason !== null) {
        this.reportReasonToWait(lateReason);
      } else {
        this.handledCommit = target;
        this.options.say(`Git could not check out ${target.slice(0, 7)}: ${problem} ${this.describePage()} ${WAITING}`);
      }
      return;
    }
    this.handledCommit = target;
    await this.runWhatIsThere();
  }

  private reportReasonToWait(reason: string[]): void {
    const text = reason.join('\n');
    if (text === this.lastReasonToWait) {
      return;
    }
    this.lastReasonToWait = text;
    const advice = `To go on, undo that, or copy what you want to keep and delete the folder ${this.shownPath()}`;
    const lines = [
      'There is a new version, but it is not put in place, so that nothing of yours is lost.',
      ...reason,
      `Nothing was changed. ${this.describePage()}`,
      `${advice}. The update then follows by itself.`,
    ];
    lines.forEach((line) => this.options.say(line));
  }

  // Installs and starts the version that is in the folder, and says how that went.
  private async runWhatIsThere(): Promise<void> {
    const { copy, stop, say, onOutput, jobFolder, port, installCommand } = this.options;
    const found = await lookAtCopy(copy);
    if (found.status !== 'ours') {
      return;
    }
    this.handledCommit ??= found.commit;
    const name = await this.describeCommit(found.commit);

    const installProblem = await installIfNeeded({ folder: copy.path, command: installCommand, stop, say, onOutput });
    this.didInstallFail = installProblem !== null;
    if (stop.aborted) {
      return;
    }
    if (installProblem !== null) {
      this.reportFailure(name, installProblem);
      return;
    }

    const isUpdate = this.page !== null;
    const onUnexpectedEnd = () => say(`The page has ended by itself. The output above is what to send to Claude. ${WAITING}`);
    const started = await startPage({ folder: copy.path, jobFolder, port, stop, say, onOutput, onUnexpectedEnd });
    if (stop.aborted) {
      // Remembered so that `endPage` ends it.
      this.page = started.ok ? started.page : null;
      return;
    }
    if (!started.ok) {
      this.reportFailure(name, started.problem);
      return;
    }
    this.page = started.page;
    const reload = isUpdate ? ' Reload the page in your browser.' : '';
    say(`Running ${name}, since ${timeOfDay(this.options.now())}.${reload}`);
  }

  private reportFailure(name: string, problem: string): void {
    this.options.say(`${name} is not running: ${problem}. The output above is what to send to Claude. ${WAITING}`);
  }

  async endPage(): Promise<void> {
    await this.page?.end();
  }

  private async describeCommit(commit: string): Promise<string> {
    const subject = await readSubject(this.options.copy, commit);
    return printableSentence(`${commit.slice(0, 7)} "${subject}"`);
  }

  private shownPath(): string {
    return printableLine(this.options.copy.path, { maxLength: 300 });
  }
}

function timeOfDay(date: Date): string {
  const parts = [date.getHours(), date.getMinutes(), date.getSeconds()];
  return parts.map((part) => String(part).padStart(2, '0')).join(':');
}
