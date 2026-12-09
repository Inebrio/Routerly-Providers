# Provider Catalog Schema

## Root object

```
{ [providerKey: string]: ProviderEntry }
```

## ProviderEntry

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `endpoint` | string | Yes | Default base URL for this provider. Empty string for providers where the operator sets it per-deployment (azure, bedrock, vertex, custom). |
| `models` | ModelEntry[] | Yes | List of models. Newest first by convention. |

## ModelEntry

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | Yes | Exact model ID sent to the provider API. |
| `input` | number | Yes* | USD per 1M input tokens. *Absent together with `output` when no price is published; never write 0 for an unknown price. |
| `output` | number | Yes* | USD per 1M output tokens. *See `input`. Embedding models write `0`: they produce no output tokens. |
| `cache` | number | No | USD per 1M cached input tokens (prompt cache read). |
| `cacheWrite` | number | No | USD per 1M cache-write input tokens (Anthropic only). |
| `contextWindow` | number | No | Maximum context size in tokens. |
| `deprecated` | boolean | No | If true, hidden from new project creation. Existing configs still work. |
| `capabilities` | object | No | Capability flags. See table below. |
| `stripParams` | string[] | No | Request body parameter names to remove before forwarding to this model (e.g. `["temperature"]` for models that reject it). Only list params the model explicitly rejects with a 400. |
| `pricingTiers` | PricingTier[] | No | Tiered pricing overrides. |
| `pricingSchedule` | PriceWindow[] | No | Time-of-day prices: while a window is active its prices replace `input`/`output`/`cache`. Read by Routerly 0.6.2 and later. |

## ModelCapabilities

All flags are optional booleans. **An absent flag means unknown, never "false"**: a flag is written
only when an official source (provider documentation, model card, pricing or models page) states it
for that exact model, and every written value (true or false) must have an entry in
`capabilities-sources.json` (see below). Never infer a flag from the model name or from a sibling model.

| Flag | Description |
|------|-------------|
| `embedding` | Model produces embedding vectors (not chat completions). Written as `true` for embedding models. |
| `thinking` | Model supports extended/chain-of-thought reasoning (Anthropic `thinking` blocks, OpenAI `reasoning_effort`, reasoning-only models). |
| `vision` | Model accepts image inputs in the messages array. |
| `functionCalling` | Model supports the tool/function-call protocol (this is the "tools" capability; the catalog uses the name Routerly reads). |
| `json` | Model supports JSON mode or structured outputs (`response_format` `json_object` / `json_schema` or the provider equivalent). |
| `decision` | Decision model (answers predefined questions, cannot serve chat). Routerly derives it from the provider: the catalog does not declare it, and the check fails if a model does. |

Adding a flag: add the row here (the first column is read by the catalog tooling), then fill it per
model with sources. Routerly versions that do not read a flag receive catalog files without it.

## capabilities-sources.json

Sidecar file, not read by Routerly. One entry per capability value of the `next` file; the daily job keeps it in step with the catalog:

```json
{ "<providerKey>": { "<modelId>": { "<flag>": { "value": true, "source": "https://…", "checked": "YYYY-MM-DD" } } } }
```

`value` must equal the value in the catalog, `source` is the https page that states it, `checked`
is the date it was read. Check everything with `node scripts/check-capabilities.mjs [catalog.json] [sources.json]`
(defaults: the `next` file of `index.json`, which holds every sourced value); it fails on unknown flags, non-boolean values,
derived flags, values without a source, and sources without a value. Deprecated models are exempt from the missing-source rule.

### contextWindow sources

Every active chat model (not deprecated, not embedding) must carry `contextWindow` in the catalog. Its official source goes in the same sidecar under the key `contextWindow`:

```json
{ "<providerKey>": { "<modelId>": { "contextWindow": { "value": 1000000, "source": "https://…", "checked": "YYYY-MM-DD" } } } }
```

