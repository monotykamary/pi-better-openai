import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getCodexCredentials, type CodexCredentials } from "./codex-auth.ts";
export { AUTH_FILE, readCodexAuth } from "./codex-auth.ts";

export type UsageWindow = {
  used_percent?: number | null;
  limit_window_seconds?: number | null;
  reset_after_seconds?: number | null;
  reset_at?: number | null;
};

export type RateLimitBucket = {
  allowed?: boolean;
  limit_reached?: boolean;
  primary_window?: UsageWindow | null;
  secondary_window?: UsageWindow | null;
};

export type CodexUsageResponse = {
  rate_limit?: RateLimitBucket | null;
  additional_rate_limits?: Record<string, unknown> | unknown[] | null;
  rate_limit_reset_credits?: { available_count?: number | null } | null;
};

export type UsageSnapshot = {
  capturedAt: number;
  scope: UsageScope;
  fiveHourLeftPercent: number | null;
  sevenDayLeftPercent: number | null;
  fiveHourResetInSeconds: number | null;
  sevenDayResetInSeconds: number | null;
  isLimited: boolean;
  bankedResets: number | null;
};

export type UsageScope = "default" | "spark";

export const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const SPARK_MODEL_ID = "gpt-5.3-codex-spark";
const SPARK_LIMIT_NAME = "GPT-5.3-Codex-Spark";
type ResetClockFormatters = {
  time: Intl.DateTimeFormat;
  weekday: Intl.DateTimeFormat;
  date: Intl.DateTimeFormat;
};
const RESET_CLOCK_FORMATTER_CACHE_LIMIT = 4;
const resetClockFormatters = new Map<string, ResetClockFormatters>();

function currentTimeZoneKey(date: Date): string {
  const zoneLabel = /\(([^)]+)\)$/.exec(date.toString())?.[1] ?? "";
  return `${process.env.TZ ?? ""}:${date.getTimezoneOffset()}:${zoneLabel}`;
}

function getResetClockFormatters(now: Date, reset: Date): ResetClockFormatters {
  const timeZoneKey = `${currentTimeZoneKey(now)}:${reset.getTimezoneOffset()}`;
  let formatters = resetClockFormatters.get(timeZoneKey);
  if (!formatters) {
    formatters = {
      time: new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }),
      weekday: new Intl.DateTimeFormat(undefined, { weekday: "short" }),
      date: new Intl.DateTimeFormat(undefined, { month: "numeric", day: "numeric" }),
    };
    resetClockFormatters.set(timeZoneKey, formatters);
    while (resetClockFormatters.size > RESET_CLOCK_FORMATTER_CACHE_LIMIT) {
      const oldestKey = resetClockFormatters.keys().next().value;
      if (oldestKey === undefined) break;
      resetClockFormatters.delete(oldestKey);
    }
  }
  return formatters;
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function usedToLeftPercent(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return clampPercent(100 - value);
}

function readBankedResetCount(data: CodexUsageResponse): number | null {
  const raw = asObject(data.rate_limit_reset_credits)?.available_count;
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : null;
}

export function formatResetCountdown(seconds: number | null): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return null;
  const total = Math.max(0, Math.round(seconds));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const secs = total % 60;
  if (days > 0) return `${days}d${hours}h`;
  if (hours > 0) return `${hours}h${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${secs}s`;
}

function formatResetClock(
  seconds: number | null,
  options?: { includeDate?: boolean },
  now = Date.now(),
): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return null;
  const resetDate = new Date(now + seconds * 1000);
  const currentDate = new Date(now);
  const formatters = getResetClockFormatters(currentDate, resetDate);
  const time = formatters.time.format(resetDate);
  if (!options?.includeDate && resetDate.toDateString() === currentDate.toDateString()) return time;
  const weekday = formatters.weekday.format(resetDate);
  if (!options?.includeDate) return `${weekday} ${time}`;
  const date = formatters.date.format(resetDate);
  return `${weekday} ${date} ${time}`;
}

function formatCompactReset(
  label: string | undefined,
  seconds: number | null,
  options?: { includeDate?: boolean },
  now = Date.now(),
): string | null {
  const countdown = formatResetCountdown(seconds);
  const clock = formatResetClock(seconds, options, now);
  return countdown && clock ? `${label ? `${label} ` : ""}↺ ${countdown} - ${clock}` : null;
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return typeof value === "object" && value !== null && "aborted" in value;
}

