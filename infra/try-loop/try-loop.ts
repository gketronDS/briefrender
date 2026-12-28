// The loop itself: looks for a push, and brings the page to it.
import { setTimeout as wait } from 'node:timers/promises';
import { printableLine, printableSentence } from '../../packages/contracts/src/printable-text.ts';
import { chooseVersion, fetchBranches, lookAtBranches } from './followed-branches.ts';
import type { BranchHead, BranchLook, Version } from './followed-branches.ts';
import { installIfNeeded } from './install.ts';
import type { InstallCommand } from './install.ts';
import type { LoopStatus } from './loop-lock.ts';
import { findNewerCommands } from './newer-commands.ts';
import { choosePageCommand } from './page-command.ts';
import type { Videos } from './page-command.ts';
import { startPage } from './page-process.ts';
import type { Page } from './page-process.ts';
import { Retry } from './retry.ts';
import { checkOutCopy, findReasonToWait, lookAtCopy, readCopyBranch, readSubject } from './tried-copy.ts';
import type { TriedCopy } from './tried-copy.ts';

// A version whose packages are installed.
export interface InstalledVersion {
  folder: string;
  commit: string;
}

export interface TryLoopOptions {
  copy: TriedCopy;
  // Where the branches are fetched from.
  address: string;
  branches: string[];
  videos: Videos;
  port: number;
  intervalMs: number;
  installCommand: InstallCommand;
  now: () => Date;
  say: (line: string) => void;
  // Output of the page and of npm, passed through as it is.
  onOutput: (chunk: Buffer) => void;
  // Called when the state of the page changes, for other commands to read.
  onPage: (page: LoopStatus['page']) => void;
  // Given to the page besides what environment.ts lets through.
  pageVariables: Record<string, string>;
  // Called before a version's page starts, and again in every round while it runs. It must return
  // soon, because nothing else happens meanwhile, and it must not throw.
  prepareVersion: (version: InstalledVersion) => Promise<void>;
  // How the user starts the loop again, as in "<restart> try this version again".
  restart: string;
  stop: AbortSignal;
}

