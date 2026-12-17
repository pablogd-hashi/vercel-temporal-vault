// Temporal Worker. Runs independently of the Web frontend; holds model and MCP client credentials only.
import { NativeConnection, Worker } from '@temporalio/worker';
import { AiSdkPlugin } from '@temporalio/vercel-ai-sdk';
import { createMCPClient } from '@ai-sdk/mcp';
import { fileURLToPath } from 'node:url';
import { activities } from './activities.ts';
import { authorisedFetch, servers } from './mcp.ts';
import { buildProvider } from './model.ts';
import { config } from './config.ts';
import { log } from './log.ts';
import { payloadCodecsFromEnv, CODEC_IDENTITIES, failureConverterPath } from '@dal/security/codec';

// MCP factory for the agent loop. clientArgs (in Event History) carry only the Workflow ID; the token
// is attached per request by authorisedFetch, so a reused connection never presents an expired token.
const inspectFactory = async (_args: unknown) => createMCPClient({ transport: { type: 'http', url: servers.inspect.url, fetch: authorisedFetch(servers.inspect) as any, redirect: 'error' } });

export const workflowsPath = fileURLToPath(new URL('../../../packages/workflows/src/index.ts', import.meta.url));
export const bundlerOptions = {
  // `ai` pulls in a dynamic import (@vercel/oidc via the gateway provider). Inline it so the
  // Workflow bundle is a single chunk; the sandbox cannot load extra chunks.
  webpackConfigHook: (c: any) => { c.module = { ...c.module, parser: { ...(c.module?.parser ?? {}), javascript: { ...(c.module?.parser?.javascript ?? {}), dynamicImportMode: 'eager' } } }; return c; },
};
export const plugins = () => [new AiSdkPlugin({ modelProvider: buildProvider() as any, mcpClientFactories: { inspect: inspectFactory } })];

async function main() {
  const connection = await NativeConnection.connect({ address: config.temporalAddress });
  const payloadCodecs = payloadCodecsFromEnv(process.env, CODEC_IDENTITIES.worker);
  const worker = await Worker.create({
    connection, namespace: config.namespace, taskQueue: config.taskQueue,
    workflowsPath, activities, bundlerOptions, plugins: plugins(),
    // Phase 6: payloads are encrypted by Vault Transit before they reach the Temporal server.
    dataConverter: { payloadCodecs, ...(payloadCodecs.length ? { failureConverterPath } : {}) },
  });
  log.info({ event: 'worker.started', taskQueue: config.taskQueue, modelProvider: config.modelProvider, payloadCodec: payloadCodecs.length ? 'vault-transit' : 'none' }, 'worker started');
  await worker.run();
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()!)) main().catch((e) => { log.error({ event: 'worker.failed', err: String(e?.message ?? e).slice(0, 500) }, 'worker failed'); process.exit(1); });
