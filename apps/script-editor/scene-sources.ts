// What a scene's narration cites: the pieces of evidence, by slide element, and for a brief the
// facts behind each element with their sources.
import type { Fact, FactSource } from '../../packages/contracts/src/brief.ts';
import type { Deck, VisualElement } from '../../packages/contracts/src/deck.ts';
import { FactListSchema, readDeckFacts } from '../../packages/contracts/src/drawn-deck.ts';
import { printableSentence, quoted } from '../../packages/contracts/src/printable-text.ts';
import type { Scene } from '../../packages/contracts/src/video-plan.ts';
import { elementEvidence, findDeckElement } from '../orchestrator/director/deck-evidence.ts';
import type { FactView, SourceLine, SourcesView, SourceView } from './script-types.ts';

// More than a narration of this length could use; a hostile plan could list thousands.
const MAX_CITATIONS_SHOWN = 100;

const WEB_ADDRESS = /^https?:\/\/[^\s/\\]\S*$/i;

// The address to link to, or null. Only plain http(s): never `javascript:` or `file:`, and
// nothing with characters that would show another address than the one it opens.
export function webAddress(text: string): string | null {
  const isShownAsItIs = printableSentence(text) === text;
  if (!isShownAsItIs || !WEB_ADDRESS.test(text) || !URL.canParse(text)) {
    return null;
  }
  const url = new URL(text);
  // 'https://bank.example@other.example' opens other.example.
  const hasUserName = url.username !== '' || url.password !== '';
  return hasUserName ? null : url.href;
}

function sourceLine(label: string, text: string): SourceLine {
  return { label, text: printableSentence(text), href: webAddress(text) };
}

function optionalLine(label: string, text: string | undefined): SourceLine[] {
  return text === undefined ? [] : [sourceLine(label, text)];
}

export function describeFactSource(source: FactSource): SourceLine[] {
  switch (source.kind) {
    case 'git_commit':
      return [sourceLine('Commit', source.sha), ...optionalLine('Summary', source.summary)];
    case 'pull_request':
      return [sourceLine('Pull request', `#${source.number}, ${source.state}`), ...optionalLine('Title', source.title), sourceLine('Commit', source.head_sha)];
    case 'test_run':
      return [sourceLine('Test run', source.command), sourceLine('Result', `${source.passed} passed, ${source.failed} failed`), sourceLine('Commit', source.commit)];
    case 'file': {
      const lines = source.lines === undefined ? '' : `, lines ${source.lines[0]} to ${source.lines[1]}`;
      return [sourceLine('File', `${source.path}${lines}`), ...optionalLine('Commit', source.commit)];
    }
    case 'document':
      return [sourceLine('Document', source.name), ...optionalLine('Where', source.locator)];
    case 'statement':
      return [sourceLine('Said by', source.by)];
    case 'delivery_count': {
      const states = source.states.map((state) => state.replaceAll('_', ' ')).join(', ');
      return [sourceLine('Counted in', `the record of ${source.repository}, collected ${source.collected_at}`), sourceLine('Pull requests', `${source.pull_requests.length}: ${states}`)];
    }
  }
}

function factView(fact: Fact): FactView {
  return {
    statement: printableSentence(fact.statement),
    value: fact.value === undefined ? null : printableSentence(String(fact.value)),
    sourceLines: describeFactSource(fact.source),
  };
}

// The facts behind each element that cites some, by element id.
function factsByElement(deck: Deck): Map<string, FactView[]> {
  const parsed = FactListSchema.safeParse(deck.source.facts ?? []);
  const facts = new Map((parsed.success ? parsed.data : []).map((fact) => [fact.id, fact]));
  const views = new Map<string, FactView[]>();
  for (const [elementId, factIds] of readDeckFacts(deck).factIdsByElementId) {
    const cited = factIds.flatMap((factId) => facts.get(factId) ?? []);
    views.set(elementId, cited.map(factView));
  }
  return views;
}

// Which element of the scene each evidence id belongs to, and the evidence's words.
async function evidenceOfScene(scene: Scene, deck: Deck): Promise<Map<string, { element: VisualElement; text: string }>> {
  const known = new Map<string, { element: VisualElement; text: string }>();
  for (const elementId of scene.element_ids) {
    const element = findDeckElement(deck, elementId);
    const spans = element === undefined ? [] : await elementEvidence(deck, element);
    for (const span of spans) {
      known.set(span.id, { element: element as VisualElement, text: span.text });
    }
  }
  return known;
}

// Gives a function, so that the deck's facts are read once for all scenes.
export function sourceReader(deck: Deck): (scene: Scene) => Promise<SourcesView> {
  const facts = factsByElement(deck);
  return async (scene) => {
    const known = await evidenceOfScene(scene, deck);
    const cited = new Map<string, SourceView>();
    const problems: string[] = [];
    const references = [...new Set(scene.narration.evidence_refs)];
    for (const reference of references.slice(0, MAX_CITATIONS_SHOWN)) {
      const found = known.get(reference);
      if (found === undefined) {
        problems.push(`The citation ${quoted(reference)} leads to nothing on the elements this scene features.`);
        continue;
      }
      const { element, text } = found;
      const source = cited.get(element.id) ?? { kind: printableSentence(element.role ?? element.kind), evidence: [], facts: facts.get(element.id) ?? [] };
      // Code on a slide has several lines; here it is one quotation.
      source.evidence.push(printableSentence(text.replace(/\s+/g, ' ')));
      cited.set(element.id, source);
    }
    if (references.length > MAX_CITATIONS_SHOWN) {
      problems.push(`${references.length - MAX_CITATIONS_SHOWN} more citations are not shown.`);
    }
    return { cited: [...cited.values()], problems };
  };
}
