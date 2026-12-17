### The life of one approved operation

The operation is fixed by a digest before anyone approves it. Every later check compares against that digest, so a changed operation needs a new approval.

![1. Proposed](04-life-of-an-operation-01.svg)

The model suggests. The server fixes the exact operation and its digest.

![2. Waiting](04-life-of-an-operation-02.svg)

Nothing has to run while it waits. That is why approval is a Signal.

![3. Signed](04-life-of-an-operation-03.svg)

The grant names one operation in one run. It is a decision, not a credential.

![4. Matched](04-life-of-an-operation-04.svg)

A grant for another operation is refused here, before any Activity runs.

![5. Revalidated](04-life-of-an-operation-05.svg)

Approval is not access. Access is checked again, now, with a fresh Vault login.

![6. Committed](04-life-of-an-operation-06.svg)

The ledger row and the index commit together, or not at all.

![7. apply](04-life-of-an-operation-07.svg)

The Activity can run twice. The index is built once.

<sub>.. · docs/architecture.md "Request lifecycle", ADR 0004 and ADR 0007</sub>
