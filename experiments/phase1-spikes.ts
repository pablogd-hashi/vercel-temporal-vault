// Phase 1 verification spikes. Runs from the host against the Compose stack.
// Every check records what was observed; nothing is assumed. Secrets are never printed.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import pg from 'pg';

const env = Object.fromEntries(
  readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
    .split('\n').filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const KC = `http://localhost:${env.KEYCLOAK_HOST_PORT ?? 28180}/realms/lab/protocol/openid-connect/token`;
const VAULT = `http://127.0.0.1:${env.VAULT_HOST_PORT ?? 28200}`;
const PGPORT = Number(env.ORDERSDB_HOST_PORT ?? 25432);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);

type Result = { id: string; title: string; expected: string; observed: string; pass: boolean; data?: unknown };
const results: Result[] = [];
function record(r: Result) {
  results.push(r);
  console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.id} ${r.title}\n     expected: ${r.expected}\n     observed: ${r.observed}`);
}

async function kcToken(client: string, secret: string, params: Record<string, string>) {
  const body = new URLSearchParams({ grant_type: 'client_credentials', ...params });
  const res = await fetch(KC, {
    method: 'POST', body,
    headers: { authorization: 'Basic ' + Buffer.from(`${client}:${secret}`).toString('base64') },
  });
  const json: any = await res.json();
  if (!json.access_token) throw new Error(`token error: ${json.error}`);
  return json.access_token as string;
}
async function vault(path: string, opts: { token?: string; body?: unknown; method?: string } = {}) {
  const res = await fetch(`${VAULT}/v1/${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: { ...(opts.token ? { 'x-vault-token': opts.token } : {}), 'content-type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : {} };
}
async function vaultLogin(role: string, jwt: string) {
  const r = await vault('auth/jwt/login', { body: { role, jwt } });
  return { status: r.status, token: r.json.auth?.client_token as string | undefined, errors: r.json.errors };
}
async function identityToken(client: 'mcp-inspect' | 'mcp-remediate') {
  const secret = client === 'mcp-inspect' ? env.KC_MCP_INSPECT_SECRET : env.KC_MCP_REMEDIATE_SECRET;
  const jwt = await kcToken(client, secret, { scope: 'vault' });
  const login = await vaultLogin(client, jwt);
  if (!login.token) throw new Error(`vault login failed for ${client}: ${login.errors}`);
  return login.token;
}
async function creds(token: string, role: string) {
  const r = await vault(`database/creds/${role}`, { token });
  if (r.status !== 200) return { status: r.status, errors: r.json.errors };
  return { status: 200, username: r.json.data.username as string, password: r.json.data.password as string,
    leaseId: r.json.lease_id as string, ttl: r.json.lease_duration as number };
}
function client(user: string, password: string, app = 'phase1-spike') {
  return new pg.Client({ host: '127.0.0.1', port: PGPORT, database: 'ordersdb', user, password, application_name: app });
}
async function tryQuery(c: pg.Client, sql: string) {
  try { const r = await c.query(sql); return { ok: true, rows: r.rows }; }
  catch (e: any) { return { ok: false, code: e.code, message: String(e.message).slice(0, 160) }; }
}
async function tryConnect(user: string, password: string) {
  const c = client(user, password);
  try { await c.connect(); await c.end(); return { ok: true }; }
  catch (e: any) { return { ok: false, code: e.code, message: String(e.message).slice(0, 160) }; }
}

async function main() {
  const started = new Date().toISOString();

  // ---- Boundary B: identity and audience checks --------------------------------
  const workerMcpToken = await kcToken('dbops-worker', env.KC_WORKER_SECRET,
    { scope: 'mcp:inspect', resource: 'http://mcp-inspect:3001/mcp' });
  const s1 = await vaultLogin('mcp-inspect', workerMcpToken);
  record({ id: 'S1', title: 'Worker MCP access token cannot log in to Vault (audience)',
    expected: 'login rejected', observed: s1.token ? 'login succeeded' : `rejected (${s1.status}): ${s1.errors}`, pass: !s1.token });

  const inspectJwt = await kcToken('mcp-inspect', env.KC_MCP_INSPECT_SECRET, { scope: 'vault' });
  const s2 = await vaultLogin('mcp-remediate', inspectJwt);
  record({ id: 'S2', title: 'mcp-inspect identity cannot use the mcp-remediate Vault role (bound_claims.azp)',
    expected: 'login rejected', observed: s2.token ? 'login succeeded' : `rejected (${s2.status}): ${s2.errors}`, pass: !s2.token });

  const inspectToken = await identityToken('mcp-inspect');
  const s3 = await creds(inspectToken, 'orders-remediate');
  record({ id: 'S3', title: 'mcp-inspect cannot read remediation credentials',
    expected: 'HTTP 403', observed: `HTTP ${s3.status}`, pass: s3.status === 403 });

  // ---- Boundary C: database permissions ----------------------------------------
  const ro = await creds(inspectToken, 'orders-readonly') as any;
  const roC = client(ro.username, ro.password); await roC.connect();
  const sel = await tryQuery(roC, 'SELECT count(*)::int AS n FROM orders.orders');
  const ins = await tryQuery(roC, "INSERT INTO orders.refunds(order_id, amount_cents, reason) VALUES (1042, 1, 'other')");
  const off = await tryQuery(roC, 'SET default_transaction_read_only = off');
  const idx = await tryQuery(roC, 'CREATE INDEX spike_ro ON orders.orders (customer_id)');
  const tmp = await tryQuery(roC, 'CREATE TEMP TABLE spike_tmp (x int)');
  const fn = await tryQuery(roC, "SELECT ops.issue_refund('x','x','x','x','x','x',1042,1,'other',1,'x')");
  await roC.end();
  record({ id: 'S4', title: 'Read-only credentials: read allowed, every write path denied',
    expected: 'SELECT ok; INSERT into refunds, CREATE INDEX, TEMP table and the refund function denied (even after disabling read-only default)',
    observed: JSON.stringify({ select: sel.ok, insert: ins.ok || ins.code, disableReadOnlyDefault: off.ok, createIndex: idx.ok || idx.code, tempTable: tmp.ok || tmp.code, remediationFn: fn.ok || fn.code }),
    pass: sel.ok && !ins.ok && !idx.ok && !tmp.ok && !fn.ok,
    data: { note: 'default_transaction_read_only can be switched off by the session itself; privileges, not that setting, are the control.' } });

  const remToken = await identityToken('mcp-remediate');
  const rem = await creds(remToken, 'orders-remediate') as any;
  const remC = client(rem.username, rem.password); await remC.connect();
  const directIdx = await tryQuery(remC, "INSERT INTO orders.refunds(order_id, amount_cents, reason) VALUES (1042, 1, 'other')");
  const drop = await tryQuery(remC, 'DROP TABLE orders.customers');
  const notAllowed = await tryQuery(remC, "BEGIN; SELECT ops.issue_refund('op-spike-x','d','jti-x','wf','run','spike',1042,9000,'damaged',1,'spike'); ROLLBACK");
  await remC.query('ROLLBACK').catch(() => {});
  const su0 = client('postgres', env.POSTGRES_SUPERUSER_PASSWORD); await su0.connect();
  const cleanSpike = async () => { await su0.query("DELETE FROM orders.refunds WHERE operation_id LIKE 'op-spike-%'"); await su0.query("DELETE FROM ops.operation_ledger WHERE operation_id LIKE 'op-spike-%'"); };
  await cleanSpike();
  const call = (digest: string, amount: number, attempt: number) =>
    tryQuery(remC, `SELECT ops.issue_refund('op-spike-1','${digest}','jti-1','wf','run','spike',1042,${amount},'damaged',${attempt},'spike') AS r`);
  const allowed = await call('digest-1', 1000, 1);                                     // autocommit: committed
  const ledger = await su0.query("SELECT db_user, attempt FROM ops.operation_ledger WHERE operation_id = 'op-spike-1'");
  const again = await call('digest-1', 1000, 2);                                       // retry of the same operation
  const conflict = await call('digest-OTHER', 2000, 3);                                // same id, different operation
  const ledgerSelect = await tryQuery(remC, 'SELECT count(*) FROM ops.operation_ledger');
  await remC.query('BEGIN');
  await tryQuery(remC, "SELECT ops.issue_refund('op-spike-2','d2','jti-2','wf','run','spike',1077,500,'other',1,'spike')");
  await remC.query('ROLLBACK');
  const after = await su0.query("SELECT (SELECT count(*)::int FROM orders.refunds WHERE operation_id LIKE 'op-spike-%') AS refunds, (SELECT count(*)::int FROM ops.operation_ledger WHERE operation_id LIKE 'op-spike-%') AS ledger");
  await remC.end();
  await cleanSpike();
  await su0.end();
  const dbUser = ledger.rows[0]?.db_user;
  record({ id: 'S5', title: 'Remediation credentials: only the refund function can write',
    expected: 'direct INSERT into refunds and DROP TABLE denied; refund above the refundable amount rejected; refund and ledger row committed together; retry returns duplicate; same id with a different digest rejected; rolled-back call leaves neither refund nor ledger row',
    observed: JSON.stringify({ directInsert: directIdx.ok || directIdx.code, dropTable: drop.ok || drop.code,
      outsidePolicy: notAllowed.ok || (notAllowed as any).message, allowed: allowed.ok ? (allowed.rows as any)[0].r : allowed,
      ledgerDbUserIsDynamicUser: dbUser === rem.username, retryDuplicate: again.ok ? (again.rows as any)[0].r.duplicate : again,
      conflict: conflict.ok || (conflict as any).message, remediatorCanSelectLedger: ledgerSelect.ok,
      afterRollback: after.rows[0] }),
    pass: !directIdx.ok && !drop.ok && !notAllowed.ok && allowed.ok && dbUser === rem.username
      && again.ok && (again.rows as any)[0].r.duplicate === true && !conflict.ok && after.rows[0].refunds === 1 && after.rows[0].ledger === 1 });
  await vault('sys/leases/revoke', { token: remToken, body: { lease_id: rem.leaseId, sync: true }, method: 'PUT' });
  await vault('sys/leases/revoke', { token: inspectToken, body: { lease_id: ro.leaseId, sync: true }, method: 'PUT' });

  // ---- Session survival: PostgreSQL VALID UNTIL alone ---------------------------
  // Uses the superuser only to create a non-Vault role, isolating PostgreSQL semantics from Vault.
  const su = client('postgres', env.POSTGRES_SUPERUSER_PASSWORD); await su.connect();
  const vuUser = `spike_vu_${Date.now()}`; const vuPw = hash(String(Math.random()));
  await su.query(`CREATE ROLE ${vuUser} LOGIN PASSWORD '${vuPw}' VALID UNTIL '${new Date(Date.now() + 8000).toISOString()}' IN ROLE orders_reader`);
  const vuC = client(vuUser, vuPw); await vuC.connect();
  await sleep(12000);
  const vuStill = await tryQuery(vuC, 'SELECT 1 AS alive');
  const vuNew = await tryConnect(vuUser, vuPw);
  await vuC.end().catch(() => {});
  await su.query(`DROP ROLE ${vuUser}`);
  record({ id: 'S6', title: 'PostgreSQL VALID UNTIL: effect on an open session and on new logins',
    expected: 'hypothesis: open session survives; new login fails',
    observed: `open session after expiry: ${vuStill.ok ? 'still usable' : 'terminated (' + (vuStill as any).code + ')'}; new login: ${vuNew.ok ? 'succeeded' : 'failed (' + vuNew.code + ')'}`,
    pass: true, data: { openSessionSurvived: vuStill.ok, newLoginSucceeded: vuNew.ok } });

  // ---- Session survival: Vault default revocation vs custom revocation ----------
  for (const [id, role, grantPublic] of [['S7', 'orders-readonly-default-revocation', false], ['S7b', 'orders-readonly-default-revocation', true], ['S8', 'orders-readonly', false]] as const) {
    // S7b: temporarily give vault_admin USAGE on schema public so the default revocation SQL can run to DROP ROLE.
    if (grantPublic) await su.query('GRANT USAGE ON SCHEMA public TO vault_admin');
    const t = await identityToken('mcp-inspect');
    // mcp-inspect has no policy for the default-revocation control role; use the root token for that one read only.
    const c = role === 'orders-readonly' ? await creds(t, role) as any : await creds(env.VAULT_DEV_ROOT_TOKEN, role) as any;
    const conn = client(c.username, c.password); await conn.connect();
    conn.on('error', () => {});
    const before = await tryQuery(conn, 'SELECT count(*)::int AS n FROM orders.customers');
    const revokeStart = Date.now();
    const rv = await vault('sys/leases/revoke', { token: env.VAULT_DEV_ROOT_TOKEN, body: { lease_id: c.leaseId, sync: true }, method: 'PUT' });
    const revokeMs = Date.now() - revokeStart;
    await sleep(500);
    const afterQ = await tryQuery(conn, 'SELECT count(*)::int AS n FROM orders.customers');
    const alive = await tryQuery(conn, 'SELECT 1 AS alive');
    const pid = await su.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1', [c.username]);
    const newLogin = await tryConnect(c.username, c.password);
    const roleCheck = await su.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = $1', [c.username]);
    await conn.end().catch(() => {});
    if (grantPublic) await su.query('REVOKE USAGE ON SCHEMA public FROM vault_admin');
    if (rv.status !== 204) {  // clean up a lease Vault could not revoke, and its role
      await vault(`sys/leases/revoke-force/${c.leaseId}`, { token: env.VAULT_DEV_ROOT_TOKEN, method: 'PUT' });
      await su.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1`, [c.username]);
      await su.query(`DROP ROLE IF EXISTS "${c.username}"`);
    }
    record({ id, title: `Vault lease revocation with ${role === 'orders-readonly' ? 'custom (terminate + drop)' : 'default'} revocation statements${grantPublic ? ', vault_admin granted USAGE on public' : ', hardened public schema'}`,
      expected: role === 'orders-readonly' ? 'open session terminated; role dropped; new login fails' : 'hypothesis: open session survives or drop fails; new login fails',
      observed: JSON.stringify({ revokeHttp: rv.status, revokeErrors: rv.json.errors, revokeMs, before: before.ok,
        openSessionAfterRevoke: afterQ.ok ? 'still usable' : `failed (${(afterQ as any).code ?? (afterQ as any).message})`,
        sessionStillConnected: alive.ok, backendsForRole: pid.rows[0].n,
        newLogin: newLogin.ok ? 'succeeded' : `failed (${newLogin.code})`, roleStillExists: roleCheck.rows[0].n === 1 }),
      pass: role === 'orders-readonly' ? (!afterQ.ok && !newLogin.ok && roleCheck.rows[0].n === 0) : true,
      data: { leaseIdHash: hash(c.leaseId), openSessionSurvived: afterQ.ok, roleStillExists: roleCheck.rows[0].n === 1, revokeHttp: rv.status } });
  }
  await su.end();

  // ---- Refund policy enforced by the database function, not only by the MCP server ----
  const t = await identityToken('mcp-remediate');
  const c = await creds(t, 'orders-remediate') as any;
  const conn = client(c.username, c.password); await conn.connect();
  const attempt = async (id: string, order: number, amount: number) => {
    const r = await tryQuery(conn, `BEGIN; SELECT ops.issue_refund('op-spike-p-${id}','d','jti','wf','run','spike',${order},${amount},'damaged',1,'spike'); ROLLBACK`);
    await conn.query('ROLLBACK').catch(() => {});
    return r;
  };
  const suQ = client('postgres', env.POSTGRES_SUPERUSER_PASSWORD); await suQ.connect();
  const undelivered = (await suQ.query("SELECT order_id::int FROM orders.orders WHERE status <> 'delivered' ORDER BY order_id LIMIT 1")).rows[0].order_id as number;
  await suQ.end();
  const overRefundable = await attempt('a', 1042, 9000);       // order total is 8999
  const overLimit = await attempt('b', 1077, 50001);           // above the per-refund limit, and above the total
  const notDelivered = await attempt('c', undelivered, 100);
  const zero = await attempt('d', 1042, 0);
  await conn.query('ROLLBACK').catch(() => {});
  await conn.end();
  await vault('sys/leases/revoke', { token: t, body: { lease_id: c.leaseId, sync: true }, method: 'PUT' });
  const su1 = client('postgres', env.POSTGRES_SUPERUSER_PASSWORD); await su1.connect();
  const left = (await su1.query("SELECT count(*)::int AS n FROM orders.refunds WHERE operation_id LIKE 'op-spike-p-%'")).rows[0].n;
  await su1.end();
  const msg = (r: any) => (r.ok ? 'accepted' : String(r.message ?? r.code));
  record({ id: 'S9', title: 'Refund policy is enforced inside ops.issue_refund',
    expected: 'refund above the refundable amount, above the limit, on an order that is not delivered, or of zero is refused; nothing written',
    observed: JSON.stringify({ overRefundable: msg(overRefundable), overLimit: msg(overLimit), notDelivered: msg(notDelivered), zero: msg(zero), refundsWritten: left }),
    pass: !overRefundable.ok && !overLimit.ok && !notDelivered.ok && !zero.ok && left === 0 });

  const dir = new URL('../docs/experiments/phase-1-spikes/evidence/', import.meta.url);
  mkdirSync(dir, { recursive: true });
  const file = new URL(`spikes-${started.replace(/[:.]/g, '-')}.json`, dir);
  writeFileSync(file, JSON.stringify({ started, finished: new Date().toISOString(), results }, null, 2));
  console.log(`\nevidence: ${file.pathname}`);
  process.exitCode = results.every((r) => r.pass) ? 0 : 1;
}
main().catch((e) => { console.error(String(e?.message ?? e)); process.exit(2); });
