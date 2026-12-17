// Keycloak login: authorisation code flow with PKCE, state and nonce (openid-client).
import 'server-only';
import * as oidc from 'openid-client';
import { config } from './config';

let cached: Promise<oidc.Configuration> | undefined;
export function oidcConfig() {
  // The local Keycloak is plain HTTP on loopback; allowInsecureRequests is only applied for http issuers.
  cached ??= oidc.discovery(new URL(config.issuer), config.clientId, config.clientSecret, undefined,
    config.issuer.startsWith('http://') ? { execute: [oidc.allowInsecureRequests] } : undefined);
  return cached;
}
export { oidc };
