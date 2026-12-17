# ADR 0008: Configurable model provider, mock by default

Date: 2026-12-17. Status: Accepted.

## Decision
- `MODEL_PROVIDER` selects `mock` (default), `ollama` (a local model through Ollama's OpenAI-compatible API, added 2026-12-17), `gateway` (Vercel AI Gateway, `provider/model` strings), `anthropic` or `openai`. The Worker builds one `ProviderV4` and passes it to `AiSdkPlugin`.
- The mock provider is deterministic and scripted (`MockLanguageModelV4` from `ai/test`), so automated tests and CI make no paid calls.
- Real-model runs are opt-in (`LAB_REAL_LLM=true`) and used for behavioural experiments only (Experiment 0 and 4), never as the sole evidence for a security property.
- Provider keys live only in the Worker environment.

## Consequences
Real-model behaviour needs an API key from Pablo, or a local model. On 2026-12-17 Pablo chose a local model he already had: `qwen2:7b` through Ollama. See [Experiment 0 with a real model](../experiments/0-baseline-ollama/) and [Experiment 4 with a real model](../experiments/4-prompt-injection-ollama/).
