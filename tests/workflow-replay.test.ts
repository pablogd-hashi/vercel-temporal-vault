// Determinism: replay recorded Event Histories against the current Workflow code.
// A replay failure means a code change would break in-flight executions (needs versioning).
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { Worker } from '@temporalio/worker';
import { historyFromJSON } from '@temporalio/common/lib/proto-utils';

process.env.OAUTH_TOKEN_URL ??= 'http://unused.invalid/token';
process.env.WORKER_CLIENT_SECRET ??= 'unused';
const { workflowsPath, bundlerOptions, plugins } = await import('../services/worker/src/worker.ts');

const dirs = ['docs/experiments'];
const histories = dirs.flatMap((d) => existsSync(d) ? readdirSync(d, { recursive: true }) as string[] : [])
  .filter((f) => f.endsWith('history.json') || /history-.*\.json$/.test(f)).map((f) => `docs/experiments/${f}`);

describe('workflow replay', () => {
  it('has at least one recorded history to replay', () => { expect(histories.length).toBeGreaterThan(0); });
  for (const file of histories) {
    it(`replays ${file} deterministically`, async () => {
      const json = JSON.parse(readFileSync(file, 'utf8'));
      const history = historyFromJSON(json);
      // The Workflow checks approval grants against workflowInfo(), so replay must use the original
      // Workflow ID, which the server records in the start event.
      const workflowId = json.events[0].workflowExecutionStartedEventAttributes.workflowId;
      expect(workflowId).toBeTruthy();
      await expect(Worker.runReplayHistory({ workflowsPath, bundlerOptions, plugins: plugins() } as any, history, workflowId)).resolves.toBeUndefined();
    }, 120_000);
  }
});
