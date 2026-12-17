// Same-origin check for state-changing requests (CSRF defence alongside SameSite=Lax cookies).
import 'server-only';
import { NextResponse } from 'next/server';
import { config } from './config';

export function sameOrigin(req: Request): NextResponse | undefined {
  const origin = req.headers.get('origin');
  if (origin !== new URL(config.appUrl).origin) return NextResponse.json({ error: 'cross-origin request refused' }, { status: 403 });
  return undefined;
}
export const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { 'cache-control': 'no-store' } });
