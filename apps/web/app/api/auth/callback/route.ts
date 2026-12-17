import { NextResponse } from 'next/server';
import { oidc, oidcConfig } from '@/lib/oidc';
import { setSession, takeLoginTx } from '@/lib/session';
import { config } from '@/lib/config';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  const tx = await takeLoginTx();
  if (!tx) return NextResponse.redirect(`${config.appUrl}/?error=login_expired`);
  try {
    // Rebuild the callback URL on the configured origin so it matches the registered redirect URI.
    const current = new URL(`${config.appUrl}/api/auth/callback${new URL(req.url).search}`);
    const tokens = await oidc.authorizationCodeGrant(await oidcConfig(), current, { pkceCodeVerifier: tx.verifier, expectedState: tx.state, expectedNonce: tx.nonce });
    const claims = tokens.claims();
    if (!claims) throw new Error('no ID token');
    const roles = Array.isArray(claims.roles) ? (claims.roles as string[]).filter((r) => r.startsWith('dbops-')) : [];
    // Only identity and roles are kept. The tokens are discarded here.
    await setSession({ sub: claims.sub, username: String(claims.preferred_username ?? claims.sub), roles });
    return NextResponse.redirect(`${config.appUrl}/`);
  } catch {
    return NextResponse.redirect(`${config.appUrl}/?error=login_failed`);
  }
}
