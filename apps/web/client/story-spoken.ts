// The card "The spoken words": who wrote them, what it costs to have a model write them for the
// viewer, and the approval of that price.
import { findElement } from '../../script-editor/page/make-element.ts';
import type { StoryPage, WordsPrice } from '../server/story-types.ts';
import { askPriceOfWords, writeWords } from './story-calls.ts';
import { askFirst, stopAsking } from './story-question.ts';
import { canHaveNewWords, spokenWordsLine } from './story-words.ts';

const askButton = findElement('ask-words-price', HTMLButtonElement);
const offer = findElement('words-offer', HTMLElement);
const question = findElement('words-question', HTMLElement);
const actions = findElement('words-actions', HTMLElement);
const approveButton = findElement('approve-words', HTMLButtonElement);

// What only this tab knows.
let price: WordsPrice | null = null;

function showSentence(id: string, sentence: string | null): void {
  const place = findElement(id, HTMLElement);
  place.textContent = sentence ?? '';
  place.hidden = sentence === null;
}

export function forgetWordsPrice(): void {
  price = null;
  stopAsking(question, actions);
}

export function showSpokenWords({ files, noPaidReason }: StoryPage): void {
  const words = files?.words ?? null;
  if (words === null) {
    return;
  }
  const canPay = noPaidReason === null;
  showSentence('words-state', spokenWordsLine(words));
  askButton.hidden = price !== null || !canHaveNewWords(words);
  askButton.textContent = words.areCopied ? 'See what better words cost' : 'See what the first words cost';
  offer.hidden = price === null;
  if (price === null) {
    return;
  }
  showSentence('words-at-most', `at most ${price.atMost}`);
  showSentence('words-expected', `Expected: about ${price.expected}. The run stops before it can cost more than ${price.atMost}.`);
  const sent = words.viewer === null ? 'the text on your slides and your speaker notes' : 'the text on your slides, your speaker notes and your two answers';
  showSentence('words-sent', `${canPay ? 'What is sent' : 'What would be sent'}: ${sent}, to Anthropic. Pictures are not sent.`);
  showSentence('words-audio', files?.hasVoice ? 'The audio of this video will not fit new words. It has to be made again.' : null);
  showSentence('words-tracking', canPay ? price.tracking : null);
  showSentence('words-no-paid', noPaidReason);
  approveButton.hidden = !canPay;
  approveButton.textContent = `Approve up to ${price.atMost} and write`;
}

// What the page itself does: only one request at a time, and showing how things stand after it.
export interface SpokenWordsPage {
  alone(work: () => Promise<void>): Promise<void>;
  show(): void;
  say(sentence: string): void;
  refresh(): Promise<unknown>;
  showAfterRefusal(refusal: Extract<Awaited<ReturnType<typeof writeWords>>, { ok: false }>): Promise<void>;
}

export function setUpSpokenWords(page: SpokenWordsPage): void {
  async function showNewPrice(): Promise<void> {
    const reply = await askPriceOfWords();
    if (!reply.ok) {
      return page.showAfterRefusal(reply);
    }
    forgetWordsPrice();
    price = reply.price;
    page.show();
    // Not the button that pays: a second press of Enter would approve a price that nobody has read.
    findElement('words-at-most', HTMLElement).focus();
  }

  // Only after a press on the button that names the price.
  async function start(replace: boolean): Promise<void> {
    if (price === null) {
      return;
    }
    const { turn, digest, atMost } = price;
    const reply = await writeWords({ turn, digest, replace });
    if (reply.ok) {
      forgetWordsPrice();
      await page.refresh();
    } else if (reply.reason === 'would_replace_words') {
      askFirst(question, actions, {
        sentence: reply.messages.join(' '),
        goOn: `Approve up to ${atMost} and replace them`,
        goBack: 'Keep the words there are',
        onGoOn: () => void page.alone(() => start(true)),
      });
    } else if (reply.reason === 'approval_does_not_fit') {
      await showNewPrice();
      page.say(`${reply.messages.join(' ')} This is the price now.`);
    } else {
      if (reply.reason === 'price_used') forgetWordsPrice();
      await page.showAfterRefusal(reply);
      page.show();
    }
  }

  askButton.addEventListener('click', () => void page.alone(showNewPrice));
  approveButton.addEventListener('click', () => void page.alone(() => start(false)));
  findElement('not-now', HTMLElement).addEventListener('click', () => {
    forgetWordsPrice();
    page.show();
    askButton.focus();
  });
}
