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
  { id: 'story.select', version: '1', sha256: '370de3c4309587a49a8b999eb0d9c413c88ac5bdf17ddb350171cf7b1e900fae' },
  { id: 'story.propose', version: '1', sha256: 'b36b3ea37bc03497b9406409444acdb107228b80db65099e2df634055bf1bdac' },
  { id: 'story.check', version: '1', sha256: '4b3b71b70f98dea8c4ab89c32bfb52fd9b3ac691d6608e3b5cd5a5ca7aaea3fb' },
  // With words for the viewer, sent only when the deck names one.
  { id: 'plan.outline', version: '1.1.0', sha256: '30cf9801ce71522eeed95e2e168f284a1290ee129ca01ac884b2b55f776621cf' },
  { id: 'plan.narration', version: '1.1.0', sha256: 'c8c26104c606f9dcf1137392436ccd716d41486c2b3f9d4855ded6d4b3934ad4' },
];
