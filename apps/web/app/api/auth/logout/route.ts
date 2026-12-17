import { NextResponse } from 'next/server';
import { clearSession } from '@/lib/session';
import { sameOrigin } from '@/lib/guard';
import { config } from '@/lib/config';
import { oidcConfig } from '@/lib/oidc';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  const refused = sameOrigin(req); if (refused) return refused;
  await clearSession();
  // End the Keycloak browser session too, so the next login asks for credentials again.
  const end = (await oidcConfig()).serverMetadata().end_session_endpoint;
  const url = end ? `${end}?client_id=${encodeURIComponent(config.clientId)}&post_logout_redirect_uri=${encodeURIComponent(config.appUrl + '/')}` : `${config.appUrl}/`;
  return NextResponse.redirect(url, 303);
}
