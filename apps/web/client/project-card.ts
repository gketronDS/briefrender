// One video in the list. Every text from the server goes in as text, never as HTML.
import { makeElement } from '../../script-editor/page/make-element.ts';
import type { ProjectSummary } from '../server/project-store.ts';
import { lengthLine, savedLine } from './project-words.ts';

function openLink(project: ProjectSummary): HTMLAnchorElement {
  const link = makeElement('a', 'button primary', 'Open video');
  link.href = `/projects/${encodeURIComponent(project.id)}/`;
  // Otherwise every link in the list would sound the same.
  link.setAttribute('aria-label', `Open video ${project.title}`);
  return link;
}

// The sentence, and under it the command that the store may have added on a line of its own.
function problemElements(problem: string): HTMLElement[] {
  const [sentence = '', ...commands] = problem.split('\n');
  return [makeElement('p', '', sentence), ...commands.map((command) => makeElement('code', '', command))];
}

export function makeProjectCard(project: ProjectSummary): HTMLElement {
  const card = makeElement('article', 'project');
  card.append(makeElement('h2', '', project.title));
  const length = lengthLine(project.sceneCount, project.totalSeconds);
  if (length !== null) {
    card.append(makeElement('p', 'quiet', length));
  }
  card.append(makeElement('p', '', savedLine(project.changedAt)));
  if (project.problem === null) {
    card.append(openLink(project));
  } else {
    card.append(...problemElements(project.problem));
  }
  return card;
}
