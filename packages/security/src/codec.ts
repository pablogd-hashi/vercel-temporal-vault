// Temporal payload codec backed by Vault Transit (Phase 6, ADR 0009).
// Every payload that leaves a process for the Temporal server (Workflow inputs and results, Activity
// inputs and results, Signals, Queries, memos) is encrypted by Vault with the key `dal-payloads`.
// The encryption key never leaves Vault. The caller holds only a short-lived Vault token, obtained
// with its own workload JWT and limited by policy to encrypt and decrypt with that one key.
import type { Payload, PayloadCodec } from '@temporalio/common';
import { ClientCredentialsSource } from './oauth.ts';

export const ENCRYPTED_ENCODING = 'binary/encrypted';
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

export interface TransitCodecConfig {
  vaultAddr: string;
  /** Vault JWT auth role, bound to this caller's Keycloak client. */
  vaultRole: string;
  keyName: string;
  /** Client credentials for a token with audience `vault`. A separate client from any MCP-facing one. */
  jwt: ClientCredentialsSource;
}

class TransitSession {
  private token?: { value: string; exp: number };
  private pending?: Promise<string>;
  constructor(private readonly cfg: TransitCodecConfig) {}

  private async login(): Promise<string> {
    const jwt = await this.cfg.jwt.token();
    const r = await fetch(`${this.cfg.vaultAddr}/v1/auth/jwt/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: this.cfg.vaultRole, jwt }) });
    if (!r.ok) throw new Error(`codec: vault login failed (${r.status})`);
    const j = (await r.json()) as any;
    // Renew well before expiry; the token is kept in memory only.
    this.token = { value: j.auth.client_token, exp: Date.now() + Math.max(10, j.auth.lease_duration - 30) * 1000 };
    return this.token.value;
  }

  async vaultToken(): Promise<string> {
    if (this.token && this.token.exp > Date.now()) return this.token.value;
    this.pending ??= this.login().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  async call(op: 'encrypt' | 'decrypt', batch: object[]): Promise<any[]> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(`${this.cfg.vaultAddr}/v1/transit/${op}/${this.cfg.keyName}`, { method: 'POST',
        headers: { 'content-type': 'application/json', 'x-vault-token': await this.vaultToken() }, body: JSON.stringify({ batch_input: batch }) });
      if (res.status === 403 && attempt === 0) { this.token = undefined; continue; } // token revoked or expired early: log in again once
      const j = (await res.json().catch(() => ({}))) as any;
      if (!res.ok) throw new Error(`codec: vault transit ${op} failed (${res.status})`);
      const results = j.data?.batch_results ?? [];
      const bad = results.find((x: any) => x.error);
      if (bad || results.length !== batch.length) throw new Error(`codec: vault transit ${op} item failed`);
      return results;
    }
    throw new Error(`codec: vault transit ${op} denied`);
  }
}

/** Serialise a payload (metadata and data) to bytes, so encryption covers the metadata too. */
const pack = (p: Payload) => enc.encode(JSON.stringify({ m: Object.fromEntries(Object.entries(p.metadata ?? {}).map(([k, v]) => [k, b64(v as Uint8Array)])), d: b64(p.data ?? new Uint8Array()) }));
const unpack = (u: Uint8Array): Payload => { const o = JSON.parse(dec.decode(u)); return { metadata: Object.fromEntries(Object.entries(o.m).map(([k, v]) => [k, unb64(v as string)])), data: unb64(o.d) }; };

export class VaultTransitCodec implements PayloadCodec {
  private readonly session: TransitSession;
  constructor(private readonly cfg: TransitCodecConfig) { this.session = new TransitSession(cfg); }

  async encode(payloads: Payload[]): Promise<Payload[]> {
    if (payloads.length === 0) return [];
    const results = await this.session.call('encrypt', payloads.map((p) => ({ plaintext: b64(pack(p)) })));
    return results.map((r) => ({
      metadata: { encoding: enc.encode(ENCRYPTED_ENCODING), 'encryption-key-id': enc.encode(this.cfg.keyName) },
      data: enc.encode(r.ciphertext), // "vault:v<version>:<base64>"; Vault picks the key version
    }));
  }

  async decode(payloads: Payload[]): Promise<Payload[]> {
    const idx: number[] = [];
    const batch: object[] = [];
    payloads.forEach((p, i) => {
      if (p.metadata?.encoding && dec.decode(p.metadata.encoding) === ENCRYPTED_ENCODING) { idx.push(i); batch.push({ ciphertext: dec.decode(p.data!) }); }
    });
    if (batch.length === 0) return payloads; // unencrypted payloads (histories from before Phase 6) pass through
    const results = await this.session.call('decrypt', batch);
    const out = [...payloads];
    results.forEach((r, j) => { out[idx[j]] = unpack(unb64(r.plaintext)); });
    return out;
  }
}

/** Build the codec list from the environment. On by default; PAYLOAD_CODEC=none turns it off. */
export function payloadCodecsFromEnv(e: Record<string, string | undefined>, who: { clientId: string; secretVar: string; vaultRole: string },
  defaults: { tokenUrl?: string; vaultAddr?: string } = {}): PayloadCodec[] {
  const mode = e.PAYLOAD_CODEC ?? 'vault-transit';
  if (mode === 'none') return [];
  if (mode !== 'vault-transit') throw new Error(`unknown PAYLOAD_CODEC ${mode}`);
  const secret = e[who.secretVar];
  const tokenUrl = e.CODEC_TOKEN_URL ?? e.OAUTH_TOKEN_URL ?? defaults.tokenUrl;
  const vaultAddr = e.VAULT_ADDR ?? defaults.vaultAddr;
  if (!secret || !tokenUrl || !vaultAddr) throw new Error(`PAYLOAD_CODEC=vault-transit needs a token URL, VAULT_ADDR and ${who.secretVar}`);
  return [new VaultTransitCodec({ vaultAddr, vaultRole: who.vaultRole, keyName: e.PAYLOAD_KEY_NAME ?? 'dal-payloads',
    jwt: new ClientCredentialsSource({ tokenUrl, clientId: who.clientId, clientSecret: secret, scope: 'vault' }) })];
}

/** The codec identities. Each has its own Keycloak client and Vault role; neither can read database credentials. */
export const CODEC_IDENTITIES = {
  worker: { clientId: 'dbops-worker-codec', secretVar: 'KC_WORKER_CODEC_SECRET', vaultRole: 'codec-worker' },
  web: { clientId: 'web-codec', secretVar: 'KC_WEB_CODEC_SECRET', vaultRole: 'codec-web' },
} as const;

/** Absolute path of the failure converter module, for `dataConverter.failureConverterPath`. Use it
 * whenever the codec is on, so failure messages are encrypted too. */
export const failureConverterPath = new URL('./failure-converter.ts', import.meta.url).pathname;
