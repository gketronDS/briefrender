// Every version of every prompt that was ever released, oldest first. Only add lines at the
// end and never change an old one: it proves which words a version had. The words themselves
// are in the git history. A test (testing/prompt-record.test.ts) compares this with today's
// prompts and prints the line to add. How to change a prompt: docs/changing-a-prompt.md.
export interface ReleasedPrompt {
  id: string;
  version: string;
  // SHA-256 of the template text. Narration's covers the retry suffix too.
  sha256: string;
}

export const RELEASED_PROMPTS: readonly ReleasedPrompt[] = [
  { id: 'annotate.chart_oneliner', version: '1', sha256: 'e1a9f90fc3976c71a62e139f5a58a3e41622b64286a10c773f6aa187afe2a989' },
  { id: 'annotate.table_summary', version: '1', sha256: 'd8d01df637922695cad26367aa29b6fcc861d5ce298a44350ae79b84a1d21c2f' },
  { id: 'plan.outline', version: '1.0.0', sha256: '81c4e0353b6e62552401b52cd2661a2650457eb32a4e48b00854489c32aeda39' },
  { id: 'plan.narration', version: '1.0.0', sha256: 'cd58f21f08cbf6baaddc64efc923702003088309911c3121c2bb78c9a26ee5f8' },
];
