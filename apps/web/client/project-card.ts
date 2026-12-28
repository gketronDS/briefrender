// One video in the list. Every text from the server goes in as text, never as HTML.
import { makeElement } from '../../script-editor/page/make-element.ts';
import type { ProjectState, ProjectSummary } from '../server/project-store.ts';
import { lengthLine, savedLine } from './project-words.ts';

// The words on the button of each kind of project, and what follows its address.
const WAYS_IN: Record<ProjectState, { label: string; path: string }> = {
  draft: { label: 'Go on with the story', path: 'story' },
  video: { label: 'Open video', path: '' },
};

function openLink(project: ProjectSummary): HTMLAnchorElement {
  const { label, path } = WAYS_IN[project.state];
  const link = makeElement('a', 'button primary', label);
  link.href = `/projects/${encodeURIComponent(project.id)}/${path}`;
  // Otherwise every link in the list would sound the same.
  link.setAttribute('aria-label', `${label}: ${project.title}`);
  return link;
}

export function makeProjectCard(project: ProjectSummary): HTMLElement {
  const card = makeElement('article', 'project');
  card.append(makeElement('h2', '', project.title));
  const length = lengthLine(project.sceneCount, project.totalSeconds);
  if (length !== null) {
    card.append(makeElement('p', 'quiet', length));
  }
  card.append(makeElement('p', '', savedLine(project.changedAt)));
  if (project.problem !== null) {
    card.append(makeElement('p', '', project.problem));
    return card;
  }
  if (project.state === 'draft') {
    card.append(makeElement('p', 'quiet', 'Not a video yet: the source is read, the story comes next.'));
  }
  card.append(openLink(project));
  return card;
}
