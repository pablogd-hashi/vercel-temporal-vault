import { NextResponse } from 'next/server';
import { oidc, oidcConfig } from '@/lib/oidc';
import { setLoginTx } from '@/lib/session';
import { config } from '@/lib/config';

export const runtime = 'nodejs';

export async function GET() {
  const cfg = await oidcConfig();
  const verifier = oidc.randomPKCECodeVerifier();
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  await setLoginTx({ state, nonce, verifier });
  const url = oidc.buildAuthorizationUrl(cfg, {
    redirect_uri: `${config.appUrl}/api/auth/callback`,
    scope: 'openid lab-profile',
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: 'S256',
    state, nonce,
  });
  return NextResponse.redirect(url);
}
