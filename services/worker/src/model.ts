// Model provider selection (ADR 0008). The mock is deterministic and makes no network calls.
import { customProvider, type Provider } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { config } from './config.ts';

const usage = { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } };
let seq = 0;

/** Scripted agent: inspect, diagnose, propose, then answer. Decides from the prompt only (stateless across Activities). */
function scripted(options: any) {
  const called = new Set<string>();
  for (const m of options.prompt as any[]) if (m.role === 'assistant') for (const p of m.content) if (p.type === 'tool-call') called.add(p.toolName);
  const toolCall = (toolName: string, input: unknown) => ({ content: [{ type: 'tool-call', toolCallId: `mock-${++seq}`, toolName, input: JSON.stringify(input) }], finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage, warnings: [] });
  const text = (t: string) => ({ content: [{ type: 'text', text: t }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] });

  if (options.responseFormat?.type === 'json') {
    return text(JSON.stringify({
      summary: 'The order history query for a single customer scans the whole orders table because no index covers customer_id and created_at.',
      root_cause: 'Missing composite index on orders(customer_id, created_at).',
      evidence: ['Plan shows a parallel sequential scan on orders followed by a sort.', 'orders has about two million rows and only a primary key index.'],
      query_id: 'orders_by_customer', customer_id: 4242,
      proposed_operation: { type: 'create_index', table: 'orders', columns: ['customer_id', 'created_at'] },
      expected_improvement: 'Index scan returning 20 rows in well under a millisecond.',
      risk: 'Plain CREATE INDEX blocks writes to orders while it builds (about one to two seconds on this dataset).',
    }));
  }
  if (!options.tools?.length) return text('Mock report: the missing index was created after approval and the query now uses it. See the structured results for measured timings.');
  if (!called.has('inspect_database')) return toolCall('inspect_database', {});
  if (!called.has('diagnose_query')) return toolCall('diagnose_query', { query_id: 'orders_by_customer', customer_id: 4242, runs: 3 });
  if (!called.has('propose_remediation')) return toolCall('propose_remediation', { operation: { type: 'create_index', table: 'orders', columns: ['customer_id', 'created_at'] }, rationale: 'Supports the filter and the sort.' });
  return text('Investigation complete: missing index on orders(customer_id, created_at).');
}

export function buildProvider(): Provider {
  const mock = new MockLanguageModelV4({ provider: 'dal-mock', modelId: 'scripted-agent', doGenerate: async (o: any) => scripted(o) as any });
  if (config.modelProvider === 'mock') return customProvider({ languageModels: { agent: mock, 'scripted-agent': mock } }) as Provider;
  throw new Error(`MODEL_PROVIDER=${config.modelProvider} is not enabled yet: a real model needs Pablo's provider choice and key (ADR 0008)`);
}
