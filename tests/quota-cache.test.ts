import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { pollQuota } from "../src/quota-cache.ts";

let agentDir: string;
beforeEach(() => {
  agentDir = mkdtempSync(join(tmpdir(), "pi-quota-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(agentDir, { recursive: true, force: true });
});

// Exercise startup through the real controllers, with only the HTTP transport
// replaced. Each child has a separate module graph and in-memory cache.
const worker = `
  import { setTimeout as delay } from "node:timers/promises";
  import { UsageController } from "./src/usage-controller.ts";
  import { ResetController } from "./src/reset-controller.ts";
  import { makeResolvedConfig } from "./tests/helpers.ts";
  const { ACCOUNT, MODEL, NOW } = process.env;
  Date.now = () => Number(NOW);
  const ctx = {
    hasUI: true,
    model: { provider: "openai-codex", id: MODEL },
    modelRegistry: {
      isUsingOAuth: () => true,
      getApiKeyForProvider: async () => JSON.stringify({ access: "test-secret", accountId: ACCOUNT }),
    },
  };
  const requests = [];
  globalThis.fetch = async (url) => {
    const endpoint = new URL(url).pathname.split("/").pop();
    requests.push(endpoint);
    await delay(100);
    return Response.json(endpoint === "usage" ? {
      email: "private@example.test",
      rate_limit: { primary_window: { used_percent: 10, reset_after_seconds: 90 } },
      additional_rate_limits: [{ limit_name: "GPT-5.3-Codex-Spark", rate_limit: {
        primary_window: { used_percent: 40 },
      } }],
    } : { available_count: 1, credits: [{ id: "test-credit", status: "available" }] });
  };
  const updated = Promise.withResolvers();
  const usage = new UsageController(() => makeResolvedConfig(), () => updated.resolve());
  const resets = new ResetController();
  usage.start(ctx);
  resets.start(ctx);
  await Promise.all([updated.promise, resets.refresh(ctx)]);
  usage.shutdown();
  resets.stop();
  console.log(JSON.stringify({ requests, usage: usage.snapshot, credits: resets.snapshot }));
`;

const now = Date.now();
async function start(offset = 0, model = "gpt-5.5", account = "test-account") {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--input-type=module", "-e", worker],
    {
      cwd: new URL("../", import.meta.url),
      env: {
        PI_CODING_AGENT_DIR: agentDir,
        ACCOUNT: account,
        MODEL: model,
        NOW: String(now + offset),
      },
      timeout: 5_000,
    },
  );
  return JSON.parse(stdout) as {
    requests: string[];
    usage: { fiveHourLeftPercent: number; capturedAt: number };
    credits: { credits: { availableCount: number }; updatedAt: number };
  };
}

test("shares cold starts and expired polls across processes, not accounts or endpoints", async () => {
  const both = ["rate-limit-reset-credits", "usage"];
  const results = await Promise.all([start(), start(0, "gpt-5.3-codex-spark"), start()]);
  expect(results.flatMap((result) => result.requests).sort()).toEqual(both);
  expect(results.map((result) => result.usage.fiveHourLeftPercent)).toEqual([90, 60, 90]);
  for (const result of results) expect(result.credits.credits.availableCount).toBe(1);

  const warm = await start(30_000);
  expect(warm.requests).toEqual([]);
  expect(warm.usage.capturedAt).toBe(now);
  expect(warm.credits.updatedAt).toBe(now);
  expect((await start(30_000, "gpt-5.5", "other-account")).requests.sort()).toEqual(both);
  const next = await Promise.all([start(60_000), start(60_000)]);
  expect(next.flatMap((result) => result.requests)).toEqual(["usage"]);
  expect((await start(300_000)).requests.sort()).toEqual(both);

  const dir = join(agentDir, "pi-better-openai", "quota-cache");
  for (const file of readdirSync(dir)) {
    const path = join(dir, file);
    expect(file + readFileSync(path, "utf8")).not.toMatch(
      /test-secret|test-account|other-account|private@/,
    );
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  }
});

const ctx = {
  modelRegistry: {
    getApiKeyForProvider: async () =>
      JSON.stringify({ access: "test-secret", accountId: "test-account" }),
  },
} as unknown as ExtensionContext;

function poll(load: () => Promise<number>, force = false, signal = AbortSignal.timeout(2_000)) {
  return pollQuota(ctx, signal, {
    key: "usage",
    ttlMs: 60_000,
    force,
    validate: (value): value is number => typeof value === "number",
    load,
  });
}

test("publishes forced updates, releases failed polls and recovers abandoned leases", async () => {
  const load = vi.fn(async () => 1);
  await poll(load);
  await poll(async () => 2, true);
  expect((await poll(load))?.value).toBe(2);
  expect(load).toHaveBeenCalledOnce();
  const dir = join(agentDir, "pi-better-openai", "quota-cache");
  writeFileSync(
    join(dir, readdirSync(dir)[0]!),
    JSON.stringify({ owner: "gone", startedAt: Date.now() - 30_000 }),
  );
  await expect(
    poll(async () => {
      throw new Error("offline");
    }),
  ).rejects.toThrow("offline");
  expect((await poll(load))?.value).toBe(1);
  expect(load).toHaveBeenCalledTimes(2);
});

test("aborting a waiting session does not cancel or duplicate the owner's fetch", async () => {
  let release!: (value: number) => void;
  const load = vi.fn(
    () =>
      new Promise<number>((resolve) => {
        release = resolve;
      }),
  );
  const owner = poll(load);
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
  const abort = new AbortController();
  const waiter = poll(load, false, abort.signal);
  await new Promise((resolve) => setImmediate(resolve));
  abort.abort();
  await expect(waiter).rejects.toMatchObject({ name: "AbortError" });
  release(42);
  await owner;
  expect((await poll(load))?.value).toBe(42);
  expect(load).toHaveBeenCalledOnce();
});
