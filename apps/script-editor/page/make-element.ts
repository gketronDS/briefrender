// Small helpers for building the page. Text always goes in through textContent, so whatever a
// file holds is shown as text and never read as HTML.

export function makeElement<Name extends keyof HTMLElementTagNameMap>(name: Name, className = '', text = ''): HTMLElementTagNameMap[Name] {
  const element = document.createElement(name);
  if (className !== '') {
    element.className = className;
  }
  element.textContent = text;
  return element;
}

// An element of index.html. One that is missing is a mistake in the page, so it stops the page.
export function findElement<ElementType extends HTMLElement>(id: string, type: new () => ElementType): ElementType {
  const element = document.getElementById(id);
  if (!(element instanceof type)) {
    throw new Error(`index.html has no ${type.name} with the id ${id}`);
  }
  return element;
}

// A line that starts with two spaces belongs under the line before it, as in the commands' output.
export function showLines(list: HTMLElement, lines: string[]): void {
  list.replaceChildren();
  let innerList: HTMLElement | null = null;
  for (const line of lines) {
    const item = makeElement('li', '', line.trim());
    if (!line.startsWith('  ') || list.lastElementChild === null) {
      list.append(item);
      innerList = null;
      continue;
    }
    if (innerList === null) {
      innerList = makeElement('ul');
      list.lastElementChild.append(innerList);
    }
    innerList.append(item);
  }
}
