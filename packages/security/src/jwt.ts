// Access token validation for MCP servers acting as OAuth resource servers (MCP spec 2026-07-28).
import { createRemoteJWKSet, jwtVerify, errors as joseErrors, type JWTPayload } from 'jose';
import { LabError } from './errors.ts';

export interface AccessTokenPolicy {
  issuer: string;
  jwksUrl: string;
  /** This server's own resource URL. The token's aud must be exactly this, and only this. */
  audience: string;
  requiredScope: string;
  /** Clients allowed to call this server (azp). */
  allowedClients: string[];
}

export interface VerifiedCaller {
  clientId: string;
  subject: string;
  scopes: string[];
  expiresAt: number;
  tokenId?: string;
}

export function createAccessTokenVerifier(policy: AccessTokenPolicy) {
  const jwks = createRemoteJWKSet(new URL(policy.jwksUrl), { cooldownDuration: 30_000 });
  return async function verify(authorizationHeader: string | undefined): Promise<VerifiedCaller> {
    if (!authorizationHeader?.startsWith('Bearer ')) throw new LabError('Unauthorized', 'missing bearer token', 401);
    const token = authorizationHeader.slice(7).trim();
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, jwks, { issuer: policy.issuer, audience: policy.audience, algorithms: ['RS256', 'ES256', 'EdDSA'] }));
    } catch (e) {
      const reason = e instanceof joseErrors.JWTExpired ? 'token expired'
        : e instanceof joseErrors.JWTClaimValidationFailed ? `claim check failed: ${e.claim}` : 'invalid token';
      throw new LabError('Unauthorized', reason, 401);
    }
    // Defence in depth: refuse tokens valid for more than one resource (Phase 1 probe showed Keycloak
    // issues multi-audience tokens when no resource indicator is sent).
    if (Array.isArray(payload.aud) && payload.aud.length !== 1) throw new LabError('Unauthorized', 'token has more than one audience', 401);
    const azp = String(payload.azp ?? '');
    if (!policy.allowedClients.includes(azp)) throw new LabError('Forbidden', `client ${azp || 'unknown'} not allowed`, 403);
    const scopes = String(payload.scope ?? '').split(' ').filter(Boolean);
    if (!scopes.includes(policy.requiredScope)) throw new LabError('Forbidden', 'insufficient_scope', 403);
    return { clientId: azp, subject: String(payload.sub ?? ''), scopes, expiresAt: Number(payload.exp), tokenId: payload.jti };
  };
}
