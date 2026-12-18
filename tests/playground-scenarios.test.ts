// Playground outcome panels are computed from observations. These tests feed synthetic observations and
// check that verdicts follow the evidence: missing evidence is inconclusive, contrary evidence fails.
import { describe, it, expect } from 'vitest';
import { scenarioById } from '../apps/web/components/scenarios.ts';

const WF = 'dbops-00000000-0000-0000-0000-000000000000';
function view(over: any = {}) {
  return {
    workflowId: WF, runId: 'r', status: 'RUNNING', stage: 'WAITING_FOR_APPROVAL', startTime: '2026-12-17T10:00:00.000Z', closeTime: null,
    historyLength: 10, activities: [], events: [], temporalUi: '', live: { ok: false, reason: '' },
    derived: { approvals: [], stages: [{ at: '2026-12-17T10:00:10.000Z', stage: 'WAITING_FOR_APPROVAL' }] },
    lab: { available: true, database: { ledgerRows: 0, ledger: [], refunds: [] } }, ...over,
  } as any;
}
const op = (type: string, at: string) => ({ at, component: 'operator', type, title: type, outcome: 'ok', source: 'lab-admin' });
const assess = (x: any) => scenarioById('recover-deny').assess!({ x, lab: null, now: Date.parse('2026-12-17T10:10:00Z') });
const verdict = (r: any, claim: RegExp) => r.assertions.find((a: any) => claim.test(a.claim))!.verdict;

describe('Scenario 3 outcome: recover execution but deny access', () => {
  it('is inconclusive, not successful, while nothing has happened yet', () => {
    const r = assess(view());
    expect(r.assertions.every((a: any) => a.verdict === 'inconclusive')).toBe(true);
  });

  it('passes every claim only when every piece of evidence is present', () => {
    const r = assess(view({
      status: 'COMPLETED', stage: 'ACCESS_DENIED',
      events: [op('worker.stop', '2026-12-17T10:01:00.000Z'), op('vault.remediate.deny', '2026-12-17T10:02:30.000Z'), op('worker.start', '2026-12-17T10:03:00.000Z')],
      activities: [{ activityId: '9', type: 'revalidateAccess', component: 'mcp-remediate', scheduledAt: '2026-12-17T10:03:05.000Z', closedAt: '2026-12-17T10:03:06.000Z', attempt: 1, outcome: 'failed' }],
      derived: { approvals: [{ at: '2026-12-17T10:02:00.000Z', kind: 'approve', by: 'bob' }], stages: [{ at: '2026-12-17T10:00:10.000Z', stage: 'WAITING_FOR_APPROVAL' }],
        revalidation: { ok: false, failure: { type: 'AccessDenied', message: 'not permitted' } }, final: { stage: 'ACCESS_DENIED' } },
    }));
    expect(r.assertions.map((a: any) => a.verdict)).toEqual(['pass', 'pass', 'pass', 'pass', 'pass', 'pass']);
  });

  it('fails "approved while the Worker was down" when the Worker was started before the Signal', () => {
    const r = assess(view({ events: [op('worker.stop', '2026-12-17T10:01:00.000Z'), op('worker.start', '2026-12-17T10:01:30.000Z')],
      derived: { approvals: [{ at: '2026-12-17T10:02:00.000Z', kind: 'approve', by: 'bob' }], stages: [] } }));
    expect(verdict(r, /approval was recorded/)).toBe('fail');
  });

  it('fails "Vault refused" when revalidation was authorised', () => {
    const r = assess(view({ derived: { approvals: [], stages: [], revalidation: { ok: true, value: { authorised: true, capabilities: ['read'] } } } }));
    expect(verdict(r, /Vault refused/)).toBe('fail');
  });

  it('fails "No refund was issued" when a ledger row or refund exists', () => {
    const r = assess(view({ status: 'COMPLETED', lab: { available: true, database: { ledgerRows: 1, ledger: [], refunds: [{ order_id: 1042, amount_cents: 8999 }] } } }));
    expect(verdict(r, /No refund was issued/)).toBe('fail');
  });

  it('fails "no refund credential" when the MCP log shows one', () => {
    const r = assess(view({ status: 'COMPLETED', events: [{ at: '2026-12-17T10:03:06.000Z', component: 'mcp-remediate', type: 'credential.issued', title: '', source: 'mcp-log', detail: { dbRole: 'orders-remediate' } }] }));
    expect(verdict(r, /credential/)).toBe('fail');
  });

  it('is inconclusive without lab mode for claims that need infrastructure evidence', () => {
    const r = assess(view({ status: 'COMPLETED', lab: { available: false, reason: 'off' } }));
    expect(verdict(r, /credential/)).toBe('inconclusive');
    expect(verdict(r, /No refund was issued/)).toBe('inconclusive');
  });
});
