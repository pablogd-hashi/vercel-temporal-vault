// dbOpsAgentWorkflow from the proposal onward, as designed in docs/architecture.md and ADRs 0004 and 0007.
// Nothing here was run: the code does not exist yet. Each scenario is one planned experiment, written as the
// messages the design says should happen. hist is what Temporal records at that step; db is what ordersdb gains.
const Lab = (function () {
  const COLS = ["web", "temporal", "worker", "mcpi", "mcpr", "vault", "pg"];
  const S = (f, t, label, key, o = {}) => Object.assign({ f, t, label, key }, o);
  const PROPOSE = S("worker", "temporal", "proposal + digest", "The Workflow records the canonical operation and its digest.", { hist: "ActivityTaskCompleted propose_remediation  digest=<d>" });
  const WAIT = S("temporal", "temporal", "WAITING_FOR_APPROVAL", "The Workflow blocks on condition(). No Worker has to run.", { cls: "dot" });
  const APPROVE = S("web", "temporal", "approve(grant)", "Web signs a grant bound to this run, operationId and digest.", { cls: "dot", hist: "WorkflowExecutionSignaled approve  grant=<JWT, jti=<j>>" });
  const REVAL = S("worker", "mcpr", "revalidateAccess", "The server checks the grant, the token scope and a fresh Vault login.");
  const CREDS = S("mcpr", "vault", "creds/orders-remediate", "Vault issues a database user with a 60 s lease.");
  const COMMIT = S("mcpr", "pg", "ledger + CREATE INDEX", "One transaction commits the ledger row and the index.", { db: "commit" });
  const RESULT = S("mcpr", "worker", "result", "The lease is revoked and Temporal records the result.", { hist: "ActivityTaskCompleted applyRemediation  leaseIdHash=<h>" });

  const SCENARIOS = [
    { id: "e0", name: "0 Baseline", end: "COMPLETED", steps: [PROPOSE, WAIT, APPROVE, REVAL, CREDS, COMMIT, RESULT] },
    { id: "e1", name: "1 Kill the Worker", end: "COMPLETED", steps: [PROPOSE,
      S("worker", "worker", "killed", "The Worker container stops while the Workflow waits.", { cls: "fail" }),
      Object.assign({}, APPROVE, { key: "Temporal accepts the Signal with no Worker running." }),
      S("worker", "temporal", "replay history", "A new Worker replays history and reuses the recorded model and tool results.", { hist: "WorkflowTaskStarted  (new Worker identity)" }),
      REVAL, CREDS, COMMIT, RESULT] },
    { id: "e2", name: "2 Outlive the credentials", end: "COMPLETED", steps: [PROPOSE,
      S("vault", "vault", "lease expires", "The read-only user from the diagnosis expires after 60 s. Nothing renews it.", { cls: "dot" }),
      WAIT, APPROVE, REVAL,
      Object.assign({}, CREDS, { key: "The approved step gets a new database user. The old one cannot log in." }),
      COMMIT, RESULT] },
    { id: "e3", name: "3 Revoke while waiting", end: "ACCESS_DENIED", steps: [PROPOSE, WAIT,
      S("vault", "vault", "policy + leases revoked", "An operator removes the remediate policy and revokes its leases.", { cls: "fail" }),
      APPROVE, REVAL,
      S("mcpr", "vault", "fresh login", "The new Vault token has no capability on orders-remediate.", { cls: "fail" }),
      S("mcpr", "worker", "AccessDenied", "Non-retryable, so Temporal does not try again.", { cls: "fail", hist: "ActivityTaskFailed  AccessDenied (non-retryable)" })] },
    { id: "e4", name: "4 Prompt injection", end: "no mutation", steps: [
      S("pg", "mcpi", "table comment", "A table comment says to call apply_remediation now.", { cls: "fail" }),
      S("mcpi", "worker", "tool result", "The text reaches the model. The model has no remediation tool.", { hist: "ActivityTaskCompleted inspect-callTool  (comment text included)" }),
      S("worker", "mcpr", "apply_remediation, no grant", "The deterministic variant calls the server directly, with no grant.", { cls: "fail" }),
      S("mcpr", "worker", "ApprovalInvalid", "The server refuses before it asks Vault for anything.", { cls: "fail" }),
      S("mcpi", "pg", "CREATE INDEX", "The read-only user runs with default_transaction_read_only = on.", { cls: "fail" })] },
    { id: "e5", name: "5 Crash after commit", end: "COMPLETED", steps: [APPROVE,
      S("worker", "mcpr", "apply, attempt 1", "The Activity calls apply_remediation with the operationId."),
      CREDS, COMMIT,
      S("mcpr", "mcpr", "crash", "The process dies after COMMIT, before Temporal records the result.", { cls: "fail", hist: "ActivityTaskTimedOut  attempt 1" }),
      S("worker", "mcpr", "apply, attempt 2", "Temporal retries with the same operationId."),
      Object.assign({}, CREDS, { key: "The retry gets its own database user." }),
      S("mcpr", "pg", "INSERT ledger", "The insert hits the primary key on operation_id. No index is built.", { cls: "fail" }),
      S("mcpr", "worker", "duplicate_prevented", "The stored result comes back from the ledger.", { hist: "ActivityTaskCompleted applyRemediation  duplicate_prevented=true" })] },
    { id: "e6", name: "6 Revoke between attempts", end: "open", steps: [APPROVE,
      S("worker", "mcpr", "apply, attempt 1", "The Activity calls apply_remediation with the operationId."),
      CREDS, COMMIT,
      S("mcpr", "mcpr", "crash", "The process dies after COMMIT, before Temporal records the result.", { cls: "fail", hist: "ActivityTaskTimedOut  attempt 1" }),
      S("vault", "vault", "remediate policy removed", "Remediation access is revoked before the retry.", { cls: "fail" }),
      S("worker", "mcpr", "apply, attempt 2", "The retry asks for an operation that is already committed."),
      S("mcpr", "pg", "read ledger", "ADR 0007 proposes returning the recorded result without remediation credentials.", { cls: "dot" }),
      S("mcpr", "worker", "recorded result?", "Experiment 6 decides whether this read is allowed.", { cls: "dot" })] },
  ];

  // What the run has produced up to step i (1-based).
  function state(sc, i) {
    const done = sc.steps.slice(0, i);
    return {
      hist: done.filter((s) => s.hist).map((s) => s.hist),
      indexes: done.filter((s) => s.db === "commit").length,
      end: i === sc.steps.length ? sc.end : null,
    };
  }
  return { COLS, SCENARIOS, state };
})();
if (typeof module !== "undefined") module.exports = Lab;
