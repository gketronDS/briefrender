import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { BatchCreateParams } from '@anthropic-ai/sdk/resources/messages/batches';
import { transformJSONSchema } from '@anthropic-ai/sdk/lib/transform-json-schema';
import { toJsonSchema } from '@langchain/core/utils/json_schema';
import { z } from 'zod';
import type { DemonstrationDecisionRequest } from './decision.ts';
import { demonstrationResultSchema } from './demonstration-result.ts';

export const decisionModel = 'claude-opus-5-5';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export async function buildBatchPreview(
  cases: Record<string, DemonstrationDecisionRequest>,
  trialsPerCase: number,
) {
  const prompt = await readFile(new URL('./demonstration-prompt.txt', import.meta.url), 'utf8');
  // Use the same conversion as ChatAnthropic.withStructuredOutput(method: jsonSchema).
  // A batch needs the wire format itself. Its result field goes to the stored-request validator.
  const envelope = z.strictObject({ result: demonstrationResultSchema });
  const schema = transformJSONSchema(toJsonSchema(envelope));
  const requests: BatchCreateParams.Request[] = [];
  const trials = [];
  const maxTokensPerTrial = 16000;
  const inputBytesPerToken = 4;
  let estimatedInputTokens = 0;

  for (const [caseName, request] of Object.entries(cases)) {
    const storedRequest = JSON.stringify(request);
    const params: BatchCreateParams.Request['params'] = {
      model: decisionModel,
      max_tokens: maxTokensPerTrial,
      system: prompt,
      messages: [{ role: 'user', content: storedRequest }],
      output_config: { effort: 'high', format: { type: 'json_schema', schema } },
    };
    const serializedParams = JSON.stringify(params);
    const paramsHash = sha256(serializedParams);
    const inputTokensPerTrial = Math.ceil(Buffer.byteLength(serializedParams) / inputBytesPerToken);
    for (let trial = 1; trial <= trialsPerCase; trial++) {
      const customId = `${caseName}-${trial}-${paramsHash.slice(0, 20)}`;
      requests.push({ custom_id: customId, params });
      trials.push({ customId, caseName, trial, requestId: request.id, paramsHash });
      estimatedInputTokens += inputTokensPerTrial;
    }
  }

  // Planning assumptions only. Include schema overhead and allow 2,000 output tokens
  // per trial; the 16,000-token limit also covers thinking. Reprice before approval.
  const estimate = {
    pricingSource: 'https://platform.claude.com/docs/en/about-claude/pricing',
    inputUsdPerMillion: 2, outputUsdPerMillion: 10,
    inputBytesPerToken, estimatedInputTokens, assumedOutputTokensPerTrial: 2000,
  };
  const inputUsd = estimatedInputTokens * estimate.inputUsdPerMillion / 1_000_000;
  const outputUsdPerToken = estimate.outputUsdPerMillion / 1_000_000;
  const outputUsd = requests.length * estimate.assumedOutputTokensPerTrial * outputUsdPerToken;
  const maxOutputUsd = requests.length * maxTokensPerTrial * outputUsdPerToken;
  return {
    promptSha256: sha256(prompt),
    estimate: { ...estimate, totalUsd: inputUsd + outputUsd, maxOutputUsd },
    trials,
    batch: { requests },
  };
}
