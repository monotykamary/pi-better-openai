import type { ExtensionContext, ProviderStreamEvent } from "@earendil-works/pi-coding-agent";
import { isRecord } from "./config.ts";

const ASTRA = "gpt-6.3-astra";
const timingTypes = new Set([
  "reasoning_deadline",
  "current_time_reminder",
  "clock_call",
  "clock_call_output",
]);

export function supportsPersistent(model: ExtensionContext["model"]): boolean {
  return (
    model?.id === ASTRA &&
    ((model.provider === "openai" && model.api === "openai-responses") ||
      (model.provider === "openai-codex" && model.api === "openai-codex-responses"))
  );
}

function replayKey(item: Record<string, unknown>): string | undefined {
  if (item.type === "function_call" || item.type === "custom_tool_call") {
    if (typeof item.call_id === "string") return item.call_id;
  }
  return typeof item.id === "string" ? item.id : undefined;
}

// Pi replays messages, encrypted reasoning and local calls, but drops hosted clock items.
// Keep only the missing items, anchored to their neighbors in the completed output.
export class PersistentMode {
  private model: ExtensionContext["model"];
  private before = new Map<string, unknown[]>();
  private after = new Map<string, unknown[]>();

  set(model: ExtensionContext["model"]): void {
    this.model = supportsPersistent(model) ? model : undefined;
    this.before.clear();
    this.after.clear();
  }

  active(model: ExtensionContext["model"]): boolean {
    return supportsPersistent(model) && this.model?.provider === model?.provider;
  }

  observe(event: ProviderStreamEvent): void {
    if (
      !this.model ||
      event.provider !== this.model.provider ||
      event.api !== this.model.api ||
      event.model !== ASTRA
    )
      return;
    const data = event.data;
    if (
      !isRecord(data) ||
      !["response.completed", "response.done", "response.incomplete"].includes(String(data.type)) ||
      !isRecord(data.response) ||
      !Array.isArray(data.response.output)
    )
      return;

    let pending: unknown[] = [];
    let last: string | undefined;
    for (const item of data.response.output) {
      if (!isRecord(item)) continue;
      if (timingTypes.has(String(item.type))) {
        pending.push(item);
        continue;
      }
      const key = replayKey(item);
      if (!key) continue;
      if (pending.length) this.before.set(key, pending);
      pending = [];
      last = key;
    }
    if (last && pending.length) this.after.set(last, pending);
  }

  private replay(input: unknown[]): unknown[] {
    const result: unknown[] = [];
    for (const item of input) {
      if (!isRecord(item)) {
        result.push(item);
        continue;
      }
      // Pi can encode its thinking level in the transcript as well as at the top level.
      if (
        item.type === "configuration_update" &&
        isRecord(item.reasoning) &&
        "effort" in item.reasoning
      ) {
        const reasoning = { ...item.reasoning };
        delete reasoning.effort;
        if (Object.keys(reasoning).length) result.push({ ...item, reasoning });
        else if (item.text || item.agent) {
          const update = { ...item };
          delete update.reasoning;
          result.push(update);
        }
        continue;
      }
      const key = replayKey(item);
      if (key) result.push(...(this.before.get(key) ?? []));
      result.push(item);
      if (key) result.push(...(this.after.get(key) ?? []));
    }
    return result;
  }

  inject(payload: unknown, model: ExtensionContext["model"]): unknown {
    if (!this.active(model) || !isRecord(payload) || payload.model !== ASTRA) return undefined;
    const reasoning = isRecord(payload.reasoning) ? { ...payload.reasoning } : {};
    delete reasoning.effort;
    const experimental = isRecord(reasoning.experimental) ? reasoning.experimental : {};
    reasoning.experimental = { ...experimental, persistent: { deadline: "24h" } };
    const tools = Array.isArray(payload.tools) ? [...payload.tools] : [];
    if (!tools.some((tool) => isRecord(tool) && tool.type === "clock"))
      tools.push({ type: "clock" });
    const include = Array.isArray(payload.include) ? [...payload.include] : [];
    if (!include.includes("reasoning.encrypted_content"))
      include.push("reasoning.encrypted_content");
    return {
      ...payload,
      ...(Array.isArray(payload.input) ? { input: this.replay(payload.input) } : {}),
      reasoning,
      tools,
      include,
    };
  }
}
