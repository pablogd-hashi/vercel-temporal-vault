// OAuth 2.0 client credentials (MCP extension io.modelcontextprotocol/oauth-client-credentials).
// Tokens are cached in process memory only, until shortly before expiry.
type Cached = { token: string; exp: number };

export interface ClientCredentialsConfig {
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  /** RFC 8707 resource indicator. The MCP extension requires clients to send it. */
  resource?: string;
  /** Refresh this many seconds before expiry. */
  skewSeconds?: number;
}

export class ClientCredentialsSource {
  private cached?: Cached;
  constructor(private readonly cfg: ClientCredentialsConfig) {}

  async token(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    if (this.cached && this.cached.exp - (this.cfg.skewSeconds ?? 30) > now) return this.cached.token;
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
      throw err;
    }
    this.cached = { token: json.access_token, exp: now + (json.expires_in ?? 60) };
    return json.access_token;
  }

  invalidate() { this.cached = undefined; }
}
