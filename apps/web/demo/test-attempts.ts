// Shared test data: one observed attempt against the controlled settings app, using the
// same responses apps/settings-demo/server.ts returns for each role.
import type { FixtureRole, Observation, SettingsResponse } from './contracts.ts';

type SettingsReply = { status: number; body: SettingsResponse };

export function attempt(role: FixtureRole, run: number): Observation {
  const viewerResponse: SettingsReply = {
    status: 403,
    body: { allowed: false, reason: 'Viewers cannot open workspace settings.' },
  };
  const editorResponse: SettingsReply = {
    status: 200,
    body: { allowed: true, control: 'Workspace name can be edited.' },
  };
  const response = role === 'viewer' ? viewerResponse : editorResponse;
  return {
    probeId: `run-${run}/obs-1`,
    runId: `run-${run}`,
    at: '2026-12-15T00:00:00.000Z',
    environment: { app: 'controlled-settings-app@1', actorRole: role },
    action: 'open_workspace_settings',
    outcome: { kind: 'observed', response },
  };
}
