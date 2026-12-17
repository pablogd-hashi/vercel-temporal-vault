// OAuth 2.0 client credentials (MCP extension io.modelcontextprotocol/oauth-client-credentials).
// Tokens are cached in process memory only, until shortly before expiry.
type Cached = { token: string; iat: number; exp: number };

export interface ClientCredentialsConfig {
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  /** RFC 8707 resource indicator. The MCP extension requires clients to send it. */
  resource?: string;
  /** Refresh this many seconds before expiry. */
  skewSeconds?: number;
  /** Observability hook. Receives metadata only (never the token): whether a token was fetched or reused, and its lifetime. */
  onEvent?: (e: { event: 'oauth.token.obtained' | 'oauth.token.reused' | 'oauth.token.denied'; scope: string; issuedAt?: string; expiresAt?: string; status?: number; error?: string }) => void;
}

export class ClientCredentialsSource {
  private cached?: Cached;
  constructor(private readonly cfg: ClientCredentialsConfig) {}

  async token(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    if (this.cached && this.cached.exp - (this.cfg.skewSeconds ?? 30) > now) {
      this.cfg.onEvent?.({ event: 'oauth.token.reused', scope: this.cfg.scope, issuedAt: new Date(this.cached.iat * 1000).toISOString(), expiresAt: new Date(this.cached.exp * 1000).toISOString() });
      return this.cached.token;
    }
    const body = new URLSearchParams({ grant_type: 'client_credentials', scope: this.cfg.scope });
    if (this.cfg.resource) body.set('resource', this.cfg.resource);
    const res = await fetch(this.cfg.tokenUrl, {
      method: 'POST',
      body,
      headers: { authorization: 'Basic ' + Buffer.from(`${encodeURIComponent(this.cfg.clientId)}:${encodeURIComponent(this.cfg.clientSecret)}`).toString('base64') },
    });
    const json = (await res.json()) as { access_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !json.access_token) {
      // 4xx from the token endpoint is an authorisation decision (for example a disabled client): mark it
      // so callers do not retry it. 5xx and network errors stay retryable.
      const err = new Error(`token request failed: ${res.status} ${json.error ?? ''}`) as Error & { authorisation?: boolean };
      err.authorisation = res.status >= 400 && res.status < 500;
      this.cfg.onEvent?.({ event: 'oauth.token.denied', scope: this.cfg.scope, status: res.status, error: json.error });
      throw err;
    }
    this.cached = { token: json.access_token, iat: now, exp: now + (json.expires_in ?? 60) };
    this.cfg.onEvent?.({ event: 'oauth.token.obtained', scope: this.cfg.scope, issuedAt: new Date(now * 1000).toISOString(), expiresAt: new Date(this.cached.exp * 1000).toISOString() });
    return json.access_token;
  }

  invalidate() { this.cached = undefined; }
}