export async function requestCodexUsage(
  ctxOrSignal?: ExtensionContext | AbortSignal,
  signal?: AbortSignal,
  pinnedCredentials?: CodexCredentials,
): Promise<CodexUsageResponse | undefined> {
  const ctx = isAbortSignal(ctxOrSignal) ? undefined : ctxOrSignal;
  const requestSignal = isAbortSignal(ctxOrSignal) ? ctxOrSignal : signal;
  const credentials = pinnedCredentials ?? (await getCodexCredentials(ctx, requestSignal));
  if (!credentials) return undefined;
  const response = await fetch(USAGE_URL, {
    headers: {
      accept: "*/*",
      authorization: `Bearer ${credentials.accessToken}`,
      "chatgpt-account-id": credentials.accountId,
    },
    signal: requestSignal,
  });
  if (!response.ok) throw new Error(`Codex usage request failed (${response.status})`);
  return (await response.json()) as CodexUsageResponse;
}

function normalizeRateLimitBucket(value: unknown): RateLimitBucket | null {
  const record = asObject(value);
  if (!record) return null;
  if (
    !(
      "primary_window" in record ||
      "secondary_window" in record ||
      "limit_reached" in record ||
      "allowed" in record
    )
  )
    return null;
  return record as RateLimitBucket;
}

function extractSparkRateLimitFromEntry(value: unknown): RateLimitBucket | null {
  const record = asObject(value);
  if (!record || record.limit_name !== SPARK_LIMIT_NAME) return null;
  return normalizeRateLimitBucket(record.rate_limit);
}

function findSparkRateLimitBucket(data: CodexUsageResponse): RateLimitBucket | null {
  const additional = data.additional_rate_limits;
  if (Array.isArray(additional)) {
    for (const entry of additional) {
      const bucket = extractSparkRateLimitFromEntry(entry);
      if (bucket) return bucket;
    }
  } else {
    const map = asObject(additional);
    if (map) {
      for (const value of Object.values(map)) {
        const bucket = extractSparkRateLimitFromEntry(value);
        if (bucket) return bucket;
      }
    }
  }
  return null;
}

function getResetSeconds(window: UsageWindow | null | undefined, now: number): number | null {
  if (
    typeof window?.reset_after_seconds === "number" &&
    Number.isFinite(window.reset_after_seconds)
  )
    return window.reset_after_seconds;
  if (typeof window?.reset_at !== "number" || !Number.isFinite(window.reset_at)) return null;
  const resetAtSeconds =
    window.reset_at > 100_000_000_000 ? window.reset_at / 1000 : window.reset_at;
  return Math.max(0, resetAtSeconds - now / 1000);
}

export function usageScopeForModel(modelId: string | undefined): UsageScope {
  return modelId === SPARK_MODEL_ID ? "spark" : "default";
}

function isWeeklyWindow(window: UsageWindow | null | undefined, now: number): boolean {
  if (
    typeof window?.limit_window_seconds === "number" &&
    Number.isFinite(window.limit_window_seconds)
  )
    return window.limit_window_seconds >= 6 * 86_400;
  const resetSeconds = getResetSeconds(window, now);
  return resetSeconds !== null && resetSeconds > 5 * 3_600;
}

export function parseUsageSnapshot(
  data: CodexUsageResponse,
  modelId: string | undefined,
  now = Date.now(),
): UsageSnapshot {
  const scope = usageScopeForModel(modelId);
  const bucket =
    scope === "spark"
      ? (findSparkRateLimitBucket(data) ?? normalizeRateLimitBucket(data.rate_limit))
      : normalizeRateLimitBucket(data.rate_limit);
  const primaryWindow = bucket?.primary_window;
  const secondaryWindow = bucket?.secondary_window;
  const weeklyOnly = !secondaryWindow && isWeeklyWindow(primaryWindow, now);
  return {
    capturedAt: now,
    scope,
    fiveHourLeftPercent: weeklyOnly ? null : usedToLeftPercent(primaryWindow?.used_percent),
    sevenDayLeftPercent: usedToLeftPercent(
      weeklyOnly ? primaryWindow?.used_percent : secondaryWindow?.used_percent,
    ),
    fiveHourResetInSeconds: weeklyOnly ? null : getResetSeconds(primaryWindow, now),
    sevenDayResetInSeconds: getResetSeconds(weeklyOnly ? primaryWindow : secondaryWindow, now),
    isLimited: bucket?.limit_reached === true || bucket?.allowed === false,
    bankedResets: readBankedResetCount(data),
  };
}

export type UsageSnapshots = Record<UsageScope, UsageSnapshot>;

