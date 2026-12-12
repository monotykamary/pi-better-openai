import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, test, vi } from "vitest";
import betterOpenAI from "../index.ts";
import { configPaths, readRawConfig } from "../src/config.ts";

type EventHandler = (event: unknown, ctx: ExtensionContext) => unknown | Promise<unknown>;
type CommandHandler = (args: string, ctx: ExtensionContext) => unknown | Promise<unknown>;

type Harness = {
  pi: ExtensionAPI;
  ctx: ExtensionContext;
  handlers: Map<string, EventHandler[]>;
  commands: Map<string, { handler: CommandHandler }>;
};

const tempDirs: string[] = [];

function createTempProject() {
  const cwd = mkdtempSync(join(tmpdir(), "pi-better-openai-fast-"));
  tempDirs.push(cwd);
  return cwd;
}

function writeProjectConfig(cwd: string, overrides: Record<string, unknown> = {}): void {
  const configDir = join(cwd, ".pi", "extensions");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    join(configDir, "pi-better-openai.json"),
    `${JSON.stringify(
      {
        persistState: true,
        active: false,
        desiredActive: false,
        supportedModels: ["openai/gpt-5.5"],
        usage: { enabled: false },
        footer: { mode: "off" },
        image: { enabled: false },
        pets: { enabled: false },
        ...overrides,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

function createModel(provider: string, id: string) {
  return {
    provider,
    id,
    api: provider === "openai-codex" ? "openai-codex-responses" : "openai-responses",
    baseUrl:
      provider === "openai-codex" ? "https://chatgpt.com/backend-api" : "https://api.openai.com/v1",
  } as ExtensionContext["model"];
}

function createHarness(cwd: string, model = createModel("openai", "gpt-5.5")): Harness {
  const handlers = new Map<string, EventHandler[]>();
  const commands = new Map<string, { handler: CommandHandler }>();

  const pi = {
    on(event: string, handler: EventHandler) {
      const currentHandlers = handlers.get(event) ?? [];
      currentHandlers.push(handler);
      handlers.set(event, currentHandlers);
    },
    registerFlag: vi.fn(),
    registerProvider: vi.fn(),
    registerCommand: vi.fn((name: string, command: { handler: CommandHandler }) => {
      commands.set(name, command);
    }),
    registerTool: vi.fn(),
    registerMessageRenderer: vi.fn(),
    registerShortcut: vi.fn(),
    sendMessage: vi.fn(),
    getFlag: vi.fn(() => false),
    getThinkingLevel: vi.fn(() => "off"),
  } as unknown as ExtensionAPI;

  const ctx = {
    cwd,
    hasUI: false,
    signal: undefined,
    model,
    ui: {
      notify: vi.fn(),
      setFooter: vi.fn(),
      setStatus: vi.fn(),
    },
    sessionManager: {
      getEntries: vi.fn(() => []),
      getCwd: vi.fn(() => cwd),
      getSessionName: vi.fn(() => undefined),
    },
    modelRegistry: {
      isUsingOAuth: vi.fn(() => false),
    },
    getContextUsage: vi.fn(() => ({ contextWindow: 0, percent: 0 })),
  } as unknown as ExtensionContext;

  betterOpenAI(pi);

  return { pi, ctx, handlers, commands };
}

async function emit(harness: Harness, event: string, payload: unknown = {}): Promise<unknown[]> {
  const results: unknown[] = [];
  const handlers = harness.handlers.get(event) ?? [];
  for (const handler of handlers) {
    results.push(await handler(payload, harness.ctx));
  }
  return results;
}

async function beforeProviderRequest(
  harness: Harness,
  payload: Record<string, unknown>,
): Promise<unknown> {
  const results = await emit(harness, "before_provider_request", { payload });
  return results.find((result) => result !== undefined);
}

afterEach(() => {
  for (const tempDir of tempDirs.splice(0)) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

describe("service tiers", () => {
  test.each(
    ["openai", "openai-codex"].flatMap((provider) =>
      ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol"].map((id) => ({ provider, id })),
    ),
  )("enables Fast by default for $provider/$id", async ({ provider, id }) => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, { serviceTier: "fast", supportedModels: undefined });
    const h = createHarness(cwd, createModel(provider, id));
    await emit(h, "session_start");
    expect(await beforeProviderRequest(h, { model: id })).toEqual({
      model: id,
      service_tier: "priority",
    });
  });

  test("keeps GPT-6.3 Astra Ultrafast inactive without downgrading", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, { serviceTier: "ultrafast", supportedModels: undefined });
    const h = createHarness(cwd, createModel("openai", "gpt-6.3-astra"));
    await emit(h, "session_start");
    expect(await beforeProviderRequest(h, { model: "gpt-6.3-astra" })).toBeUndefined();
  });

  test.each(
    ["gpt-6.2-astra", "gpt-6.2-sol"].flatMap((id) =>
      ["https://api.openai.com/v1", "https://us.api.openai.com/v1/"].map((baseUrl) => ({
        id,
        baseUrl,
      })),
    ),
  )("supports GPT-6.2 Ultrafast for $id at $baseUrl", async ({ id, baseUrl }) => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, { serviceTier: "standard" });
    const h = createHarness(cwd, { ...createModel("openai", id)!, baseUrl });
    await emit(h, "session_start");
    await h.commands.get("openai-tier")!.handler("ultrafast", h.ctx);
    expect(h.ctx.ui.notify).toHaveBeenLastCalledWith(
      expect.stringContaining("3x through February 28, 2027"),
      "warning",
    );
    const payload = { model: id, input: [] };
    expect(await beforeProviderRequest(h, payload)).toEqual({
      ...payload,
      service_tier: "ultrafast",
    });
    expect(payload).not.toHaveProperty("service_tier");
    expect(await beforeProviderRequest(h, { model: "gpt-6.1-terra" })).toBeUndefined();
    vi.mocked(h.ctx.modelRegistry.isUsingOAuth).mockReturnValue(true);
    expect(await beforeProviderRequest(h, payload)).toEqual({
      ...payload,
      service_tier: "ultrafast",
    });
  });

  test.each(
    ["gpt-6.2-astra", "gpt-6.2-sol"].flatMap((id) => [
      { provider: "openai-codex", id },
      ...[
        "https://eu.api.openai.com/v1",
        "https://ae.api.openai.com/v1",
        "https://proxy.example/v1",
        "http://api.openai.com/v1",
        "https://api.openai.com/v1?route=other",
        "https://api.openai.com/v1#other",
        "https://user@api.openai.com/v1",
        "https://api.openai.com:8443/v1",
        "https://api.openai.com/v2",
      ].map((baseUrl) => ({ provider: "openai", id, baseUrl })),
      { provider: "openai", id, api: "openai-completions" },
    ]),
  )("keeps unsupported GPT-6.2 Ultrafast requests inactive: %j", async (overrides) => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, { serviceTier: "ultrafast", supportedModels: undefined });
    const h = createHarness(cwd, {
      ...createModel(overrides.provider, overrides.id)!,
      ...overrides,
    } as NonNullable<ExtensionContext["model"]>);
    await emit(h, "session_start");
    expect(await beforeProviderRequest(h, { model: overrides.id })).toBeUndefined();
    expect(readRawConfig(configPaths(cwd).project).serviceTier).toBe("ultrafast");
  });

  test.each(["fast", "ultrafast"])(
    "does not inject an unverified %s tier for GPT-6 Cyber",
    async (serviceTier) => {
      const cwd = createTempProject();
      writeProjectConfig(cwd, { serviceTier, supportedModels: undefined });
      const h = createHarness(cwd, createModel("openai", "gpt-6-cyber"));
      await emit(h, "session_start");
      expect(await beforeProviderRequest(h, { model: "gpt-6-cyber" })).toBeUndefined();
    },
  );
  test.each(["gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-sol", "gpt-6-luna"])(
    "enables Fast by default for Codex %s",
    async (id) => {
      const cwd = createTempProject();
      writeProjectConfig(cwd, { desiredActive: true, supportedModels: undefined });
      const h = createHarness(cwd, createModel("openai-codex", id));
      await emit(h, "session_start");
      expect(await beforeProviderRequest(h, { model: id })).toEqual({
        model: id,
        service_tier: "priority",
      });
    },
  );

  test("enables Terra Fast with native OpenAI subscription auth", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, { serviceTier: "fast", supportedModels: undefined });
    const h = createHarness(cwd, createModel("openai", "gpt-6.1-terra"));
    h.ctx.modelRegistry.isUsingOAuth = () => true;
    await emit(h, "session_start");
    expect(await beforeProviderRequest(h, { model: "gpt-6.1-terra" })).toEqual({
      model: "gpt-6.1-terra",
      service_tier: "priority",
    });
  });

  test("keeps Ultrafast active when OpenAI switches to ChatGPT OAuth", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, { serviceTier: "ultrafast", supportedModels: undefined });
    const h = createHarness(cwd, createModel("openai", "gpt-6-astra"));
    await emit(h, "session_start");
    const payload = { model: "gpt-6-astra" };
    expect(await beforeProviderRequest(h, payload)).toMatchObject({ service_tier: "ultrafast" });

    vi.mocked(h.ctx.modelRegistry.isUsingOAuth).mockReturnValue(true);
    expect(await beforeProviderRequest(h, payload)).toMatchObject({ service_tier: "ultrafast" });
    expect(readRawConfig(configPaths(cwd).project).serviceTier).toBe("ultrafast");
    await h.commands.get("openai-tier")!.handler("ultrafast", h.ctx);
    expect(h.ctx.ui.notify).toHaveBeenLastCalledWith(
      expect.stringContaining("Ultrafast requested"),
      "info",
    );
    await h.commands.get("openai-tier")!.handler("fast", h.ctx);
    expect(await beforeProviderRequest(h, payload)).toMatchObject({ service_tier: "priority" });
    await h.commands.get("openai-tier")!.handler("standard", h.ctx);
    expect(await beforeProviderRequest(h, payload)).toMatchObject({ service_tier: "default" });

    vi.mocked(h.ctx.modelRegistry.isUsingOAuth).mockReturnValue(false);
    await h.commands.get("openai-tier")!.handler("ultrafast", h.ctx);
    expect(await beforeProviderRequest(h, payload)).toMatchObject({ service_tier: "ultrafast" });
  });

  test("selects and persists Ultrafast, discloses cost, and explicitly restores Standard", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, { unknown: "keep", serviceTier: "standard" });
    const h = createHarness(cwd, createModel("openai", "gpt-6-astra"));
    await emit(h, "session_start");
    await h.commands.get("openai-tier")!.handler("ultrafast", h.ctx);
    const payload = { model: "gpt-6-astra", service_tier: "priority", input: [] };
    expect(await beforeProviderRequest(h, payload)).toEqual({
      ...payload,
      service_tier: "ultrafast",
    });
    expect(payload.service_tier).toBe("priority");
    expect(h.ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("6x Standard"), "warning");
    expect(readRawConfig(configPaths(cwd).project)).toMatchObject({
      serviceTier: "ultrafast",
      unknown: "keep",
    });
    const resumed = createHarness(cwd, h.ctx.model);
    await emit(resumed, "session_start");
    expect(await beforeProviderRequest(resumed, payload)).toMatchObject({
      service_tier: "ultrafast",
    });
    await h.commands.get("openai-tier")!.handler("standard", h.ctx);
    expect(await beforeProviderRequest(h, payload)).toMatchObject({ service_tier: "default" });
    expect(readRawConfig(configPaths(cwd).project)).toMatchObject({
      serviceTier: "standard",
      desiredActive: false,
    });
  });

  test.each([
    { provider: "openai-codex", id: "gpt-6-astra" },
    { provider: "openai", id: "gpt-6-sol" },
    { provider: "openai", id: "gpt-6.1-terra" },
    { provider: "openai-codex", id: "gpt-6.1-terra" },
    { provider: "openai-codex", id: "gpt-6.1-sol" },
    { provider: "openai", id: "gpt-6.1-sol", baseUrl: "https://proxy.example/v1" },
    { provider: "openai", id: "gpt-6.1-sol", baseUrl: "https://ae.api.openai.com/v1" },
    { provider: "openai", id: "gpt-6-astra", baseUrl: "https://eu.api.openai.com/v1" },
    { provider: "openai", id: "gpt-6-astra", baseUrl: "https://proxy.example/v1" },
    { provider: "openai", id: "gpt-6-astra", baseUrl: "http://api.openai.com/v1" },
    { provider: "openai", id: "gpt-6-astra", api: "openai-completions" },
  ])(
    "does not inject an unverified Ultrafast tier or silently downgrade: %j",
    async (overrides) => {
      const cwd = createTempProject();
      writeProjectConfig(cwd, {
        serviceTier: "ultrafast",
        supportedModels: ["openai/gpt-6-astra", "openai-codex/gpt-6-astra", "openai/gpt-6.1-sol"],
      });
      const model = {
        ...createModel(overrides.provider, overrides.id)!,
        ...overrides,
      } as NonNullable<ExtensionContext["model"]>;
      const h = createHarness(cwd, model);
      await emit(h, "session_start");
      expect(await beforeProviderRequest(h, { model: model.id })).toBeUndefined();
      expect(readRawConfig(configPaths(cwd).project).serviceTier).toBe("ultrafast");
    },
  );

  test.each([
    "https://api.openai.com/v1",
    "https://us.api.openai.com/v1/",
    "https://eu.api.openai.com/v1",
  ])("supports Sol Ultrafast with API keys and OAuth at %s", async (baseUrl) => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, { serviceTier: "ultrafast" });
    const h = createHarness(cwd, { ...createModel("openai", "gpt-6.1-sol")!, baseUrl });
    await emit(h, "session_start");
    const payload = { model: "gpt-6.1-sol", input: [] };
    expect(await beforeProviderRequest(h, payload)).toEqual({
      ...payload,
      service_tier: "ultrafast",
    });
    expect(payload).not.toHaveProperty("service_tier");
    vi.mocked(h.ctx.modelRegistry.isUsingOAuth).mockReturnValue(true);
    expect(await beforeProviderRequest(h, payload)).toEqual({
      ...payload,
      service_tier: "ultrafast",
    });
  });

  test.each(["gpt-6-astra", "gpt-6.1-sol", "gpt-6.2-astra", "gpt-6.2-sol"])(
    "subscription %s selects Ultrafast without extra settings or warnings",
    async (id) => {
      const cwd = createTempProject();
      writeProjectConfig(cwd, { serviceTier: "standard" });
      const h = createHarness(cwd, createModel("openai", id));
      vi.mocked(h.ctx.modelRegistry.isUsingOAuth).mockReturnValue(true);
      await emit(h, "session_start");
      await h.commands.get("openai-tier")!.handler("ultrafast", h.ctx);
      expect(await beforeProviderRequest(h, { model: id })).toMatchObject({
        service_tier: "ultrafast",
      });
      expect(h.ctx.ui.notify).toHaveBeenLastCalledWith(
        expect.stringContaining("Ultrafast requested"),
        "info",
      );
      expect(h.ctx.ui.notify).not.toHaveBeenCalledWith(expect.anything(), "warning");
      expect(h.ctx.ui.notify).not.toHaveBeenCalledWith(
        expect.stringContaining("6x Standard"),
        expect.anything(),
      );
      expect(readRawConfig(configPaths(cwd).project).serviceTier).toBe("ultrafast");
      await emit(h, "session_start");
      expect(await beforeProviderRequest(h, { model: id })).toMatchObject({
        service_tier: "ultrafast",
      });
      vi.mocked(h.ctx.modelRegistry.isUsingOAuth).mockReturnValue(false);
      await h.commands.get("openai-tier")!.handler("ultrafast", h.ctx);
      expect(h.ctx.ui.notify).toHaveBeenLastCalledWith(
        expect.stringContaining("6x Standard"),
        "warning",
      );
      vi.mocked(h.ctx.modelRegistry.isUsingOAuth).mockReturnValue(true);
      await h.commands.get("openai-tier")!.handler("standard", h.ctx);
      expect(await beforeProviderRequest(h, { model: id })).toMatchObject({
        service_tier: "default",
      });
    },
  );

  test.each([
    { provider: "openai-codex", id: "gpt-6.1-sol" },
    { provider: "openai", id: "gpt-6.1-sol", baseUrl: "https://proxy.example/v1" },
    { provider: "openai", id: "gpt-5.5" },
  ])(
    "subscription authentication does not bypass model or endpoint guards: %j",
    async (overrides) => {
      const cwd = createTempProject();
      writeProjectConfig(cwd, { serviceTier: "ultrafast" });
      const h = createHarness(cwd, {
        ...createModel(overrides.provider, overrides.id)!,
        ...overrides,
      });
      vi.mocked(h.ctx.modelRegistry.isUsingOAuth).mockReturnValue(true);
      await emit(h, "session_start");
      await h.commands.get("openai-tier")!.handler("ultrafast", h.ctx);
      expect(await beforeProviderRequest(h, { model: overrides.id })).toBeUndefined();
      expect(h.ctx.ui.notify).toHaveBeenLastCalledWith(
        expect.stringContaining("inactive"),
        "warning",
      );
    },
  );

  test("rechecks capability on model switches and never injects into a different payload model", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, { serviceTier: "ultrafast" });
    const h = createHarness(cwd, createModel("openai", "gpt-6-astra"));
    await emit(h, "session_start");
    expect(await beforeProviderRequest(h, { model: "gpt-6.1-sol" })).toBeUndefined();
    h.ctx.model = createModel("openai-codex", "gpt-6-astra");
    await emit(h, "model_select", { model: h.ctx.model });
    expect(await beforeProviderRequest(h, { model: "gpt-6-astra" })).toBeUndefined();
    h.ctx.model = {
      ...createModel("openai", "gpt-6-astra")!,
      baseUrl: "https://us.api.openai.com/v1/",
    };
    await emit(h, "model_select", { model: h.ctx.model });
    expect(await beforeProviderRequest(h, { model: "gpt-6-astra" })).toMatchObject({
      service_tier: "ultrafast",
    });
  });

  test("only registers explicit tier controls and preserves the saved tier", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, { serviceTier: "ultrafast", supportedModels: undefined });
    const h = createHarness(cwd, createModel("openai", "gpt-6-astra"));
    await emit(h, "session_start");
    expect(h.commands.has("fast")).toBe(false);
    expect(h.commands.has("openai-tier")).toBe(true);
    expect(h.pi.registerFlag).not.toHaveBeenCalled();
    expect(h.pi.getFlag).not.toHaveBeenCalled();
    expect(await beforeProviderRequest(h, { model: "gpt-6-astra" })).toMatchObject({
      service_tier: "ultrafast",
    });
    expect(readRawConfig(configPaths(cwd).project).serviceTier).toBe("ultrafast");
  });

  test("nonpersistent selection stays session-only", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, {
      persistState: false,
      serviceTier: "ultrafast",
      supportedModels: undefined,
    });
    const h = createHarness(cwd, createModel("openai", "gpt-6-astra"));
    await emit(h, "session_start");
    expect(await beforeProviderRequest(h, { model: "gpt-6-astra" })).toBeUndefined();
    await h.commands.get("openai-tier")!.handler("fast", h.ctx);
    expect(await beforeProviderRequest(h, { model: "gpt-6-astra" })).toMatchObject({
      service_tier: "priority",
    });
    expect(readRawConfig(configPaths(cwd).project).serviceTier).toBe("ultrafast");
  });

  test("explicit tiers replace Ultrafast; invalid tiers do not change state", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, { serviceTier: "ultrafast", supportedModels: undefined });
    const h = createHarness(cwd, createModel("openai", "gpt-6-astra"));
    await emit(h, "session_start");
    await h.commands.get("openai-tier")!.handler("standard", h.ctx);
    expect(await beforeProviderRequest(h, { model: "gpt-6-astra" })).toMatchObject({
      service_tier: "default",
    });
    await h.commands.get("openai-tier")!.handler("fast", h.ctx);
    await h.commands.get("openai-tier")!.handler("turbo", h.ctx);
    expect(await beforeProviderRequest(h, { model: "gpt-6-astra" })).toMatchObject({
      service_tier: "priority",
    });
  });
});

describe("fast mode provider injection", () => {
  test("injects priority service tier when persisted fast mode is active for a supported model", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, {
      active: true,
      desiredActive: true,
      supportedModels: ["openai/gpt-5.5"],
    });
    const harness = createHarness(cwd);

    await emit(harness, "session_start");
    const payload = { model: "gpt-5.5", messages: [] };
    const result = await beforeProviderRequest(harness, payload);

    expect(result).toEqual({ model: "gpt-5.5", messages: [], service_tier: "priority" });
    expect(payload).toEqual({ model: "gpt-5.5", messages: [] });
  });

  test("does not inject for unsupported models and leaves the payload unchanged", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, {
      active: true,
      desiredActive: true,
      supportedModels: ["openai/gpt-5.5"],
    });
    const harness = createHarness(cwd, createModel("openai", "gpt-4.1"));

    await emit(harness, "session_start");
    const payload = { model: "gpt-4.1" };

    await expect(beforeProviderRequest(harness, payload)).resolves.toBeUndefined();
    expect(payload).toEqual({ model: "gpt-4.1" });
  });

  test("does not warn on session start when desired fast mode is inactive for an unsupported model", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, {
      active: false,
      desiredActive: true,
      supportedModels: ["openai/gpt-5.5"],
    });
    const harness = createHarness(cwd, createModel("runinfra", "glm-5-3-flash"));

    await emit(harness, "session_start");

    expect(harness.ctx.ui.notify).not.toHaveBeenCalled();
  });

  test("does not inject when fast mode is disabled and leaves the payload unchanged", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, {
      active: false,
      desiredActive: false,
      supportedModels: ["openai/gpt-5.5"],
    });
    const harness = createHarness(cwd);

    await emit(harness, "session_start");
    const payload = { model: "gpt-5.5" };

    await expect(beforeProviderRequest(harness, payload)).resolves.toBeUndefined();
    expect(payload).toEqual({ model: "gpt-5.5" });
  });

  test("/openai-tier fast enables injection for the current supported model", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, {
      active: false,
      desiredActive: false,
      supportedModels: ["openai/gpt-5.5"],
    });
    const harness = createHarness(cwd);

    await emit(harness, "session_start");
    await harness.commands.get("openai-tier")!.handler("fast", harness.ctx);

    await expect(beforeProviderRequest(harness, { model: "gpt-5.5" })).resolves.toMatchObject({
      service_tier: "priority",
    });
  });

  test("model selection notifies by default when fast mode turns off", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, {
      active: true,
      desiredActive: true,
      supportedModels: ["openai/gpt-5.5"],
    });
    const harness = createHarness(cwd);

    await emit(harness, "session_start");
    harness.ctx.model = createModel("openai", "gpt-4.1");
    await emit(harness, "model_select", { model: harness.ctx.model });

    expect(harness.ctx.ui.notify).toHaveBeenCalledWith(
      expect.stringContaining("Fast mode inactive"),
      "warning",
    );
  });

  test("notifyOnModelSwitch=false keeps model switches quiet while still toggling injection", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, {
      active: true,
      desiredActive: true,
      notifyOnModelSwitch: false,
      supportedModels: ["openai/gpt-5.5"],
    });
    const harness = createHarness(cwd);

    await emit(harness, "session_start");
    vi.mocked(harness.ctx.ui.notify).mockClear();
    harness.ctx.model = createModel("openai", "gpt-4.1");
    await emit(harness, "model_select", { model: harness.ctx.model });
    await expect(beforeProviderRequest(harness, { model: "gpt-4.1" })).resolves.toBeUndefined();

    harness.ctx.model = createModel("openai", "gpt-5.5");
    await emit(harness, "model_select", { model: harness.ctx.model });
    await expect(beforeProviderRequest(harness, { model: "gpt-5.5" })).resolves.toMatchObject({
      service_tier: "priority",
    });

    expect(harness.ctx.ui.notify).not.toHaveBeenCalled();
  });

  test("model selection deactivates injection for unsupported models and reactivates for supported models", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd, {
      active: true,
      desiredActive: true,
      supportedModels: ["openai/gpt-5.5"],
    });
    const harness = createHarness(cwd);

    await emit(harness, "session_start");
    await expect(beforeProviderRequest(harness, { model: "gpt-5.5" })).resolves.toMatchObject({
      service_tier: "priority",
    });

    harness.ctx.model = createModel("openai", "gpt-4.1");
    await emit(harness, "model_select", { model: harness.ctx.model });
    const unsupportedPayload = { model: "gpt-4.1" };
    await expect(beforeProviderRequest(harness, unsupportedPayload)).resolves.toBeUndefined();
    expect(unsupportedPayload).toEqual({ model: "gpt-4.1" });

    harness.ctx.model = createModel("openai", "gpt-5.5");
    await emit(harness, "model_select", { model: harness.ctx.model });
    await expect(beforeProviderRequest(harness, { model: "gpt-5.5" })).resolves.toMatchObject({
      service_tier: "priority",
    });
  });
});

describe("persistent reasoning", () => {
  const model = "gpt-6.3-astra";

  test.each(["openai", "openai-codex"])(
    "preserves the deadline across %s tool calls",
    async (provider) => {
      const cwd = createTempProject();
      writeProjectConfig(cwd, { serviceTier: "fast", supportedModels: undefined });
      const h = createHarness(cwd, createModel(provider, model));
      await emit(h, "session_start");
      const command = h.commands.get("openai-persistent")!;
      const payload = {
        model,
        reasoning: { effort: "max", summary: "auto" },
        tools: [{ type: "function", name: "read" }],
        input: [
          { type: "configuration_update", reasoning: { effort: "high" } },
          { role: "user", content: "test" },
        ],
      };
      const fast = { ...payload, service_tier: "priority" };
      expect(await beforeProviderRequest(h, payload)).toEqual(fast);
      await command.handler("on", h.ctx);
      const expected = {
        ...fast,
        input: payload.input.slice(1),
        reasoning: { summary: "auto", experimental: { persistent: { deadline: "24h" } } },
        include: ["reasoning.encrypted_content"],
        tools: [...payload.tools, { type: "clock" }],
      };
      expect(await beforeProviderRequest(h, payload)).toEqual(expected);
      const deadline = { type: "reasoning_deadline", deadline: "2026-12-13T00:00:00Z" };
      const reasoning = { type: "reasoning", id: "rs_1", encrypted_content: "test" };
      const clock = [
        { type: "current_time_reminder" },
        { type: "clock_call", call_id: "c" },
        { type: "clock_call_output", call_id: "c" },
      ];
      const call = { type: "function_call", call_id: "a" };
      const result = { type: "function_call_output", call_id: "a", output: "ok" };
      const output = [deadline, reasoning, ...clock, call];
      await emit(h, "provider_stream_event", {
        provider,
        api: h.ctx.model!.api,
        model,
        data: { type: "response.completed", response: { output } },
      });
      expect(
        await beforeProviderRequest(h, {
          ...expected,
          input: [...expected.input, reasoning, call, result],
        }),
      ).toEqual({ ...expected, input: [...expected.input, ...output, result] });
      expect(await beforeProviderRequest(h, { model: "gpt-6.2-astra" })).toBeUndefined();
      await command.handler("off", h.ctx);
      expect(await beforeProviderRequest(h, payload)).toEqual(fast);
      await command.handler("on", h.ctx);
      await emit(h, "session_start");
      expect(await beforeProviderRequest(h, payload)).toEqual(fast);
    },
  );

  test("rejects unsupported models and invalid choices", async () => {
    const cwd = createTempProject();
    writeProjectConfig(cwd);
    const h = createHarness(cwd);
    await emit(h, "session_start");
    const command = h.commands.get("openai-persistent")!;
    await command.handler("on", h.ctx);
    expect(h.ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("GPT-6.3"), "warning");
    await command.handler("yes", h.ctx);
    expect(h.ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("Usage"), "error");
    expect(await beforeProviderRequest(h, { model: "gpt-5.5" })).toBeUndefined();
  });
});
