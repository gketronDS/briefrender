// Why a brief, a brand or an output place is refused by the `brief` command: a typed code and one
// plain sentence each, in the same form as the brief's own issues.
import type { BriefIssue } from '../../../../packages/contracts/src/brief.ts';

export type DeckIssueCode =
  | 'brand_unreadable'
  | 'invalid_brand'
  | 'low_contrast'
  | 'unsupported_font'
  | 'unsafe_logo_path'
  | 'logo_unreadable'
  | 'logo_not_png'
  | 'picture_unusable'
  | 'text_does_not_fit'
  | 'characters_not_drawable'
  | 'element_not_drawable';

export interface DeckIssue {
  code: DeckIssueCode;
  message: string;
}

// What the `brief` command prints: problems from any of its steps.
export type AnyDeckIssue = BriefIssue | DeckIssue;
