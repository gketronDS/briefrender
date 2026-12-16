// The text of a DrawingML text body (`p:txBody`, `c:rich`, `a:txBody`) as
// python-pptx's `TextFrame.text` gives it (ppx:text/text.py:153-170, 593-611,
// ppx:oxml/text.py:442-455).
import type { Element } from '@xmldom/xmldom';
import { NS, allChildElements, childElements, firstChildElement, lxmlText } from './xml.ts';

// A soft line break (`a:br`) reads as a vertical tab, as in PowerPoint's
// clipboard text; paragraphs are separated by a line feed.
const LINE_BREAK_TEXT = '\v';
const PARAGRAPH_SEPARATOR = '\n';

export function textFrameText(txBody: Element | null): string {
  if (txBody === null) {
    return '';
  }
  const paragraphs = childElements(txBody, NS.a, 'p');
  return paragraphs.map(paragraphText).join(PARAGRAPH_SEPARATOR);
}

// Runs (`a:r`) and fields (`a:fld`, such as a slide number) give the text of
// their `a:t`; anything else in the paragraph (`a:pPr`, `a:endParaRPr`) gives
// nothing. `_xHHHH_` escapes are not decoded: python-pptx returns them as
// written.
function paragraphText(paragraph: Element): string {
  const pieces: string[] = [];
  for (const child of allChildElements(paragraph)) {
    if (child.namespaceURI !== NS.a) {
      continue;
    }
    if (child.localName === 'r' || child.localName === 'fld') {
      pieces.push(textOfFirstT(child));
    } else if (child.localName === 'br') {
      pieces.push(LINE_BREAK_TEXT);
    }
  }
  return pieces.join('');
}

// An empty `<a:t/>` reads as ''. A run with no `a:t` at all is schema-invalid;
// it reads as '' here, where python-pptx would raise.
function textOfFirstT(runOrField: Element): string {
  const t = firstChildElement(runOrField, NS.a, 't');
  if (t === null) {
    return '';
  }
  return lxmlText(t) ?? '';
}
