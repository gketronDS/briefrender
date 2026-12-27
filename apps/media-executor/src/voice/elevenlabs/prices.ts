// The only place ElevenLabs prices are written down. A model that is not listed cannot be used:
// the preview could not say what it costs at most.

// The service also reads other models. These are the ones whose price and limit were looked up.
export interface SpeechModel {
  usdPer1000Characters: number;
  // The most one request may hold, as documented.
  maxCharacters: number;
}

export const SPEECH_PRICES = {
  source: 'elevenlabs.io/pricing/api, before tax',
  readOn: '2026-12-26',
  models: {
    eleven_multilingual_v2: { usdPer1000Characters: 0.08, maxCharacters: 10_000 },
    eleven_v3: { usdPer1000Characters: 0.08, maxCharacters: 5_000 },
    eleven_flash_v2_5: { usdPer1000Characters: 0.04, maxCharacters: 40_000 },
  } as Readonly<Record<string, SpeechModel>>,
};

export const DEFAULT_SPEECH_MODEL = 'eleven_multilingual_v2';

export function speechModel(model: string): SpeechModel | null {
  // `Object.hasOwn` so that a name like "constructor" is not found on the prototype.
  return Object.hasOwn(SPEECH_PRICES.models, model) ? (SPEECH_PRICES.models[model] ?? null) : null;
}

// JavaScript counts some characters, such as an emoji, as two. The service may count them as
// one, so this is never too low.
export function billedCharacters(text: string): number {
  return text.length;
}

export function speechCostUsd(characters: number, model: SpeechModel): number {
  return (characters * model.usdPer1000Characters) / 1000;
}
