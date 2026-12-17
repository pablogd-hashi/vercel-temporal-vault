// Temporal client for the Web tier. Web can start Workflows, query them and send Signals. It holds no
// database, Vault or MCP credential.
import 'server-only';
import { Client, Connection } from '@temporalio/client';
import { config } from './config';

let client: Promise<Client> | undefined;
export function temporal(): Promise<Client> {
  client ??= Connection.connect({ address: config.temporalAddress }).then((connection) => new Client({ connection, namespace: config.temporalNamespace }));
  return client;
}