const MAX_INSTALL_RETRIES = 3;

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
  // Where the branches stood when they were last fetched.
  private fetchedHeads: BranchHead[] = [];
  private readonly installRetry = new Retry();
  private readonly checkoutRetry = new Retry();
  // What the checkout above is about: the commit, and whether the folder was there. When either
  // changes, the new checkout does not wait for the old one's turn.
  private lastCheckout = '';
  // What was said last, so that each thing is said once.
  private lastLookStatus: BranchLook['status'] = 'found';
  private lastAbsentBranch: string | null = null;
  private lastReasonToWait = '';
  private lastCheckoutProblem = '';
  private lastLeftOut = '';
  private lastShown = '';
  // The version whose newer commands were last looked for.
  private lastComparedCommit = '';
  private isWaitingForVideo = false;
  private installed: InstalledVersion | null = null;

  constructor(options: TryLoopOptions) {
    this.options = options;
  }

  async run(): Promise<string | null> {
    const problem = await this.begin();
    this.notePage();
    if (problem !== null) {
      return problem;
    }
    while (!this.options.stop.aborted) {
      // Ends early, with an error, when the loop is stopped.
      await wait(this.options.intervalMs, undefined, { signal: this.options.stop }).catch(() => undefined);
      await this.lookOnce();
      this.notePage();
    }
    return null;
  }

  private notePage(): void {
    if (!this.options.stop.aborted) {
      this.options.onPage(this.page?.isRunning() ? 'running' : 'not running');
    }
  }

  private async begin(): Promise<string | null> {
    const { copy, stop } = this.options;
    const found = await lookAtCopy(copy);
    if (found.status === 'foreign') {
      return `${this.shownPath()} exists but is not this repository's worktree. Move or delete it, then start again.`;
    }
    const isUsable = found.status === 'ours' && (await this.isFromFollowedBranch());
    const look = await this.lookForCommit();
    if (stop.aborted) {
      return null;
    }

    if (look.status !== 'found') {
      if (!isUsable) {
        return this.describeLook(look);
      }
      this.reportLook(look);
      this.options.say('Running the version that was fetched last.');
      await this.runWhatIsThere();
      return null;
    }
    this.reportLook(look);
    await this.bringUpToDate(look.heads);
    const isHeld = this.lastReasonToWait !== '';
    if (isHeld && this.page === null && isUsable && !stop.aborted) {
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
      await this.bringUpToDate(look.heads);
      await this.repeatInstall();
    }
    if (this.isWaitingForVideo && !this.options.stop.aborted) {
      await this.runWhatIsThere();
    }
    if (this.installed !== null && this.page?.isRunning() && !this.options.stop.aborted) {
      await this.options.prepareVersion(this.installed);
    }
  }

  private async bringUpToDate(heads: BranchHead[]): Promise<void> {
    const version = await chooseVersion(this.options.copy.root, heads);
    await this.update(version);
    this.reportLeftOut(version);
  }

  // Where the branches stand; fetched when that is new.
  private async lookForCommit(): Promise<BranchLook> {
    const { copy, address, branches, stop } = this.options;
    const look = await lookAtBranches(copy.root, address, branches, stop);
    if (look.status !== 'found' || stop.aborted) {
      return look;
    }
    if (JSON.stringify(look.heads) === JSON.stringify(this.fetchedHeads)) {
      return look;
    }
    const existing = look.heads.map((head) => head.branch);
    const fetched = await fetchBranches(copy.root, address, existing);
    if (fetched.status === 'found') {
      this.fetchedHeads = fetched.heads;
    }
    return fetched;
  }

  private describeLook(look: BranchLook): string {
    if (look.status === 'unreachable') {
      return `GitHub cannot be reached (${look.problem}).`;
    }
    return `There is no branch ${this.options.branches.map(shownBranch).join(' or ')} on GitHub.`;
  }

  // Says it once when GitHub or a branch goes away, and once when it is back.
  private reportLook(look: BranchLook): void {
    const { say } = this.options;
    if (look.status === 'found') {
      this.reportAbsentBranch(look.heads);
    }
    if (look.status === this.lastLookStatus) {
      return;
    }
    this.lastLookStatus = look.status;
    if (look.status === 'found') {
      say('GitHub can be reached again and has a followed branch.');
      if (this.installRetry.failures > 0) {
        // npm probably missed the same connection, so the tries before do not count.
        this.installRetry.clear();
        this.installRetry.noteFailure();
      }
      return;
    }
    say(`${this.describeLook(look)} Trying again until it works. ${this.describePage()}`);
  }

  // One of two followed branches can be missing: the fix branch is deleted at times.
  private reportAbsentBranch(heads: BranchHead[]): void {
    const { branches, say } = this.options;
    const existing = heads.map((head) => head.branch);
    const absent = branches.find((branch) => !existing.includes(branch)) ?? null;
    if (absent === this.lastAbsentBranch) {
      return;
    }
    this.lastAbsentBranch = absent;
    if (absent === null) {
      say('All followed branches are on GitHub again.');
    } else {
      say(`There is no branch ${shownBranch(absent)} on GitHub, so only ${existing.map(shownBranch).join(' and ')} is followed.`);
    }
  }

  // Main can be the newest and still lack fixes that are not merged yet. Also said when such a
  // fix is pushed while main runs, because nothing else would happen then.
  private reportLeftOut(version: Version): void {
    if (version.leftOut === null) {
      this.lastLeftOut = '';
      return;
    }
    const isRunning = this.page?.isRunning() === true && this.handledCommit === version.commit;
    const text = `${version.commit} ${version.leftOut.commit}`;
    if (isRunning && text !== this.lastLeftOut) {
      this.lastLeftOut = text;
      this.options.say(`Fixes on ${shownBranch(version.leftOut.branch)} are not in this version yet; main has the newer commit.`);
    }
  }

  private async isFromFollowedBranch(): Promise<boolean> {
    const branch = await readCopyBranch(this.options.copy);
    return branch !== null && this.options.branches.includes(branch);
  }

  private describePage(): string {
    return this.page?.isRunning() ? 'The running page stays as it is.' : 'No page is running.';
  }

  private async update(version: Version): Promise<void> {
    const { copy, stop } = this.options;
    const target = version.commit;
    const found = await lookAtCopy(copy);
    const isDeleted = found.status === 'missing';
    if (target === this.handledCommit && !isDeleted) {
      // Also after a push that took the branch back to the version already here.
      this.lastReasonToWait = '';
      return;
    }
    const checkout = `${target} ${found.status}`;
    if (checkout !== this.lastCheckout) {
      this.lastCheckout = checkout;
      this.lastCheckoutProblem = '';
      this.checkoutRetry.clear();
    }
    if (!this.checkoutRetry.isDue()) {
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
        this.options.say('The newest version is already here, so nothing is replaced. The page runs with your changes; to be without them, undo them or delete the folder trying.');
      }
    }
    if (this.lastReasonToWait !== '') {
      this.lastReasonToWait = '';
      this.options.say('Nothing is in the way of the update any more.');
    }

    if (this.page?.isRunning() && this.checkoutRetry.failures > 0) {
      this.options.say(`Trying version ${target.slice(0, 7)} again; restarting the page.`);
    } else if (this.page?.isRunning()) {
      this.options.say(`Version ${target.slice(0, 7)} has arrived; restarting the page.`);
    }
    await this.endPage();
    if (stop.aborted) {
      return;
    }
    // Looked at again: ending the page can take minutes, and the user may have typed meanwhile.
    const lateReason = isAlreadyHere ? null : await findReasonToWait(copy, target);
    const problem = lateReason === null ? await checkOutCopy(copy, target, version.branch) : null;
    if (lateReason !== null || problem !== null) {
      // At the start the folder can hold a version of a branch that is not followed now.
      if (await this.isFromFollowedBranch()) {
        await this.runWhatIsThere();
      }
      if (lateReason !== null) {
        this.reportReasonToWait(lateReason);
      } else {
        this.checkoutRetry.noteFailure();
        this.reportCheckoutProblem(target, problem ?? '');
      }
      return;
    }
    this.handledCommit = target;
    this.installRetry.clear();
    await this.runWhatIsThere();
  }

  private reportCheckoutProblem(target: string, problem: string): void {
    if (problem === this.lastCheckoutProblem) {
      return;
    }
    this.lastCheckoutProblem = problem;
    // The page has to be stopped for each try, so the tries get rarer.
    const next = `It is tried again by itself, less and less often, because each try restarts the page. ${this.options.restart} try it at once.`;
    this.options.say(`Git could not put version ${target.slice(0, 7)} in place: ${problem} ${this.describePage()} ${next}`);
  }

  // An install that failed can work a little later, for example after a lost connection. No page
  // runs meanwhile, so nothing has to be stopped for it.
  private async repeatInstall(): Promise<void> {
    const { failures } = this.installRetry;
    if (failures === 0 || failures > MAX_INSTALL_RETRIES || this.options.stop.aborted) {
      return;
    }
    if (this.installRetry.isDue()) {
      await this.runWhatIsThere();
    }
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
    const { copy, stop, say, onOutput, videos, port, installCommand } = this.options;
    const waiting = `Waiting for the next push. ${this.options.restart} try this version again.`;
    const found = await lookAtCopy(copy);
    if (found.status !== 'ours') {
      return;
    }
    this.handledCommit ??= found.commit;
    const name = await this.describeCommit(found.commit);
    const wasWaitingForVideo = this.isWaitingForVideo;
    this.isWaitingForVideo = false;

    const installProblem = await installIfNeeded({ folder: copy.path, command: installCommand, stop, say, onOutput });
    if (stop.aborted) {
      return;
    }
    if (installProblem !== null) {
      this.installRetry.noteFailure();
      const isLastTry = this.installRetry.failures > MAX_INSTALL_RETRIES;
      this.reportFailure(name, installProblem, isLastTry ? waiting : 'The install is tried again by itself soon.');
      return;
    }
    this.installRetry.clear();

    await this.reportNewerCommands(found.commit);
    const chosen = await choosePageCommand(copy.path, videos);
    if (!chosen.ok) {
      // Looked for again in each round; said once.
      if (!wasWaitingForVideo) {
        chosen.problem.forEach(say);
      }
      this.isWaitingForVideo = true;
      return;
    }
    if (chosen.shows !== this.lastShown) {
      this.lastShown = chosen.shows;
      say(chosen.shows);
    }

    this.installed = { folder: copy.path, commit: found.commit };
    await this.options.prepareVersion(this.installed);
    if (stop.aborted) {
      return;
    }
    const isUpdate = this.page !== null;
    const onUnexpectedEnd = () => {
      say(`The page has ended by itself. The output above is what to send to Claude. ${waiting}`);
      this.notePage();
    };
    const started = await startPage({ folder: copy.path, command: chosen.args, variables: this.options.pageVariables, port, stop, say, onOutput, onUnexpectedEnd });
    if (stop.aborted) {
      // Remembered so that `endPage` ends it.
      this.page = started.ok ? started.page : null;
      return;
    }
    if (!started.ok) {
      this.reportFailure(name, started.problem, waiting);
      return;
    }
    this.page = started.page;
    const reload = isUpdate ? ' Copy any text you have not saved, then reload the page in your browser.' : '';
    say(`Running ${name}, since ${timeOfDay(this.options.now())}.${reload}`);
  }

  private async reportNewerCommands(commit: string): Promise<void> {
    if (commit === this.lastComparedCommit) {
      return;
    }
    this.lastComparedCommit = commit;
    const { copy, say } = this.options;
    const newer = await findNewerCommands(copy.root, commit, await readCopyBranch(copy));
    if (newer !== null) {
      say(newer);
    }
  }

  private reportFailure(name: string, problem: string, next: string): void {
    this.options.say(`${name} is not running: ${problem}. The output above is what to send to Claude. ${next}`);
  }

  async endPage(): Promise<void> {
    if (this.page?.isRunning() && !this.options.stop.aborted) {
      this.options.onPage('starting');
    }
    await this.page?.end();
  }

  private async describeCommit(commit: string): Promise<string> {
    const subject = await readSubject(this.options.copy, commit);
    const branch = await readCopyBranch(this.options.copy);
    const origin = branch === null ? '' : ` from ${shownBranch(branch)}`;
    return printableSentence(`${commit.slice(0, 7)} "${subject}"`) + origin;
  }

  private shownPath(): string {
    return printableLine(this.options.copy.path, { maxLength: 300 });
  }
}

function shownBranch(branch: string): string {
  return printableLine(branch, { maxLength: 300 });
}

function timeOfDay(date: Date): string {
  const parts = [date.getHours(), date.getMinutes(), date.getSeconds()];
  return parts.map((part) => String(part).padStart(2, '0')).join(':');
}
