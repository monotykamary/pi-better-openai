import { lstat, mkdir, mkdtemp, open, unlink } from "node:fs/promises";
import { join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isRecord } from "./config.ts";
import type { SoundCall } from "./codex-app-server.ts";

type Result = Record<string, unknown>;

async function audioRoot(cwd: string) {
  let dir = cwd;
  for (const part of [".pi", "generated-audio"]) {
    dir = join(dir, part);
    await mkdir(dir, { mode: 0o700 }).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "EEXIST") throw err;
    });
    if (!(await lstat(dir)).isDirectory())
      throw new Error("Sound output must be a workspace directory without symlinks.");
  }
  return dir;
}

function resource(result: Result, wav: boolean) {
  const mime = wav ? "audio/wav" : "application/octet-stream";
  const link = Array.isArray(result.content)
    ? result.content.find((v) => isRecord(v) && v.type === "resource_link" && v.mimeType === mime)
    : undefined;
  if (
    !isRecord(link) ||
    !isRecord(link._meta) ||
    typeof link.uri !== "string" ||
    !link.uri.startsWith("sediment://")
  )
    return;
  const url = link._meta["openai/downloadUrl"];
  const size = link.size;
  if (
    typeof url !== "string" ||
    !/^https:\/\/sdmnt[a-z0-9]+\.oaiusercontent\.com\//.test(url) ||
    typeof size !== "number" ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > (wav ? 116000000 : 10485760)
  )
    return;
  return { url, size };
}

async function download(file: { url: string; size: number }, path: string, signal: AbortSignal) {
  const res = await fetch(file.url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
    redirect: "error",
  });
  if (res.status !== 200 || !res.body) throw new Error("Missing file");
  const bytes = Buffer.alloc(file.size);
  let offset = 0;
  for await (const chunk of res.body) {
    if (offset + chunk.length > bytes.length) throw new Error("Oversize file");
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  if (
    offset !== bytes.length ||
    (path.endsWith(".wav") &&
      (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE"))
  )
    throw new Error("Invalid sound file");
  signal.throwIfAborted();
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(bytes, { signal });
  } catch (error) {
    await unlink(path).catch(() => {});
    throw error;
  } finally {
    await handle.close();
  }
}

export async function saveClip(
  cwd: string,
  result: Result,
  signal: AbortSignal,
  recover?: () => Promise<Result>,
) {
  const dir = await mkdtemp(join(await audioRoot(cwd), "clip-"));
  const wav = join(dir, "sound.wav");
  let audio = false,
    state = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    for (const kind of ["wav", "dat"]) {
      if (kind === "wav" ? audio : state) continue;
      const file = resource(result, kind === "wav");
      if (!file) continue;
      const path = join(dir, "sound." + kind);
      try {
        await download(file, path, signal);
        if (kind === "wav") audio = true;
        else state = true;
      } catch {
        signal.throwIfAborted();
      }
    }
    if ((audio && state) || !recover || attempt === 1) break;
    try {
      result = await recover();
      if (result.isError) break;
    } catch {
      signal.throwIfAborted();
      break;
    }
  }
  if (!audio)
    throw new Error("Sound could not save the WAV. Check Sound history before generating again.");
  return { path: relative(cwd, wav), continuationSaved: state };
}

export function validateSound(prompt: string, seconds: number) {
  if (!prompt.trim() || prompt.length > 4000)
    throw new Error("Supply a sound description of 1–4000 characters.");
  if (!Number.isInteger(seconds * 10) || seconds < 0.1 || seconds > 180)
    throw new Error("Choose 0.1–180 seconds in 0.1-second increments.");
}

function receipt(result: Result) {
  const text = Array.isArray(result.content)
    ? result.content
        .filter(isRecord)
        .map((b) => (typeof b.text === "string" ? b.text : ""))
        .join("\n")
    : "";
  let data = result.structuredContent;
  if (!isRecord(data) && text.trim().startsWith("{")) {
    try {
      data = JSON.parse(text);
    } catch {
      /* Plain text receipt */
    }
  }
  const info = isRecord(data) ? data : {};
  const task =
    typeof info.task_id === "string" ? info.task_id : /Task ID:\s*([\w-]+)/i.exec(text)?.[1];
  const status =
    typeof info.status === "string"
      ? info.status
      : /\b(pending|unknown|unconfirmed)\b/i.exec(text)?.[1]?.toLowerCase();
  const wait = Number(
    info.retry_after_seconds ??
      info.poll_after_seconds ??
      /(?:wait|in|after)\s+(\d+(?:\.\d+)?)\s*s/i.exec(text)?.[1] ??
      10,
  );
  if (
    result.isError ||
    status === "failed" ||
    status === "blocked" ||
    /moderation_blocked/.test(text)
  )
    throw new Error("Sound declined or failed the request. No new generation was submitted.");
  return { task, status, wait: Number.isFinite(wait) ? Math.max(1, wait) : 10 };
}

export async function generateClip(
  call: SoundCall,
  cwd: string,
  prompt: string,
  seconds: number,
  signal: AbortSignal,
) {
  validateSound(prompt, seconds);
  await audioRoot(cwd);
  signal.throwIfAborted();
  let result = await call("generate_audio", { caption: { description: prompt.trim() }, seconds });
  let progress = receipt(result);
  const { task } = progress;
  const check = task ? () => call("get_audio_result", { task_id: task }) : undefined;
  const deadline = Date.now() + 960000;
  let checkedUnknown = false;
  while (true) {
    const { status, wait } = progress;
    if (status !== "pending" && status !== "unknown") break;
    if (!check || (status === "unknown" && checkedUnknown))
      throw new Error("Sound completion unknown. Check Sound history before submitting again.");
    if (status === "pending") {
      if (Date.now() + wait * 1000 > deadline)
        throw new Error("Sound is still pending. Check Sound history.");
      await delay(wait * 1000, undefined, { signal });
    } else checkedUnknown = true;
    result = await check();
    progress = receipt(result);
  }
  if (progress.status === "unconfirmed")
    throw new Error("Sound submission unconfirmed. Check Sound history.");
  return saveClip(cwd, result, signal, check);
}
