// Temporal client for the Web tier. Web can start Workflows, query them and send Signals. It holds no
// database or MCP credential. Its only Vault access is Transit with the payload key (Phase 6).
import 'server-only';
import { Client, Connection } from '@temporalio/client';
import type { PayloadCodec } from '@temporalio/common';
import { config } from './config';
import { payloadCodecsFromEnv, CODEC_IDENTITIES } from '@dal/security/codec';

let codecs: PayloadCodec[] | undefined;
/** Phase 6: Web encrypts what it sends (start input, Signals) and decrypts what it reads, as codec-web. */
export function webCodecs(): PayloadCodec[] {
  codecs ??= payloadCodecsFromEnv(process.env, CODEC_IDENTITIES.web, { tokenUrl: `${config.issuer}/protocol/openid-connect/token`, vaultAddr: `http://127.0.0.1:${process.env.VAULT_HOST_PORT ?? 28200}` });
  return codecs;
}

let client: Promise<Client> | undefined;
export function temporal(): Promise<Client> {
  client ??= Connection.connect({ address: config.temporalAddress }).then((connection) => new Client({ connection, namespace: config.temporalNamespace,
    dataConverter: { payloadCodecs: webCodecs() } }));
  return client;
}
