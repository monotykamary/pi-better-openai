import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getCodexCredentials, type CodexCredentials } from "./codex-auth.ts";
import { editJsonObject, readJsonObject } from "./json-file.ts";
import { piAgentDir } from "./paths.ts";

// Both controllers bound their requests to 10s. A crashed poller must not
// prevent the next scheduled poll from taking over.
const LEASE_MS = 15_000;

type PollOptions<T> = {
  key: "usage" | "resets";
  ttlMs: number;
  force?: boolean;
  load: (credentials: CodexCredentials) => Promise<T | undefined>;
  validate: (value: unknown) => value is T;
};

type Snapshot<T> = { fetchedAt: number; value: T };

// A session joining near the end of a shared interval should not display the
// old snapshot for another full interval. Ineligible sessions keep their cadence.
export function nextPollDelay(fetchedAt: number | undefined, intervalMs: number): number {
  if (fetchedAt === undefined) return intervalMs;
  const age = Date.now() - fetchedAt;
  return age > 0 && age < intervalMs ? intervalMs - age : intervalMs;
}

export async function pollQuota<T>(
  ctx: ExtensionContext,
  signal: AbortSignal,
  options: PollOptions<T>,
): Promise<Snapshot<T> | undefined> {
  const fetchedAt = Date.now();
  const credentials = await getCodexCredentials(ctx, signal);
  if (!credentials) return undefined;
  const dir = join(piAgentDir(), "pi-better-openai", "quota-cache");
  const account = createHash("sha256").update(credentials.accountId).digest("hex");
  const path = join(dir, `${account}.${options.key}.json`);
  const owner = randomUUID();

  // Hold the JSON writer lock only while claiming or publishing, never across
  // a network request. Other pi processes can read the lease without blocking.
  let claimed = false;
  while (!claimed) {
    signal.throwIfAborted();
    try {
      const entry = readJsonObject(path);
      const now = Date.now();
      if (
        !options.force &&
        typeof entry?.fetchedAt === "number" &&
        entry.fetchedAt <= now &&
        now - entry.fetchedAt < options.ttlMs &&
        options.validate(entry.value)
      )
        return { fetchedAt: entry.fetchedAt, value: entry.value };
      if (!hasLease(entry, now)) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        claimed = editJsonObject(path, (current) => {
          if (current?.owner !== entry?.owner || hasLease(current, Date.now())) return;
          return { owner, startedAt: Date.now() };
        });
        continue;
      }
    } catch {
      // A read-only or damaged cache must not disable quota reporting.
      break;
    }
    await delay(75, undefined, { signal });
  }

  let snapshot: Snapshot<T> | undefined;
  try {
    signal.throwIfAborted();
    const value = await options.load(credentials);
    signal.throwIfAborted();
    if (value !== undefined) snapshot = { fetchedAt, value };
    return snapshot;
  } finally {
    if (claimed) {
      try {
        editJsonObject(path, (current) =>
          current?.owner === owner ? { owner, ...snapshot } : undefined,
        );
      } catch {
        // Keep the request outcome; an unpublished lease expires on its own.
      }
    }
  }
}

function hasLease(entry: Record<string, unknown> | undefined, now: number): boolean {
  return (
    typeof entry?.startedAt === "number" &&
    entry.startedAt <= now &&
    now - entry.startedAt < LEASE_MS
  );
}
