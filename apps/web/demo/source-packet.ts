import { z } from 'zod';

const role = z.enum(['viewer', 'editor']);
const response = z.union([
  z.object({ status: z.literal(200), body: z.object({ allowed: z.literal(true), control: z.string() }) }),
  z.object({ status: z.literal(403), body: z.object({ allowed: z.literal(false), reason: z.string() }) }),
]);
const outcome = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('observed'), response }),
  z.object({ kind: z.literal('failed'), reason: z.literal('tool_error') }),
]);

// Only the registered settings fixture's observation vocabulary may enter a prepared request.
export const sourcePacket = z.object({
  run: z.object({ id: z.string(), role }).nullable(),
  observations: z.array(z.object({
    probeId: z.string(), runId: z.string(), at: z.string(),
    environment: z.object({ app: z.literal('controlled-settings-app@1'), actorRole: role }),
    action: z.literal('open_workspace_settings'), outcome: outcome.optional(),
  })),
}).refine(packet => packet.observations.every(attempt =>
  attempt.runId === packet.run?.id && attempt.environment.actorRole === packet.run.role
));
