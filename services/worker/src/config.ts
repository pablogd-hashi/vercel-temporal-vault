const req = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`missing env ${k}`); return v; };
export const config = {
  temporalAddress: process.env.TEMPORAL_ADDRESS ?? 'temporal:7233',
  namespace: process.env.TEMPORAL_NAMESPACE ?? 'default',
  taskQueue: process.env.TASK_QUEUE ?? 'dbops',
  tokenUrl: req('OAUTH_TOKEN_URL'),
  clientId: process.env.WORKER_CLIENT_ID ?? 'dbops-worker',
  clientSecret: req('WORKER_CLIENT_SECRET'),
  inspect: { url: process.env.MCP_INSPECT_URL ?? 'http://mcp-inspect:3001/mcp', resource: process.env.MCP_INSPECT_RESOURCE ?? 'http://mcp-inspect:3001/mcp', scope: 'mcp:inspect' },
  remediate: { url: process.env.MCP_REMEDIATE_URL ?? 'http://mcp-remediate:3002/mcp', resource: process.env.MCP_REMEDIATE_RESOURCE ?? 'http://mcp-remediate:3002/mcp', scope: 'mcp:remediate' },
  modelProvider: (process.env.MODEL_PROVIDER ?? 'mock') as 'mock' | 'ollama' | 'gateway' | 'anthropic' | 'openai',
  ollamaBaseUrl: process.env.OLLAMA_BASE_URL ?? 'http://host.docker.internal:11434/v1',
  modelId: process.env.MODEL_ID ?? '',
  faultsEnabled: process.env.LAB_FAULTS_ENABLED === 'true',
  faultDir: process.env.LAB_FAULT_DIR ?? '/faults',
};
