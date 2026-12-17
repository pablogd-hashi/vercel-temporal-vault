// Encrypted session cookie (JWE, dir + A256GCM). It holds identity and roles only: no access token,
// refresh token or ID token is kept after login, so the browser never holds a credential.
import 'server-only';
import { EncryptJWT, jwtDecrypt } from 'jose';
import { cookies } from 'next/headers';
import { createHash } from 'node:crypto';
import { config } from './config';

export type Session = { sub: string; username: string; roles: string[] };
const SESSION = 'dal_session';
const TX = 'dal_login';
const key = () => createHash('sha256').update(config.sessionSecret).digest();
const secure = () => config.appUrl.startsWith('https://');

async function seal(payload: Record<string, unknown>, ttl: string) {
  return new EncryptJWT(payload).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setIssuedAt().setExpirationTime(ttl).encrypt(key());
}
async function open<T>(value: string | undefined): Promise<T | undefined> {
  if (!value) return undefined;
  try { return (await jwtDecrypt(value, key())).payload as T; } catch { return undefined; }
}

export async function getSession(): Promise<Session | undefined> {
  const s = await open<Session>((await cookies()).get(SESSION)?.value);
  return s?.username ? { sub: s.sub, username: s.username, roles: s.roles ?? [] } : undefined;
}
export async function setSession(s: Session) {
  (await cookies()).set(SESSION, await seal(s, '8h'), { httpOnly: true, sameSite: 'lax', secure: secure(), path: '/', maxAge: 8 * 3600 });
}
export async function clearSession() { (await cookies()).delete(SESSION); }

export type LoginTx = { state: string; nonce: string; verifier: string };
export async function setLoginTx(tx: LoginTx) {
  (await cookies()).set(TX, await seal(tx, '10m'), { httpOnly: true, sameSite: 'lax', secure: secure(), path: '/api/auth', maxAge: 600 });
}
export async function takeLoginTx(): Promise<LoginTx | undefined> {
  const jar = await cookies();
  const tx = await open<LoginTx>(jar.get(TX)?.value);
  jar.delete({ name: TX, path: '/api/auth' });
  return tx;
}

export const can = {
  request: (s?: Session) => Boolean(s?.roles.includes('dbops-requester')),
  approve: (s?: Session) => Boolean(s?.roles.includes('dbops-approver')),
};
