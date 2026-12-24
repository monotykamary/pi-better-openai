# pi-better-openai

A pi extension for OpenAI subscription workflows: fast mode, usage visibility, realtime voice, footer polish, custom Codex pets, and image generation through `openai-codex` auth.

## Install

Requires Node.js 22.19.0 or newer.

Install from GitHub:

```bash
pi install git:github.com/monotykamary/pi-better-openai
```

Or install from npm:

```bash
pi install npm:@monotykamary/pi-better-openai
```

The npm package ships prebuilt JavaScript. Git installs and local checkouts also
work without a build. Run `bun run build` after editing TypeScript if your local
checkout already has a `dist/` directory, or remove `dist/` to load source again.

## Authentication

Pi 1.0.2 supports **Sign in with ChatGPT** under `/login openai`, using the native Responses API at `api.openai.com`. Select `/model openai/gpt-6-astra` (or `openai/gpt-6.1-sol`) for that subscription login or an OpenAI API key; the extension preserves pi's native authentication and transport. Standard/Fast tier overrides work with both login methods on supported models.

Pi labels `openai-codex` **legacy**, but this extension's usage polling, banked resets, image generation, web search, and live voice still call separate `chatgpt.com/backend-api` endpoints. They require the legacy Codex login, not the new direct-OpenAI OAuth grant. Credentials are never copied or substituted between providers.

For both subscription chat and Codex backend features in one session:

```text
/login openai
/login openai-codex
/model openai/gpt-6.1-sol
```

Keep the `openai/*` chat model selected: images, web search, live voice, usage, and banked resets still use the independently logged-in Codex account. The usage widget labels its quota **Codex Usage** and includes banked-reset counts; confirmed and automatic redemptions target that Codex account, which may differ from your OpenAI login.

