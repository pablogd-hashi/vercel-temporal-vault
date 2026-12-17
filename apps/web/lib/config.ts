// Server-only configuration. Read lazily so `next build` works without secrets.
import 'server-only';

function req(k: string): string {
  const v = process.env[k];
  if (!v) throw new Error(`missing env ${k}`);
  return v;
}

export const config = {
  get appUrl() { return process.env.APP_URL ?? 'http://localhost:3000'; },
  get issuer() { return process.env.OIDC_ISSUER ?? `http://localhost:${process.env.KEYCLOAK_HOST_PORT ?? 28180}/realms/lab`; },
  get clientId() { return process.env.OIDC_CLIENT_ID ?? 'web'; },
  get clientSecret() { return process.env.OIDC_CLIENT_SECRET ?? req('KC_WEB_SECRET'); },
  get sessionSecret() { return req('WEB_SESSION_SECRET'); },
  get temporalAddress() { return process.env.TEMPORAL_ADDRESS ?? `127.0.0.1:${process.env.TEMPORAL_HOST_PORT ?? 27233}`; },
  get temporalNamespace() { return process.env.TEMPORAL_NAMESPACE ?? 'default'; },
  get temporalUi() { return process.env.TEMPORAL_UI_URL ?? `http://localhost:${process.env.TEMPORAL_UI_HOST_PORT ?? 28233}`; },
  get approvalKey() { return req('APPROVAL_SIGNING_PRIVATE_KEY_B64'); },
  get approvalTtlSeconds() { return Number(process.env.APPROVAL_TTL_SECONDS ?? 900); },
};
