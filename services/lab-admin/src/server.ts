// Lab administration service: local lab only. Listens on 127.0.0.1 and accepts requests only from the
// Web server, which authenticates with LAB_ADMIN_TOKEN and has already checked the user's lab-operator
// role. Browsers cannot call it: requests that carry an Origin header, or a Host other than the loopback
// address, are refused. It holds the operator credentials (Vault dev root token, Keycloak bootstrap
// admin) that the experiments use; they never leave this process. There is no endpoint that runs a
// command, a path or a policy chosen by the caller: actions are names from a fixed list.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { timingSafeEqual, createHash } from 'node:crypto';
import { findSecrets } from '../../../experiments/lib.ts';
import { ACTIONS, runAction, resetLab, securityState, collectEvents, databaseOutcome, ensureLabOperatorRole, env } from './actions.ts';

const PORT = Number(process.env.LAB_ADMIN_PORT ?? env.LAB_ADMIN_PORT ?? 28400);
const TOKEN = process.env.LAB_ADMIN_TOKEN ?? env.LAB_ADMIN_TOKEN;
if (!TOKEN || TOKEN.length < 24) { console.error('LAB_ADMIN_TOKEN missing or too short: run task bootstrap-secrets'); process.exit(1); }
const digest = (s: string) => createHash('sha256').update(s).digest();
const WF = /^(refund|dbops)-[0-9a-f-]{36}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const USER = /^[a-z0-9._-]{1,64}$/;

function log(event: string, fields: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ time: new Date().toISOString(), service: 'lab-admin', event, ...fields }));
}

function send(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  // Defence in depth: nothing credential-shaped leaves this service.
  const leaks = findSecrets(text);
  if (leaks.length) { log('response.refused', { patterns: leaks }); res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"error":"refused: response contained a credential-shaped value"}'); return; }
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(text);
}

export function authorised(req: IncomingMessage): string | undefined {
  if (req.headers.origin) return 'browser requests are not accepted';
  const host = String(req.headers.host ?? '');
  if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`) return 'unexpected host';
  const h = String(req.headers.authorization ?? '');
  if (!h.startsWith('Bearer ') || !timingSafeEqual(digest(h.slice(7)), digest(TOKEN!))) return 'unauthorised';
  return undefined;
}

async function body(req: IncomingMessage): Promise<any> {
  let n = 0; const chunks: Buffer[] = [];
  for await (const c of req) { n += c.length; if (n > 4096) throw Object.assign(new Error('body too large'), { status: 413 }); chunks.push(c); }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Object.assign(new Error('invalid JSON'), { status: 400 }); }
}

let busy = false; // One state-changing action at a time: actions on shared infrastructure must not interleave.

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  const denied = authorised(req);
  if (denied) { log('request.denied', { path: url.pathname, reason: denied }); return send(res, 403, { error: denied }); }
  const by = String(req.headers['x-lab-user'] ?? '');
  if (req.method === 'GET' && url.pathname === '/actions') {
    return send(res, 200, Object.entries(ACTIONS).map(([name, a]) => ({ name, title: a.title, group: a.group, confirm: a.confirm })));
  }
  if (req.method === 'GET' && url.pathname === '/state') return send(res, 200, await securityState());
  if (req.method === 'GET' && url.pathname === '/events') {
    const wf = url.searchParams.get('workflowId') ?? ''; const since = url.searchParams.get('since') ?? ''; const until = url.searchParams.get('until') ?? undefined;
    if (!WF.test(wf) || !ISO.test(since) || (until && !ISO.test(until))) return send(res, 400, { error: 'workflowId and since (ISO 8601 UTC) are required' });
    return send(res, 200, collectEvents(wf, since, until));
  }
  if (req.method === 'GET' && url.pathname === '/database') {
    const wf = url.searchParams.get('workflowId') ?? '';
    if (!WF.test(wf)) return send(res, 400, { error: 'workflowId is required' });
    return send(res, 200, await databaseOutcome(wf));
  }
  if (req.method === 'POST' && (url.pathname === '/actions' || url.pathname === '/reset')) {
    if (!USER.test(by)) return send(res, 400, { error: 'x-lab-user is required' });
    const b = await body(req);
    if (busy) return send(res, 409, { error: 'another lab action is still running' });
    busy = true;
    try {
      if (url.pathname === '/reset') {
        if (b.confirm !== true) return send(res, 400, { error: 'reset needs confirm: true' });
        log('reset.started', { by });
        const r = await resetLab(by);
        log('reset.finished', { by, ok: r.ok });
        return send(res, r.ok ? 200 : 500, r);
      }
      const name = String(b.action ?? '');
      if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) return send(res, 404, { error: 'unknown action' });
      if (ACTIONS[name].confirm && b.confirm !== true) return send(res, 400, { error: 'this action needs confirm: true' });
      log('action.started', { action: name, by });
      const r = await runAction(name, by);
      log('action.finished', { action: name, by, outcome: r.outcome });
      return send(res, r.outcome === 'succeeded' ? 200 : 502, r);
    } finally { busy = false; }
  }
  return send(res, 404, { error: 'not found' });
}

export function labServer() {
  return createServer((req, res) => {
    handle(req, res).catch((e) => { log('request.failed', { error: String(e?.message ?? e).slice(0, 200) }); send(res, e?.status ?? 500, { error: e?.status ? e.message : 'internal error' }); });
  });
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()!)) {
  labServer().listen(PORT, '127.0.0.1', async () => {
    let role: string; try { role = await ensureLabOperatorRole(); } catch (e: any) { role = `unknown (${String(e?.message ?? e).slice(0, 80)})`; }
    log('lab-admin.started', { address: `127.0.0.1:${PORT}`, actions: Object.keys(ACTIONS).length, labOperatorRole: role });
  });
}
