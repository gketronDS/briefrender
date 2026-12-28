// Raised and lowered signs in HTML, such as '10<sup>6</sup>'. Without a mark, 10 to the power of 6
// would be read as 106.
import { asIndex } from './math-text.ts';

// The inside may hold tags for the look of the text, and no others. Its length is limited, so that
// a hostile text of many opening tags is still read quickly.
const LOOK_TAG = '</?(?:b|i|u|a|em|strong|span|font|small)\\b[^<>]{0,200}>';
const RAISED = new RegExp(`<(sup|sub)\\b[^<>]{0,200}>((?:[^<>]|${LOOK_TAG}){0,200})</\\1\\s{0,5}>(?=([\\p{L}\\d])?)`, 'giu');
const LOOK_TAGS = new RegExp(LOOK_TAG, 'giu');

export function withRaisedSigns(html: string): string {
  return html.replace(RAISED, (_match, tag: string, inner: string, next: string | undefined) => {
    const index = asIndex(inner.replace(LOOK_TAGS, ''));
    const mark = tag.toLowerCase() === 'sup' ? '^' : '_';
    return index === '' ? '' : `${mark}${index}${next === undefined ? '' : ' '}`;
  });
}