If no official page states the figure, leave `contextWindow` out and write `{ "unavailable": "<why>", "checked": "YYYY-MM-DD" }` instead; never copy the value of a sibling model or alias. The same script fails on a chat model with neither, on a value that differs from the source, and on a non-https source. Routerly treats a missing value as "unlimited" (policy `context`), so an `unavailable` entry is a known gap, not a fix.

## PricingTier

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `metric` | string | Yes | `"context_tokens"` — threshold is measured in total context tokens. |
| `above` | number | Yes | Threshold. Tier applies when the metric exceeds this value. |
| `input` | number | Yes | Override input price above threshold. |
| `output` | number | Yes | Override output price above threshold. |
| `cache` | number | No | Override cache price above threshold. |

## PriceWindow

Same shape Routerly stores on a model (`cost.pricingSchedule`), so field names differ from the model entry.
Windows of one model share one timezone and must not overlap; outside every window the model's base price applies.
A model with `pricingTiers` needs `pricingTiers` (same shape as Routerly's, `inputPerMillion`/`outputPerMillion`) in every window.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `label` | string | No | Name of the window (e.g. `"off-peak"`). |
| `days` | string[] | No | Days the window starts on: `mon`..`sun`. Absent = every day. |
| `from` | string | Yes | Local start `HH:MM`, included. |
| `to` | string | Yes | Local end `HH:MM` or `24:00`, excluded. `from` > `to` crosses midnight. |
| `timezone` | string | Yes | IANA timezone, e.g. `"UTC"`. |
| `inputPerMillion` | number | Yes | USD per 1M input tokens in the window. |
| `outputPerMillion` | number | Yes | USD per 1M output tokens in the window. |
| `cachePerMillion` | number | No | USD per 1M cached input tokens in the window. |
| `cacheWritePerMillion` | number | No | USD per 1M cache-write tokens in the window. |

---

## Official pricing sources

Each row is the official page that states the prices and models of the provider. Every value is read there, never from memory.

| Provider | URL |
|----------|-----|
| OpenAI | https://developers.openai.com/api/docs/pricing |
| Anthropic | https://platform.claude.com/docs/en/about-claude/pricing |
| Google Gemini | https://ai.google.dev/gemini-api/docs/pricing |
| Mistral | https://docs.mistral.ai/inference/pricing |
| Cohere | https://docs.cohere.com/docs/models |
| xAI | https://docs.x.ai/developers/models |
| DeepSeek | https://api-docs.deepseek.com/quick_start/pricing |
| Groq | https://console.groq.com/docs/models |
| Together | https://docs.together.ai/docs/serverless-models |
| Perplexity | https://docs.perplexity.ai/docs/getting-started/pricing |
| Fireworks | https://fireworks.ai/pricing |
| Cerebras | https://www.cerebras.ai/pricing |
| AWS Bedrock | https://aws.amazon.com/bedrock/pricing/ |
| Google Vertex | https://cloud.google.com/vertex-ai/generative-ai/pricing |
| Azure OpenAI | https://azure.microsoft.com/pricing/details/cognitive-services/openai-service/ |
| Ollama Cloud | https://ollama.com/api/tags (models, capabilities). Per-token prices: the model page https://ollama.com/library/<model> or its cloud tag page (`<model>:cloud`, `<model>:<size>-cloud`); a dated tag with the same digest has the same price. Where a page lists Peak and Off-Peak rates, the catalog records Peak, so a cost is never underestimated. https://ollama.com/pricing lists plans only. No price is published, and none is recorded, for `nemotron-3-nano:30b`, `minimax-m2.7` and `mistral-large-3:675b`; the last two are retired (`deprecated: true`) |
| DeepInfra | https://api.deepinfra.com/v1/openai/models (models, prices, context, tags); model pages https://deepinfra.com/<model id>. The billed price is the list price `x (1 - discount)` of the model's `metadata.discount` (promotional pricing, shown on the model page) |
| zerogpu | https://api.zerogpu.ai/v1/models (models, prices per token, context, capabilities); route per model: https://docs.zerogpu.ai/api-reference/models/<slug>.md (slug = name with dots replaced by dashes) |
