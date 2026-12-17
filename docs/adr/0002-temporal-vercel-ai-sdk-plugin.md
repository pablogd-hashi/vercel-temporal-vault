# ADR 0002: Use `@temporalio/vercel-ai-sdk` for the agent loop

Date: 2026-12-17. Status: Accepted.

## Context
Model calls and MCP calls are non-deterministic and must not run in Workflow code directly. Temporal ships an official integration with the AI SDK. See [research section 2](../research.md#2-temporal-integration-with-the-ai-sdk).

## Decision
- Use `@temporalio/vercel-ai-sdk@2.0.0` (`AiSdkPlugin`, `temporalProvider`, `TemporalMCPClient`). Do not use the deprecated `@temporalio/ai-sdk` name.
- Use it only for the reasoning loop (inspection and diagnosis) and the structured proposal call.
- Calls that carry security decisions (`propose_remediation` canonicalisation, revalidation, `apply_remediation`, verification) are ordinary project Activities with explicit retry policies, invoked from Workflow code, never from model tool selection.
- Set `mcpConnectionIdleTimeout: 0` unless the per-request token `fetch` wrapper is proven to refresh tokens on reused connections.
- Do not use `temporal-agent-kit` (experimental, Python-centred server).

## Consequences
- Every prompt, model output, tool argument and tool result is in Event History. Credentials must therefore never enter those values (enforced by schema and canary tests).
- The plugin's default 10 s heartbeat applies to model Activities.
- We depend on a package released on 2026-11-17 (2.0.0). Breaking changes are tracked in `docs/progress.md`.

## Alternatives
- Hand-written Activities wrapping `generateText`: more control, more code, and the agent loop itself would then be one opaque Activity, losing per-step durability.
- Vercel Workflows / `WorkflowAgent`: not the technology under test.