1. For those backend features, also run `/login openai-codex`. You can keep an `openai/*` model selected.
2. Inspect the Codex account's usage with `/openai-usage`, or open `/openai-settings` and check **Diagnostics**. While using `openai/*`, the footer labels it **Codex Usage**: it is not verified against your active OpenAI login and could belong to a different account. For your OpenAI subscription, check [ChatGPT usage](https://chatgpt.com/settings/usage).
3. The extension reads auth from pi's agent auth store, normally `~/.pi/agent/auth.json`. Do not copy, paste, or commit values from this file.
4. If `PI_CODING_AGENT_DIR` is set, the auth store, global extension config, and global generated-image directory use that agent directory instead of `~/.pi/agent`. A leading `~/` is expanded to your home directory.
5. When [pi-multiprovider](https://github.com/monotykamary/pi-multiprovider) 0.8.0+ pools several `openai-codex` accounts, the session's active **Codex** account (chosen with `/switch-account`) is resolved first for usage display, banked resets, image generation, web search, and live voice; the usage widget refreshes on Codex account switches and session restores. An independently selected `openai` account does not select the Codex backend account. Without that extension, credential resolution is unchanged.

### Subscription chat with API-billed Decisions

Keep your subscription login under `/login openai`. Store an independent OpenAI API key using **`/login openai-decisions`**, then select the classifier:

```text
/model openai/gpt-6-astra
/login openai-decisions
/openai-decisions use openai-decisions/gpt-6-luna
```

Enter the API key only in Pi's secret login prompt. Pi stores it under the separate `openai-decisions` credential entry in its auth store (normally `~/.pi/agent/auth.json`), leaving `openai` OAuth untouched. Do not put the key in this extension's config or commit it to the workspace.

Alternatively, provide `OPENAI_DECISIONS_API_KEY` through your shell or secret manager before launching Pi; `OPENAI_API_KEY` is a fallback. A stored `openai-decisions` key takes precedence over both environment variables. The `openai` OAuth credential does not shadow this independent provider's key.

Chat continues to use subscription OAuth; only explicitly requested Decisions calls use API billing. The separate provider has no chat/image models, no OAuth login, and never borrows `openai` or `openai-codex` credentials. If its key is missing, classification fails instead of falling back to subscription auth. `/openai-decisions off` disables the optional tool; direct codemode/Fabric calls remain independently available.

Do **not** use `--api-key` for this split: it would switch the selected chat provider to API billing. Ultrafast chat remains API-key-only and is not enabled by configuring the separate Decisions key.

## Features

- GPT-6.3 Astra and GPT-6.2 Astra/Sol model fallbacks for native `openai` and legacy `openai-codex`, alongside existing Terra, Astra, Sol, and Daybreak models.
- Standard, Fast, and capability-gated Ultrafast service tiers via `/openai-tier` or `/openai-settings`.
- Native OpenAI Decisions (`openai-decisions/gpt-6-luna` for separate API billing, or `openai/gpt-6-luna`) through Pi's classifier API, codemode, and pi-fabric; optional bounded `openai_decide` tool also supports Jev.
- OpenAI subscription usage display via `/openai-usage` and the footer.
- Interactive settings picker via `/openai-settings`.
- Footer customization for model, thinking, fast mode, usage, and token/cost context.
- OpenAI image generation/editing through the `openai_image` tool and `/openai-image` command.
- [Sound generation](#sound-generation) through the optional `openai_sound` tool and `/openai-sound` command.
- Live web search through the `openai_websearch` tool and `/openai-websearch` command, backed by the ChatGPT Codex search backend.
- Codex-backed realtime voice through `/live`, with an animated microphone waveform and coding-task delegation into the active pi session.
- Animated Codex custom pets rendered in the Better OpenAI footer.
- Commands:
  - `/openai-tier [standard|fast|ultrafast]` shows or selects the requested service tier.
  - `/openai-decisions [models|use provider/model|off]` inspects or configures typed decisions.
  - Both commands offer argument autocomplete; after `/openai-decisions use `, suggestions come from the current classifier catalog (including models without credentials). Completing an argument does not enable tools, make API requests, or change settings.
  - `/openai-image <prompt>` generates an image directly.
  - `/openai-websearch <query>` searches the web and inserts the cited answer into the session.
  - `/live` starts or stops realtime voice mode. `Ctrl+Shift+L` is the keyboard toggle.
  - `/pets [help|list|wake [slug]|tuck|select <slug>]` renders or manages custom pets from `${CODEX_HOME:-~/.codex}/pets`.
  - `/openai-usage` shows current OpenAI subscription usage.
  - `/openai-resets` inspects and manually redeems a banked Codex reset.
  - `/openai-settings` opens settings, diagnostics, and config details.

## Shared quota polling

Pi sessions using the same agent directory and Codex account share background requests, including at startup. Usage follows each session's `usage.refreshIntervalMs` (default 60 seconds); banked reset credits refresh every five minutes. A session joining partway through an interval uses the existing snapshot until it expires. `/openai-usage` still requests fresh data, and automatic redemption always rechecks the selected credit directly with Codex.

The local cache lives in `$PI_CODING_AGENT_DIR/pi-better-openai/quota-cache` (default `~/.pi/agent/pi-better-openai/quota-cache`). Files are keyed by a hash of the account ID and contain usage snapshots or parsed credit details, not login tokens or raw API responses. If the cache is unavailable, sessions poll independently.

## Banked resets

Unused banked Codex resets **auto-redeem by default, 10 minutes before expiry**, while an interactive pi session is running and Codex credentials are available. Starting pi within that final ten-minute window also triggers the check; expired credits are skipped. This runs independently of the usage display and current model. The reset picker and confirmation show each credit's actual local auto-redemption date and time (expiry minus ten minutes) beside its expiry. Disable **Auto-redeem banked resets** in `/openai-settings` or set `usage.autoRedeemBankedResets` to `false` to opt out.

For safety, each attempt targets one explicit, freshly checked credit ID, with no fallback to another credit and no automatic retry after a consume request (including errors or `nothing_to_reset`). A persistent per-account guard permits at most one redemption attempt in ten minutes across pi sessions sharing the same agent directory; manual redemption uses the same guard. Automatic reservations recheck the ten-minute eligibility window while holding an exclusive filesystem lock, and attempted credit IDs remain blocked even after later redemptions or restarts. Simultaneously expiring credits are not drained, and later credits wait for their own final ten-minute window. Reservations live under `$PI_CODING_AGENT_DIR/pi-better-openai/reset-redemptions` (default `~/.pi/agent/pi-better-openai/reset-redemptions`); unreadable state or an orphaned lock blocks redemption rather than risking a duplicate. Update/restart all pi instances to use the current guard. Separate machines/agent directories cannot coordinate this local guard; instances using the same account should share an agent directory.

Pi must remain running and awake; this is not an OS-level scheduled task. No eligible usage window or unavailable credentials can prevent redemption.

## Configuration

The extension reads JSON config from two locations:

- Project config: `.pi/extensions/pi-better-openai.json`
- Global config: `$PI_CODING_AGENT_DIR/extensions/pi-better-openai.json`, defaulting to `~/.pi/agent/extensions/pi-better-openai.json`

Project overrides global. Global values fill fields omitted by the project file. Invalid enum values are ignored, and numeric settings are clamped to safe ranges.

Default supported models:

```json
[
  "openai/gpt-5.4",
  "openai/gpt-5.5",
  "openai/gpt-6-astra",
  "openai/gpt-6.1-sol",
  "openai/gpt-6.1-terra",
  "openai/gpt-6-sol",
  "openai/gpt-6-luna",
  "openai-codex/gpt-6-astra",
  "openai-codex/gpt-6.1-sol",
  "openai-codex/gpt-6.1-terra",
  "openai-codex/gpt-6-sol",
  "openai-codex/gpt-6-luna",
  "openai-codex/gpt-5.6-sol",
  "openai-codex/gpt-5.6-terra",
  "openai-codex/gpt-5.6-luna",
  "openai-codex/gpt-5.4",
  "openai-codex/gpt-5.5"
]
```

Example config:

```json
{
  "persistState": true,
  "notifyOnModelSwitch": true,
  "serviceTier": "standard",
  "decisions": {
    "enabled": false,
    "model": "",
    "timeoutMs": 10000
  },
  "usage": {
    "enabled": true,
    "refreshIntervalMs": 60000,
    "showOnlyOnSubscriptionModels": true,
    "showResetTimes": true,
    "autoRedeemBankedResets": true
  },
  "footer": {
    "mode": "status"
  },
  "image": {
    "enabled": true,
    "defaultModel": "gpt-image-2.6",
    "defaultSave": "project",
    "outputFormat": "png",
    "timeoutMs": 180000
  },
  "live": {
    "enabled": true,
    "voice": "sol"
  },
  "pets": {
    "enabled": false,
    "slug": "",
    "placement": "inline-right",
    "state": "idle",
    "thinkingState": "review",
    "toolState": "running",
    "failedToolState": "failed",
    "idleEmotes": true,
    "idleEmoteIntervalMs": 30000,
    "sizeCells": 10
  }
}
```

Setting `image.enabled`, `websearch.enabled`, or `decisions.enabled` to `false` hides that tool and removes its system-prompt guidance, including from pi-fabric capture. Changes in `/openai-settings` or `/openai-decisions` apply immediately; use `/reload` after editing config files manually. Configuration commands remain available.

## Service tiers

`/openai-tier fast` requests `service_tier: "priority"`. `/openai-tier standard` explicitly requests `"default"`, clearing an inherited Fast/Ultrafast request tier on OpenAI providers. Legacy disabled configurations without an explicit tier leave payloads untouched. The legacy `/fast` command and `--fast` flag have been removed; use `/openai-tier fast` or `/openai-tier standard` instead.

`/openai-tier ultrafast` explicitly opts into premium API pricing over the Responses API. Supported models are `openai/gpt-6.2-astra`, `openai/gpt-6.2-sol`, `openai/gpt-6-astra`, and `openai/gpt-6.1-sol`. GPT-6.2 Astra/Sol cost **3x Standard through February 28, 2027**, then **6x starting March 1, 2027 (Pacific time)**; the older models cost **6x Standard**. All four support the documented global (`https://api.openai.com/v1`) and US (`https://us.api.openai.com/v1`) endpoints. Only GPT-6.1 Sol also supports the EU endpoint (`https://eu.api.openai.com/v1`); GPT-6.2 Ultrafast is not available there. Other regional endpoints, custom proxies, other models, and legacy `openai-codex` remain unsupported. OpenAI subscription OAuth can request Ultrafast directly with the same command, without a separate setting or plan check. This does not promise account entitlement or available rate limits. Unsupported selections remain requested but inactive; the extension does not inject a lower-tier fallback or retry a rejected request.

For subscription OAuth, just run `/openai-tier ultrafast`. There is no additional opt-in, plan-price check, or subscription warning. OpenAI determines account entitlement and whether to honor the requested tier. Responses may report `default` even when measured throughput is faster; requesting a tier does not guarantee acceleration or a particular billing treatment. Rejected requests are not automatically retried at another tier.

The footer shows `fast` or `ultrafast` only when supported by the current model. Diagnostics distinguish the requested tier and last injected payload from server-confirmed service or billing. **Pi's host cost estimates may omit the Ultrafast premium**; use OpenAI billing for actual charges. The host's native transport is preserved; WebSockets are recommended by OpenAI but HTTP is also supported. See [Ultrafast documentation](https://developers.openai.com/api/docs/guides/ultrafast-mode) and [pricing](https://developers.openai.com/api/docs/pricing?latest-pricing=ultrafast).

`serviceTier` takes precedence over legacy `desiredActive`/`active` within each config layer; project state still overrides global state. `persistState: false` keeps tier changes session-only. `supportedModels` overrides the Fast allowlist, not Ultrafast capabilities. Unknown config fields and customized model lists are preserved.

## Typed decisions

OpenAI's [Decisions API](https://developers.openai.com/api/docs/guides/decisions) is generally available as the native classifier `openai/gpt-6-luna`, **not a chat-completion fallback**. Pi 1.1.0 ships the adapter, including native codemode image classification. This extension supplies a compatibility implementation only when the host lacks one; a built-in Decisions adapter always wins. Native OpenAI chat models, authentication, and transport are preserved.

Use an **OpenAI API key** via `/login openai-decisions`, `OPENAI_DECISIONS_API_KEY`, or `OPENAI_API_KEY`. The classifier-only `openai-decisions` provider keeps that credential separate from `/login openai` subscription OAuth. It reuses the host Decisions adapter and metadata, with compatibility support on older hosts. The original `openai/gpt-6-luna` route still requires API-key authentication on `openai` itself; its stored OAuth takes precedence over environment keys. No credentials are copied between providers. Catalog presence does not guarantee account entitlement.

The optional `openai_decide` tool is disabled by default and never chooses a provider automatically. To enable it:

```text
/openai-decisions models
/openai-decisions use openai-decisions/gpt-6-luna
```

Jev also works: select `typesafe/jev-latest` and configure `TYPESAFE_API_KEY` through Pi. The model list shows registered classifiers, not guaranteed credentials or entitlement. `/openai-decisions use` saves the selected model and enables decisions in the active project/global config; `/openai-decisions off` disables requests. These settings are independent of service-tier persistence. Provider-qualified IDs containing further slashes, such as `openrouter/typesafe/jev-1.13`, are supported when registered by the host. Prefer pinned versions for stable evaluations.

### Native codemode and pi-fabric

The same classifier is available through `models` in Pi's codemode and pi-fabric's `fabric_exec` (`tools.models` is a Fabric alias). These are direct native-model calls: they do **not** depend on `decisions.enabled` or use the optional tool's size/deadline limits. Disabling `openai_decide` does not disable the classifier catalog or direct model calls. Enable Pi codemode with `"defaultTools": ["+codemode"]`; Fabric users can use their existing execution tool.

```js
const available = await models.getAvailableOfType("classifier", "openai-decisions");
const model = available.find((m) => m.id === "gpt-6-luna");
if (!model) return "Configure an OpenAI API key with Decisions access.";
const result = await models.classify(model, {
  state: { message: "The deployment worked." },
  questions: {
    approved: {
      type: "bool",
      instructions: "Does the message approve the result?",
      criteria: { true: "Approval", false: "No approval" },
    },
  },
});
if (result.stopReason !== "stop") return result.errorMessage;
return result.answers;
```

Native requests also accept `images: [{ type: "image", data: "<base64>", mimeType: "image/png" }]` beside `state` and `questions` (at most 128). The adapter performs no file reads or remote-image fetches; supply inline PNG/JPEG/GIF/WebP data. Older Fabric builds must support `NativeClassifierContext.images`; otherwise use text or upgrade Fabric. The bounded `openai_decide` wrapper remains JSON-state-only.

Pi maps `bool` to OpenAI `predicate`, labeled `choice` criteria to options, and ordered `score` criteria to levels. Scores are expected zero-based level indices, not probabilities. Refusals fail with `stopReason: "error"`; billed usage is retained. Native calls follow provider HTTP retries (default two, never retrying 504); the optional tool explicitly disables retries and applies its own deadline.

Decisions pricing starts at **$0.10 per million input tokens**, with no output/cache charges. Catalog long-context pricing doubles input above 272K tokens; regional premiums and actual billing may differ. See the [integration status](plans/devday-integration.md).

### Optional bounded tool

Example tool input:

```json
{
  "state": { "testFailure": "connection to local test database timed out" },
  "questions": {
    "route": {
      "type": "choice",
      "instructions": "Classify the failure for human review.",
      "criteria": { "environment": "Environment problem", "code": "Code defect" }
    }
  }
}
```

- `state`: JSON object; send only the necessary context, never credentials or the entire session.
- `questions`: 1–32 named questions. `choice` uses 2–64 labeled criteria; `bool` uses `true`/`false` criteria; `score` uses 2–64 ordered criteria. Pi maps boolean questions to OpenAI's `predicate` or Jev's `noul` representation.
- Total input is capped at 64 KiB. `decisions.timeoutMs` defaults to 10000 and is clamped to 1000–60000. Cancellation/deadlines abort the provider request; there are no automatic retries. A timed-out upstream request may still incur charges.
- Results have `status: "ok"`, provider/model provenance, and typed `answers`; errors have `status: "error"` and mark the tool failed. Structured output is available to programmatic callers. Provider error text is withheld to prevent credential/state leakage.
- Probabilities and confidence remain uncertain judgments; scores retain their provider-specific scale. No claim of cross-provider calibration is made. Decisions never authorize tools, execute commands, change the active model, or start background polling.
- Reported classifier token usage/cost is included in tool results and the Better OpenAI footer. Missing usage or catalog pricing is not evidence that a request was free.

## GPT-6.3 Astra

Select [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) with your existing OpenAI login.

```text
/reload
/model openai/gpt-6.3-astra
```

Fast mode is supported. Ultrafast stays inactive. The native fallback uses a 1,050,000-token context window, a 128,000-token output limit, and the same Standard text rates as GPT-6.2 Astra below.

For legacy Codex, use `/model openai-codex/gpt-6.3-astra` after `/login openai-codex`. The extension uses a conservative 272K context window until Pi supplies model metadata. Access depends on your account.

### Persistent reasoning (beta)

With GPT-6.3 Astra selected, run `/openai-persistent on` before sending your task. Use `/openai-persistent` to check status and `/openai-persistent off` to restore Pi’s chosen thinking level. The mode defaults to off and resets when you switch models or providers, change sessions, or reload the extension.

[Persistent reasoning](https://developers.openai.com/api/docs/guides/persistent-reasoning) gives Astra up to 24 hours per turn, including tool waits. Long runs can increase usage and cost. The extension supplies the hosted clock and replaces fixed reasoning effort while keeping the selected service tier. Pi must stay running. Normal client timeouts still apply.

The extension keeps clock and deadline items in memory across tool calls using Pi’s `provider_stream_event` hook (tested with Pi 1.9.1). Restarting Pi or compacting away the associated history can lose that timing information. Both `openai` and legacy `openai-codex` send the beta request when enabled. Availability depends on your endpoint and account.

## GPT-6.2 Astra and Sol

[OpenAI's announcement](https://openai.com/index/introducing-gpt-6-2-astra-sol/) introduces `gpt-6.2-astra` and `gpt-6.2-sol`. Reload the extension and select either model using your existing OpenAI login:

```text
/reload
/model openai/gpt-6.2-astra
/model openai/gpt-6.2-sol
```

The extension supplies missing entries without replacing native authentication, Responses transport, classifiers, or host catalog metadata. Both models accept text/images, with a 1.05M context window and 128K maximum output. `off` is disabled because `none` is rejected; Pi's `minimal` maps to `low`.

Published Standard prices per million tokens ([Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra), [Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol)):

| Model         | Input | Output | Cached input | Cache write (30m) |
| ------------- | ----: | -----: | -----------: | ----------------: |
| GPT-6.2 Astra |    $8 |    $40 |        $0.40 |               $10 |
| GPT-6.2 Sol   |    $2 |    $10 |        $0.10 |             $2.50 |

Above 272K input tokens, input/cache rates double and output rates increase by 1.5x for the full request. Fast is included in the default allowlist; existing customized model lists remain unchanged. Ultrafast supports only the global/US OpenAI Responses endpoints for these models; see [Service tiers](#service-tiers) for promotional pricing and limitations.

Legacy `openai-codex/gpt-6.2-astra` and `openai-codex/gpt-6.2-sol` entries use a conservative 272K context fallback until authoritative Codex metadata is available. They need their own `/login openai-codex` and do not enable Ultrafast. Catalog registration does not establish account entitlement; these entries are covered by offline regression tests, not a successful live generation test.

GPT-6.2 can discard persisted reasoning after edits to conversation history. Follow the [migration guide](https://developers.openai.com/api/docs/guides/latest-model?model=gpt-6.2-astra): preserve the conversation prefix and append new instructions rather than rewriting prior messages.

## GPT-6 Cyber

The official model ID is **`gpt-6-cyber`**, exposed here as **`openai/gpt-6-cyber`**. After reloading the extension, select it with:

```text
/reload
/model openai/gpt-6-cyber
```

[OpenAI's model documentation](https://developers.openai.com/api/docs/models/gpt-6-cyber) requires **Daybreak Red access and approval for your organization**. Use the credentials and project provisioned for that access. The extension preserves Pi's native OpenAI authentication and Responses transport; appearing in the picker does not prove entitlement, and a normal ChatGPT subscription alone does not establish access.

**Live validation status:** the tested ChatGPT subscription route rejected this model, and the tested API project returned `model_not_found`. No successful live Cyber response has been verified for this release. Configure an API key from a project approved for GPT-6 Cyber; do not assume the existing ChatGPT login grants access.

The fallback declares text/image input, a 1.05M context window, and 128K maximum output. Published standard short-context prices per million tokens are $20 input, $100 output, $2 cached input, and $25 for 30-minute cache writes. Fallback cost estimates use these short-context rates; do not treat them as verified long-context billing. Extended reasoning levels (`xhigh`/`max`) remain disabled until model-specific support is confirmed. Host catalog metadata takes precedence when available.

Follow the [Daybreak setup guide](https://developers.openai.com/api/docs/guides/daybreak#set-up-gpt-6-cyber) for project access, SSO/MFA, IP allowlisting, and any required request settings, including a stable pseudonymous safety identifier. This model registration does not inject or override access-program selections or safety identifiers.

This is a separate model entry: the extension does **not** rename or redirect `gpt-daybreak-red-latest`. It does not add an unverified `openai-codex/gpt-6-cyber` fallback or enable Fast/Ultrafast by default for Cyber.

## GPT-6.1 Terra and model fallbacks

After `/reload`, select `/model openai/gpt-6.1-terra` with your existing `/login openai` subscription or API key. The extension adds Terra when it is missing from the host catalog, without replacing native transport, authentication, other chat models, or classifiers. Host catalog metadata takes precedence. Model visibility does not guarantee account entitlement.

The [GPT-6.1 Terra model documentation](https://developers.openai.com/api/docs/models/gpt-6.1-terra) specifies text/image input, a 1.05M context window, 128K maximum output, and reasoning levels `none`, `low`, `medium`, `high`, `xhigh`, and `max`. Pi maps `off` to `none` and `minimal` to `low`. Standard per-million-token prices are $1 input, $5 output, $0.05 cached input, and $1.25 cache writes (30-minute retention), with published long-context multipliers above 272K input tokens. `/openai-tier fast` is supported; Terra is not enabled for Ultrafast.

The legacy `/model openai-codex/gpt-6.1-terra` fallback uses a conservative 272K context window until the host publishes Codex-specific metadata. It requires its own `/login openai-codex`; a successful direct OpenAI subscription request does not verify Codex entitlement. Other chat fallbacks below remain scoped to that legacy provider.

The extension adds `gpt-6.3-astra`, `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-daybreak-blue-latest`, and `gpt-daybreak-red-latest` to the built-in `openai-codex` provider without requiring local `models.json` entries. Existing built-in models remain available, and metadata from pi's live catalog takes precedence when pi publishes an official entry with the same ID.

The GPT-6.1 Sol fallback uses Codex's conservative 272K context default, 128K output limit, and published short/long-context pricing. It maps Pi's `minimal` level to `low` and disables `off`; the model does not accept `none` or `minimal` reasoning efforts. See [model documentation](https://developers.openai.com/api/docs/models/gpt-6.1-sol) and the [upstream Codex catalog change](https://github.com/openai/codex/commit/b1e72963c3b71a9265a551e54beff078384efed9).

Daybreak models require separate OpenAI approval and provisioning. pi currently exposes reasoning levels through `max`; Codex's `ultra` automatic-delegation mode is not a pi thinking level.

## Live voice

Run `/live` or press `Ctrl+Shift+L` to open the realtime voice panel. `Ctrl+L` remains pi's model selector, so the extension deliberately uses the shifted chord. While live mode has focus:

- `Space` toggles microphone mute.
- `Escape`, `Ctrl+C`, or `Ctrl+Shift+L` ends the call.
- The waveform reacts to microphone RMS level and the panel footer shows connecting, listening, working, speaking, muted, or error state.
- Streaming speech transcripts stay in the live panel. Coding and repository requests are delegated into the current pi agent session; normal tool and assistant output continues in the transcript, and the final result is spoken back through the live session.

Choose the spoken voice under **Live voice** in `/openai-settings`. Supported values are `arbor`, `breeze`, `cove`, `ember`, `juniper`, `maple`, `sol`, `spruce`, and `vale`.

Live mode requires interactive TUI mode, microphone/speaker access, `openai-codex` OAuth, and one of these native targets: macOS arm64/x64, Linux arm64/x64, or Windows x64. Standard `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, and `NO_PROXY` settings are honored for signaling and sideband traffic. Audio/WebRTC uses the MIT-licensed native platform packages from [`can1357/oh-my-pi`](https://github.com/can1357/oh-my-pi). The adapted implementation is attributed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). On macOS, launchd-managed LocalTerm users should rerun `localterm install` after upgrading LocalTerm and allow its microphone prompt.

Under **Live voice → Live model** in `/openai-settings`, choose the model requested on the next call. The default is `gpt-live-1.2-codex`, an experimental identifier. [OpenAI announced GPT-Live-1.2 for Codex](https://openai.com/index/introducing-gpt-live-1-2/) without specifying its subscription model ID. If the service rejects a selection, select `gpt-live-1.1-codex` or the previous default `gpt-live-1-codex` and restart `/live`. Diagnostics show the requested ID, which may differ from the underlying model.

Live calls use Codex Desktop's experimental Quicksilver protocol and support audio only. Upstream protocol or entitlement changes may temporarily break it.

## Image generation

The default model is `gpt-image-2.6` through legacy `/login openai-codex` subscription auth. Explicitly configured image models are preserved; `gpt-image-2.5` and `gpt-image-2` remain available in settings.

Use the command for quick generation:

```text
/openai-image draw an otter reading a terminal
```

Agents can call the `openai_image` tool directly. Supported parameters:

- `prompt` (required): pass the user's image wording verbatim.
- `action`: `auto`, `generate`, or `edit`. `auto` uses the edit endpoint when `images` are supplied; explicit `edit` requires images, while explicit `generate` does not accept them.
- `images`: up to five distinct project-local reference/edit image paths. Paths must stay inside the current workspace and point to readable PNG, JPEG, WebP, or GIF files; each file is limited to 20 MB and the combined input to 50 MB.
- `model`: GPT Image model override for the standalone Codex Images API, for example `gpt-image-2.6`, `gpt-image-2.5`, or `gpt-image-2`. Values outside the `gpt-image-` family, including legacy Responses chat models, are replaced with the configured default image model.
- `outputFormat`: `png`, `jpeg`, or `webp`. Codex returns PNG and the extension converts other formats locally.
- `save`: `project`, `global`, `custom`, or `none`.
- `saveDir`: required for `save: "custom"` unless `PI_IMAGE_SAVE_DIR` is set.

Save modes:

- `project` writes to `.pi/generated-images/` in the current project.
- `global` writes to the agent `generated-images` directory, normally `~/.pi/agent/generated-images/` or `$PI_CODING_AGENT_DIR/generated-images/`.
- `custom` writes to `saveDir` or `PI_IMAGE_SAVE_DIR`; relative paths are resolved from the current project.
- `none` returns the image without saving it.

The repository ignores `.pi/`, so generated images and local config should not be committed.

## Sound generation

Use a signed-in `codex` CLI on your PATH with OpenAI’s **Sound** plugin enabled. Run `/openai-sound status` in Pi to check tool discovery without generating a clip. Enable **Sound → Sound tool** in `/openai-settings` or set `"sound": { "enabled": true }` in the extension config. Generation is off by default.

```text
/openai-sound 2.5s a wooden door clicking shut
/openai-sound 30s steady rain on a metal roof
/openai-sound 15s original instrumental jazz with brushed drums
```

The agent tool `openai_sound` takes a `prompt` and optional `seconds` (default 10, range 0.1–180 in steps of 0.1). Each request generates one clip. Speech, voice management, extending clips and mixing tracks are outside this release.

Pi returns the WAV path under `.pi/generated-audio/clip-*/`. Keep the matching `.dat` continuation file private and exclude `.pi/` from version control. If a request is interrupted or its outcome is unclear, check Sound history before submitting again. Cancelling Pi’s wait may leave a generation running.

Sound uses the local Codex account, which can differ from either Pi login. Prompts and clips may appear in that account’s Sound history. The bridge starts an ephemeral read-only Codex thread, checks for the Sound tools and calls them directly without a model turn. The app-server interface is experimental. Tested with Codex CLI 0.180.0 and Sound 1.0.24.

## Web search

Use the command for a quick search:

```text
/openai-websearch latest tanstack query release
```

Agents can call the `openai_websearch` tool directly. Supported parameters:

- `query` (required): the web search query.
- `responseLength`: `short`, `medium`, or `long`. Defaults to the configured value.

The tool returns a synthesized answer plus cited source URLs. It calls the
undocumented `chatgpt.com/backend-api/codex/alpha/search` endpoint with your ChatGPT
OAuth credentials (`openai-codex` login), so it can change or break without notice;
OAuth/API-key-only setups without ChatGPT login are not supported.

Settings under `websearch` in the config file or the `/openai-settings` picker:

- `enabled` (default `true`), `model` (default `gpt-5.6-luna`),
  `reasoningEffort` (default `max`), `responseLength` (default `short`),
  `maxOutputTokens` (default `4096`, clamped to 256-100000), and
  `timeoutMs` (default `25000`, clamped to 5000-120000).

## Codex pets

Codex pets are an OpenAI Codex app feature, so the floating overlay and pet picker are still controlled by Codex (`Settings → Appearance → Pets` or `/pet`). This extension can also render compatible custom pet spritesheets directly in pi's Better OpenAI footer.

```bash
/pets wake          # render the selected pet, or pick one if none is selected
/pets wake <slug>   # render a specific ready pet
/pets select <slug> # select a ready pet without changing visibility
/pets tuck          # hide it
/pets list          # list local custom pets and readiness diagnostics
```

You can also enable **Footer pet** in `/openai-settings`, cycle installed pets with the **Pet** row, preview the selected pet in the footer, and tune placement (`inline-right` by default), idle, thinking/streaming, tool-execution, and any failed-tool animation states, plus random idle emotes and size.

To create a custom pet for the Codex app:

```bash
$skill-installer hatch-pet
```

Then reload Codex skills (`Cmd/Ctrl+K → Force Reload Skills`) and ask:

```text
$hatch-pet create a new pet inspired by pi-better-openai
```

Custom pets should end up in `${CODEX_HOME:-~/.codex}/pets/<pet-name>/` with `pet.json` and `spritesheet.webp`. The spritesheet must be a 1536×1872 atlas arranged as 8 columns by 9 animation rows. Animated footer rendering also requires a terminal image protocol supported by pi. Refresh custom pets in Codex settings and toggle the overlay with `/pet`.

## Attribution

[`pi-better-openai`](https://github.com/mattleong/pi-better-openai) was originally created by [Matt Leong](https://github.com/mattleong). This fork is maintained and published under the `@monotykamary` namespace while retaining Matt's authorship and the original Git history. Realtime voice adaptations have separate attribution in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

## Screenshots

<!-- Add screenshots here. -->

<img width="983" height="851" alt="Screenshot 2026-04-29 at 11 53 23 PM" src="https://github.com/user-attachments/assets/07a2fb87-ef48-4396-8b12-124825c8d360" />
<img width="1327" height="102" alt="Screenshot 2026-04-29 at 11 34 49 PM" src="https://github.com/user-attachments/assets/22042782-c94e-491d-b5af-095f7f0810f9" />
