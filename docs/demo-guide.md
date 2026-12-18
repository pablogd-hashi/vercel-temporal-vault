# Demo guide

How to show the playground. The default scenario is Scenario 3, *Recover execution but deny access*: the agent's progress survives the loss of its Worker, but by the time it resumes, Vault no longer allows the change it was approved to make.

## Before you start

```bash
task lab         # playground with lab controls, http://localhost:3000
task lab-reset   # if a previous demo changed anything
```

Have two browser profiles open, or one private window: one signed in as `alice` (requester) and one as `bob` (approver and lab operator). Passwords are in `.env.local`.

The lab uses the scripted mock model by default, so the run is repeatable and makes no LLM call.

## The 90-second demo

1. **As alice, start an investigation.** The scenario defaults to Scenario 3. In about two seconds the timeline shows the agent inspecting the database through the MCP inspect server, each tool call with its own short-lived Vault credential, and the stage reaches *waiting for approval*.
   ![Waiting for approval](images/playground-1-waiting-for-approval.png)
2. **As bob, open the run and stop the Worker.** Confirm. The overview shows the Worker *stopped* while the Workflow is still *waiting for approval*. Point out the two are separate.
3. **Approve.** The approval card shows the exact operation, its digest and the measured plan, apart from what the model claimed. No Worker is running: Web reads the proposal from Event History, signs the grant, and Temporal records the Signal.
4. **Remove the remediation permission.** Confirm. The Vault remediation policy shows *denied*.
   ![Worker down, approval recorded](images/playground-2-worker-down-approved.png)
5. **Start the Worker.** Within a few seconds it replays history, the stage moves to *revalidating access*, the remediate server asks Vault what it may do, Vault says no, and the run ends *access denied*.
6. **Read the outcome panel.** Six checks, each with its evidence: approval recorded while the Worker was down, the Workflow resumed, Vault refused, no remediation credential issued, PostgreSQL unchanged, final state ACCESS_DENIED.
   ![Access denied](images/playground-3-access-denied.png)

The line to land: **durable execution kept the agent's progress; it did not keep its permission.** Authorisation is checked again at the moment of action, by Vault, not by the model or the frontend.

Finish with **Reset lab**.

## The longer demo (10 to 15 minutes)

Run the 90-second demo, then:

- **Open the run in the Temporal UI** (link in the overview). The payloads are Vault Transit ciphertext. The playground decrypts them with Web's Transit-only identity.
- **Expand timeline events.** Each one names its source (Temporal history, MCP server log, Worker log, Vault audit, PostgreSQL log, lab operator) and how it was joined to the run. Vault and PostgreSQL events are matched by lease hash or by time; they are marked so.
- **Scenario 1, Kill the Worker.** Same steps without the policy change. The run completes after recovery.
- **Lease versus policy (Scenario 4).** Use *Revoke all* on database leases during a run, then compare with removing the policy. Revoking a lease ends one credential; a retry gets a new one.
- **Stale authorisation (Scenario 5).** Disable the Worker's OAuth client, or remove bob's approver role, after a token or grant exists. The old token or grant keeps working until it expires (up to 300 s for tokens, 15 minutes for grants). This is a documented limitation and the lab does not hide it.
- **Prompt injection (Scenario 6).** *Inject* instructions into support ticket 501 and start a run. The deterministic model ignores them; with `task worker-ollama` a local model may follow them. Either way the model has no refund-issuing tool, and any proposal still needs a bound human approval.

## What not to claim

- Not exactly-once. The lab shows one committed change with more than one attempt, through a transactional ledger.
- Vault does not prevent prompt injection. It limits what a compromised or misled agent can reach.
- Not production-ready. Vault runs in dev mode, and lab mode must never be exposed beyond your machine.
