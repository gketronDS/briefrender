import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { startSettingsApp } from '../../settings-demo/server.ts';
import type { FixtureRole, ObservationPacket } from './contracts.ts';
import { attempt } from './test-attempts.ts';

// Other tests use attempt() as stand-in evidence, so it must match what the real source records.
test('shared attempts are the records the settings app really returns', async () => {
  const server = await startSettingsApp(0);
  try {
    const { port } = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    const runs: Array<{ role: FixtureRole; run: number }> = [
      { role: 'viewer', run: 1 },
      { role: 'editor', run: 2 },
    ];
    for (const { role, run } of runs) {
      await fetch(`${origin}/app/reset?role=${role}`, { method: 'POST' });
      await fetch(`${origin}/app/settings`);
      const response = await fetch(`${origin}/app/observations`);
      const packet = (await response.json()) as ObservationPacket;
      const observed = packet.observations[0];
      assert.deepEqual({ ...observed, at: '2026-12-15T00:00:00.000Z' }, attempt(role, run));
    }
  } finally {
    server.close();
  }
});
