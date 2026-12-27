// The page "Your videos". It only reads: everything it shows comes from /api/projects.
import { findElement, makeElement } from '../../script-editor/page/make-element.ts';
import type { FirstVideoAdvice, ProjectListReply } from '../server/list-types.ts';
import { makeProjectCard } from './project-card.ts';

const intro = findElement('intro', HTMLElement);
const projectList = findElement('projects', HTMLElement);

async function readProjects(): Promise<ProjectListReply> {
  try {
    const response = await fetch('/api/projects');
    return (await response.json()) as ProjectListReply;
  } catch {
    return { ok: false, reason: 'no_answer', messages: ['The app does not answer. Was it ended in the terminal?'] };
  }
}

function showFirstVideoAdvice(advice: FirstVideoAdvice): void {
  intro.textContent = advice.sentence;
  projectList.replaceChildren(...advice.commands.map((command) => makeElement('code', '', command)));
}

async function showProjects(): Promise<void> {
  const reply = await readProjects();
  if (!reply.ok) {
    intro.textContent = reply.messages.join(' ');
    projectList.replaceChildren();
  } else if (reply.projects.length === 0) {
    showFirstVideoAdvice(reply.firstVideo);
  } else {
    intro.textContent = 'Pick up where you left off.';
    projectList.replaceChildren(...reply.projects.map(makeProjectCard));
  }
}

// A browser can bring the page back as it was when a person goes back to it. A video may have
// changed meanwhile.
window.addEventListener('pageshow', (event) => {
  if (event.persisted) {
    void showProjects();
  }
});

await showProjects();
