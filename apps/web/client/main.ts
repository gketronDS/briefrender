// The page "Your videos". It only reads: everything it shows comes from /api/projects.
import { findElement, makeElement } from '../../script-editor/page/make-element.ts';
import type { ProjectListReply } from '../server/list-types.ts';
import { makeProjectCard } from './project-card.ts';

const intro = findElement('intro', HTMLElement);
const projectList = findElement('projects', HTMLElement);
const makeNewLink = findElement('make-new', HTMLElement);

async function readProjects(): Promise<ProjectListReply> {
  try {
    const response = await fetch('/api/projects');
    return (await response.json()) as ProjectListReply;
  } catch {
    return { ok: false, reason: 'no_answer', messages: ['The app does not answer. Was it ended in the terminal?'] };
  }
}

// Leads the list while there is no video.
function makeFirstVideoCard(): HTMLElement {
  const card = makeElement('article', 'project');
  const link = makeElement('a', 'button primary', 'Make a new video');
  link.href = '/new';
  card.append(
    makeElement('h2', '', 'Make your first video'),
    makeElement('p', 'quiet', 'Start with a PowerPoint, a brief or our sample. Nothing is sent or paid without your approval.'),
    link,
  );
  return card;
}

async function showProjects(): Promise<void> {
  const reply = await readProjects();
  // Without a video the card says it already.
  makeNewLink.hidden = !reply.ok || reply.projects.length === 0;
  if (!reply.ok) {
    intro.textContent = reply.messages.join(' ');
    projectList.replaceChildren();
  } else if (reply.projects.length === 0) {
    intro.textContent = 'There is no video here yet.';
    projectList.replaceChildren(makeFirstVideoCard());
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
