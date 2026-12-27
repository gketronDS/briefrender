// What a paid voice run would send and what it can cost at most, with the digest that approves
// exactly that.
import { createHash } from 'node:crypto';
import { SPEECH_PRICES, speechCostUsd } from './prices.ts';
import type { SpeechModel } from './prices.ts';
import { speechHttpRequest } from './client.ts';
import type { SceneToSend } from './survey.ts';

const PREVIEW_FORMAT = 'briefrender-voice-preview/2';

export interface VoicePreview {
  voice: string;
  model: string;
  usdPer1000Characters: number;
  scenes: { sceneId: string; characters: number }[];
  requests: number;
  characters: number;
  maxCostUsd: number;
  // 64 hex characters; a paid run must be confirmed with it.
  digest: string;
}

export interface VoiceChoice {
  planId: string;
  voice: string;
  model: string;
  price: SpeechModel;
  // Of everything earlier paid runs of this folder recorded.
  costRecordDigest: string;
}

export function previewSpeech(choice: VoiceChoice, toSend: SceneToSend[]): VoicePreview {
  const characters = toSend.reduce((sum, scene) => sum + scene.characters, 0);
  const maxCostUsd = speechCostUsd(characters, choice.price);
  // Everything that changes what is sent or its price: the whole of each HTTP request but the
  // key, which scene it is for, and the price. Any change gives another digest. So does the cost
  // record, which a paid run changes before it sends anything: no approval can be used twice.
  const approvedContent = {
    format: PREVIEW_FORMAT,
    plan_id: choice.planId,
    cost_record_sha256: choice.costRecordDigest,
    requests: toSend.map((scene) => ({
      scene_id: scene.scene.id,
      characters: scene.characters,
      ...speechHttpRequest({ voice: choice.voice, model: choice.model, text: scene.text }),
    })),
    usd_per_1000_characters: choice.price.usdPer1000Characters,
    prices_read_on: SPEECH_PRICES.readOn,
    max_characters: characters,
    max_cost_usd: maxCostUsd,
  };
  return {
    voice: choice.voice,
    model: choice.model,
    usdPer1000Characters: choice.price.usdPer1000Characters,
    scenes: toSend.map((scene) => ({ sceneId: scene.scene.id, characters: scene.characters })),
    requests: toSend.length,
    characters,
    maxCostUsd,
    digest: createHash('sha256').update(JSON.stringify(approvedContent)).digest('hex'),
  };
}
