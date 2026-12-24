import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { parseSound } from "../src/sound.ts";
import { generateClip, saveClip } from "../src/sound-runtime.ts";
import { withSound } from "../src/codex-app-server.ts";

let cwd: string;
const signal = new AbortController().signal;
const link = (wav: boolean) => ({
  type: "resource_link",
  uri: "sediment://example",
  mimeType: wav ? "audio/wav" : "application/octet-stream",
  size: wav ? 12 : 3,
  _meta: {
    "openai/downloadUrl":
      "https://sdmnt01.oaiusercontent.com/" + (wav ? "wav" : "dat") + "?private",
  },
});
const complete = { content: [link(true), link(false), { type: "text", text: "Task ID: private" }] };
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "pi-sound-"));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => new Response(url.includes("/wav") ? "RIFF1234WAVE" : "dat")),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(cwd, { recursive: true, force: true });
});

test("command accepts tenths and defaults to ten seconds", () => {
  expect(parseSound(" 2.5s rain ")).toEqual({ prompt: "rain", seconds: 2.5 });
  expect(parseSound("rain").seconds).toBe(10);
  for (const input of ["1.55s tap", "0s tap", "181s tap", "-2s tap", "5s"])
    expect(() => parseSound(input)).toThrow();
});

test("checks an uncertain receipt once and saves both files privately", async () => {
  const call = vi
    .fn()
    .mockResolvedValueOnce({ structuredContent: { task_id: "private", status: "unknown" } })
    .mockResolvedValueOnce(complete);
  const result = await generateClip(call, cwd, "tap", 2, signal);
  expect(call.mock.calls).toEqual([
    ["generate_audio", { caption: { description: "tap" }, seconds: 2 }],
    ["get_audio_result", { task_id: "private" }],
  ]);
  expect(result.continuationSaved).toBe(true);
  expect(JSON.stringify(result)).not.toContain("private");
  expect(readFileSync(join(cwd, result.path), "utf8")).toBe("RIFF1234WAVE");
  expect(readFileSync(join(cwd, result.path.replace(".wav", ".dat")), "utf8")).toBe("dat");
});
test("recovers only the missing file using the original receipt", async () => {
  const call = vi
    .fn()
    .mockResolvedValueOnce({ content: complete.content.slice(1) })
    .mockResolvedValueOnce(complete);
  await generateClip(call, cwd, "tap", 2, signal);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(call).toHaveBeenLastCalledWith("get_audio_result", { task_id: "private" });
});
test("never resubmits a failed generation or leaks text", async () => {
  const call = vi.fn().mockResolvedValue({ isError: true, content: [{ text: "private" }] });
  await expect(generateClip(call, cwd, "tap", 2, signal)).rejects.toThrow(/^Sound declined/);
  expect(call).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
});
test("rejects unexpected hosts and truncated WAVs", async () => {
  const bad = link(true);
  bad._meta["openai/downloadUrl"] = "https://sdmnt01.oaiusercontent.com.example.org/private";
  await expect(saveClip(cwd, { content: [bad] }, signal)).rejects.toThrow("could not save");
  expect(fetch).not.toHaveBeenCalled();
  await expect(saveClip(cwd, { content: [{ ...link(true), size: 13 }] }, signal)).rejects.toThrow(
    "could not save",
  );
  expect(fetch).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ redirect: "error" }),
  );
});
test("refuses symlink output before generation", async () => {
  symlinkSync(tmpdir(), join(cwd, ".pi"));
  const call = vi.fn();
  await expect(generateClip(call, cwd, "tap", 2, signal)).rejects.toThrow("symlinks");
  expect(call).not.toHaveBeenCalled();
});
test("does not launch Codex for cancelled calls", async () => {
  const run = vi.fn();
  await expect(withSound(AbortSignal.abort(), run)).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});

test("an interrupted transfer keeps the WAV and never exposes a signed link", async () => {
  vi.mocked(fetch)
    .mockResolvedValueOnce(new Response("RIFF1234WAVE"))
    .mockRejectedValueOnce(new Error("private"));
  const saved = await saveClip(cwd, complete, signal);
  expect(saved.continuationSaved).toBe(false);
  expect(JSON.stringify(saved)).not.toContain("private");
  expect(readFileSync(join(cwd, saved.path), "utf8")).toBe("RIFF1234WAVE");
});

test.skipIf(process.platform === "win32")(
  "the bridge discovers Sound before calling it without a model turn",
  async () => {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      join(cwd, "codex"),
      `#!/usr/bin/env node
const rl=require("node:readline").createInterface({input:process.stdin});
const methods=["initialize","initialized","thread/start","mcpServerStatus/list","mcpServer/tool/call"];
rl.on("line",line=>{
 const {id,method,params}=JSON.parse(line);
 if(method!==methods.shift()||process.env.OPENAI_API_KEY)process.exit(1);
 if(!id)return;
 let result={};
 if(method==="thread/start"&&params.ephemeral&&params.sandbox==="read-only")result.thread={id:"test"};
 if(method==="mcpServerStatus/list"&&params.connectorId==="connector_openai_audiogen")result.data=[{name:"codex_apps",tools:{"sound.generate_audio":{},"sound.get_audio_result":{}}}];
 if(method==="mcpServer/tool/call")result=params;
 console.log(JSON.stringify({method:"notification"}));
 console.log(JSON.stringify({id,result}));
});
`,
      { mode: 0o700 },
    );
    vi.stubEnv("PATH", cwd + ":" + process.env.PATH);
    vi.stubEnv("OPENAI_API_KEY", "synthetic");
    try {
      const result = await withSound(signal, (call) => call("generate_audio", { seconds: 2 }));
      expect(result).toEqual({
        threadId: "test",
        server: "codex_apps",
        tool: "sound.generate_audio",
        arguments: { seconds: 2 },
      });
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
