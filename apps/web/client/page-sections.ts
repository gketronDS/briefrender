// Which of the four sections of the page "New video" is shown, and what stands around it.
import { findElement } from '../../script-editor/page/make-element.ts';

type SectionName = 'start' | 'name' | 'making' | 'choose';

export const sections: Record<SectionName, HTMLElement> = {
  start: findElement('start', HTMLElement),
  name: findElement('name', HTMLElement),
  making: findElement('making', HTMLElement),
  choose: findElement('choose', HTMLElement),
};
export const startProblem = findElement('start-problem', HTMLElement);

export function showSection(name: SectionName): void {
  for (const [sectionName, section] of Object.entries(sections)) {
    section.hidden = sectionName !== name;
  }
  sections[name].querySelector('h1')?.focus();
  window.scrollTo(0, 0);
}

export function showProblem(place: HTMLElement, sentence: string | null): void {
  place.textContent = sentence ?? '';
  place.hidden = sentence === null;
}

export function showSide(title: string, sourceName: string): void {
  findElement('place', HTMLElement).textContent = title;
  findElement('side-title', HTMLElement).textContent = title;
  findElement('side-name', HTMLElement).textContent = sourceName;
  findElement('side-source', HTMLElement).hidden = false;
}

export function showStart(problem: string | null = null): void {
  findElement('place', HTMLElement).textContent = 'Make a new video';
  findElement('side-source', HTMLElement).hidden = true;
  showProblem(startProblem, problem);
  showSection('start');
}