// One response covers both scopes. Keep only the display fields, not the
// backend payload, and retain the original clock for relative reset times.
export function parseUsageSnapshots(data: CodexUsageResponse, now = Date.now()): UsageSnapshots {
  return {
    default: parseUsageSnapshot(data, undefined, now),
    spark: parseUsageSnapshot(data, SPARK_MODEL_ID, now),
  };
}

export function isUsageSnapshots(value: unknown): value is UsageSnapshots {
  const snapshots = asObject(value);
  return ["default", "spark"].every((scope) => {
    const snapshot = asObject(snapshots?.[scope]);
    return (
      snapshot?.scope === scope &&
      Number.isFinite(snapshot.capturedAt) &&
      typeof snapshot.isLimited === "boolean" &&
      [
        snapshot.fiveHourLeftPercent,
        snapshot.sevenDayLeftPercent,
        snapshot.fiveHourResetInSeconds,
        snapshot.sevenDayResetInSeconds,
        snapshot.bankedResets,
      ].every((field) => field === null || Number.isFinite(field))
    );
  });
}

export function formatPercent(value: number | null): string {
  return typeof value === "number" && Number.isFinite(value)
    ? `${Math.round(clampPercent(value))}%`
    : "--";
}

export type UsageSeverity = "ok" | "warning" | "critical" | "muted";

export type UsageSegment = {
  text: string;
  severity: UsageSeverity;
};

/** Remaining budget at or below these thresholds turns the percentage amber/red. */
const WARNING_LEFT_PERCENT = 30;
const CRITICAL_LEFT_PERCENT = 10;

export function severityForLeftPercent(percent: number | null): UsageSeverity {
  if (percent === null) return "muted";
  if (percent <= CRITICAL_LEFT_PERCENT) return "critical";
  if (percent <= WARNING_LEFT_PERCENT) return "warning";
  return "ok";
}

export function usageSegments(
  snapshot: UsageSnapshot,
  options: { showResetTimes: boolean; showBankedResets?: boolean },
  now = Date.now(),
): UsageSegment[] {
  const windows = [
    {
      label: "5h",
      percent: snapshot.fiveHourLeftPercent,
      resetSeconds: snapshot.fiveHourResetInSeconds,
      includeDate: false,
    },
    {
      label: "7d",
      percent: snapshot.sevenDayLeftPercent,
      resetSeconds: snapshot.sevenDayResetInSeconds,
      includeDate: true,
    },
  ];
  const availableWindows = windows.filter(
    (window) => window.percent !== null || window.resetSeconds !== null,
  );
  const displayedWindows = availableWindows.length > 0 ? availableWindows : windows;
  const segments: UsageSegment[] = [{ text: "Usage: ", severity: "muted" }];
  displayedWindows.forEach((window, index) => {
    if (index > 0) segments.push({ text: " · ", severity: "muted" });
    segments.push({ text: `${window.label}: `, severity: "muted" });
    segments.push({
      text: formatPercent(window.percent),
      severity: severityForLeftPercent(window.percent),
    });
  });
  if (options.showResetTimes) {
    for (const window of displayedWindows) {
      const reset = formatCompactReset(
        displayedWindows.length > 1 ? window.label : undefined,
        remainingResetSeconds(window.resetSeconds, snapshot.capturedAt, now),
        window.includeDate ? { includeDate: true } : undefined,
        now,
      );
      if (reset) segments.push({ text: ` · ${reset}`, severity: "muted" });
    }
  }
  const banked =
    options.showBankedResets === false ? null : formatBankedResetsSuffix(snapshot.bankedResets);
  if (banked) segments.push({ text: ` · ${banked}`, severity: "muted" });
  return segments;
}

/** Flat text form of {@link usageSegments}, used for status lines and notifications. */
export function formatUsageSnapshot(
  snapshot: UsageSnapshot,
  options: { showResetTimes: boolean; showBankedResets?: boolean },
  now = Date.now(),
): string {
  return usageSegments(snapshot, options, now)
    .map((segment) => segment.text)
    .join("");
}

export function formatBankedResetsSuffix(count: number | null): string | null {
  if (typeof count !== "number" || !Number.isInteger(count) || count <= 0) return null;
  return `${count} banked reset${count === 1 ? "" : "s"}`;
}

function remainingResetSeconds(
  seconds: number | null,
  capturedAt: number,
  now: number,
): number | null {
  return seconds === null ? null : seconds - (now - capturedAt) / 1000;
}
