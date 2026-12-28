// The still of a scene's slide. A slide made from a brief is drawn as SVG from the numbers that
// FFmpeg gets for the video, with the same font files, so both look the same.
import type { DrawnSlideView, SlideView } from '../script-types.ts';
import { makeElement } from './make-element.ts';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

// The name each font file has on this page, by its address. A font is loaded once.
const fontNames = new Map<string, string>();

function fontName(url: string): string {
  const known = fontNames.get(url);
  if (known !== undefined) {
    return known;
  }
  const name = `slide-font-${fontNames.size + 1}`;
  fontNames.set(url, name);
  // The browser fetches the file when a text first uses the name.
  document.fonts.add(new FontFace(name, `url(${url})`));
  return name;
}

function makeShape(name: string, attributes: Record<string, string | number>): SVGElement {
  const shape = document.createElementNS(SVG_NAMESPACE, name);
  for (const [attribute, value] of Object.entries(attributes)) {
    shape.setAttribute(attribute, String(value));
  }
  return shape;
}

function drawSlide(slide: DrawnSlideView, description: string): SVGElement {
  const { width, height } = slide;
  const picture = makeShape('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': description });
  picture.append(makeShape('rect', { x: 0, y: 0, width, height, fill: slide.backgroundColor }));
  for (const { color, ...box } of slide.boxes) {
    picture.append(makeShape('rect', { ...box, fill: color }));
  }
  for (const line of slide.texts) {
    const anchor = line.align === 'center' ? 'middle' : 'start';
    const place = { x: line.x, y: line.baselineY, 'text-anchor': anchor };
    const text = makeShape('text', { ...place, fill: line.color, 'font-size': line.fontSizePx, 'font-family': fontName(line.fontUrl) });
    text.textContent = line.text;
    picture.append(text);
  }
  for (const { url, ...box } of slide.logo === null ? slide.pictures : [...slide.pictures, slide.logo]) {
    picture.append(makeShape('image', { ...box, href: url, preserveAspectRatio: 'none' }));
  }
  return picture;
}

export function makeSlidePicture(slide: SlideView, sceneNumber: number, slideText: string): HTMLElement {
  const frame = makeElement('div', 'slide');
  const description = `Slide of scene ${sceneNumber}${slideText === '' ? '' : `: ${slideText}`}`;
  switch (slide.kind) {
    case 'picture': {
      const picture = makeElement('img');
      picture.alt = description;
      picture.loading = 'lazy';
      picture.addEventListener('error', () => frame.replaceChildren(makeElement('p', 'warning', 'The picture of this slide could not be loaded.')));
      picture.src = slide.url;
      frame.append(picture);
      break;
    }
    case 'drawing':
      frame.append(drawSlide(slide.drawing, description));
      break;
    case 'none':
      frame.append(makeElement('p', 'warning', slide.reason));
      break;
  }
  return frame;
}
