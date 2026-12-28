// What is recorded about a paid voice run: which model, how many characters each request had, what
// became of it and what it costs at the listed price. Each field is named here and copied one by
// one, so nothing else can reach the trace: no spoken text, scene, file, voice or error message.
import { createObservationAttributes } from '@langfuse/tracing';

export interface VoiceRequestFacts {
  // Uncertain: it may have been billed, but no audio was saved.
  outcome: 'saved' | 'refused' | 'uncertain';
  characters: number;
  // What the service said the request cost, in a unit it does not name; null when it said nothing.
  reportedCharacterCost: number | null;
  sentAt: Date;
  endedAt: Date;
}

export interface VoiceRunFacts {
  outcome: 'ok' | 'failed' | 'interrupted';
  // An id from the price list.
  model: string;
  usdPer1000Characters: number;
  approvedRequests: number;
  startedAt: Date;
  endedAt: Date;
  // Only what was sent.
  requests: readonly VoiceRequestFacts[];
}

type ObservationAttributes = ReturnType<typeof createObservationAttributes>;

function listedPriceUsd(characters: number, run: VoiceRunFacts): number {
  return (characters * run.usdPer1000Characters) / 1000;
}

function requestsWith(run: VoiceRunFacts, outcome: VoiceRequestFacts['outcome']): VoiceRequestFacts[] {
  return run.requests.filter((request) => request.outcome === outcome);
}

function charactersOf(requests: readonly VoiceRequestFacts[]): number {
  return requests.reduce((sum, request) => sum + request.characters, 0);
}

// The run as a whole. It has no cost of its own: Langfuse adds up those of the requests.
export function voiceRunAttributes(run: VoiceRunFacts): ObservationAttributes {
  const uncertain = requestsWith(run, 'uncertain');
  const metadata = {
    outcome: run.outcome,
    model: run.model,
    usd_per_1000_characters: run.usdPer1000Characters,
    requests_approved: run.approvedRequests,
    requests_sent: run.requests.length,
    requests_saved: requestsWith(run, 'saved').length,
    requests_refused: requestsWith(run, 'refused').length,
    requests_uncertain: uncertain.length,
    characters_sent: charactersOf(run.requests),
    possible_further_cost_usd: listedPriceUsd(charactersOf(uncertain), run),
  };
  return createObservationAttributes('span', { metadata, level: run.outcome === 'ok' ? undefined : 'WARNING' });
}

// Langfuse counts a cost only on observations of type generation or embedding.
export function voiceRequestAttributes(run: VoiceRunFacts, request: VoiceRequestFacts): ObservationAttributes {
  const listedPrice = listedPriceUsd(request.characters, run);
  const metadata = {
    outcome: request.outcome,
    characters: request.characters,
    ...(request.reportedCharacterCost === null ? {} : { reported_character_cost: request.reportedCharacterCost }),
    ...(request.outcome === 'uncertain' ? { possible_further_cost_usd: listedPrice } : {}),
  };
  const common = { model: run.model, metadata };
  switch (request.outcome) {
    case 'saved':
      return createObservationAttributes('generation', { ...common, usageDetails: { characters: request.characters }, costDetails: { total: listedPrice } });
    case 'refused':
      return createObservationAttributes('generation', { ...common, costDetails: { total: 0 }, level: 'ERROR', statusMessage: 'refused' });
    case 'uncertain':
      // No cost and no usage, because neither is known. A cost of 0 would say that it was free.
      return createObservationAttributes('generation', { ...common, level: 'WARNING', statusMessage: 'uncertain' });
  }
}
