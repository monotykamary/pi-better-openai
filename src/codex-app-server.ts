import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { isRecord } from "./config.ts";

type Fields = Record<string, unknown>;
export type SoundCall = (
  tool: "generate_audio" | "get_audio_result",
  args: Fields,
) => Promise<Fields>;

// One ephemeral thread per operation. Never start a model turn or forward RPC diagnostics.
export async function withSound<T>(
  signal: AbortSignal,
  run: (call: SoundCall) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const env = { ...process.env };
  for (const key of ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_DECISIONS_API_KEY"])
    delete env[key];
  const child = spawn("codex", ["app-server", "--stdio"], {
    cwd: homedir(),
    env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = createInterface({ input: child.stdout });
  const messages = lines[Symbol.asyncIterator]();
  let id = 0;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    lines.close();
    child.stdin.end();
    if (child.kill()) setTimeout(() => child.kill("SIGKILL"), 2000).unref();
  };
  child.on("error", close);
  child.stdin.on("error", close);
  signal.addEventListener("abort", close, { once: true });
  async function request(method: string, params: Fields, timeout = 30000): Promise<Fields> {
    signal.throwIfAborted();
    if (closed) throw new Error("Codex Sound session closed.");
    const timer = setTimeout(close, timeout);
    try {
      child.stdin.write(JSON.stringify({ id: ++id, method, params }) + "\n");
      while (true) {
        const line = await messages.next();
        if (line.done) break;
        const msg: unknown = JSON.parse(line.value);
        if (!isRecord(msg) || msg.id === undefined) continue;
        if (msg.method || msg.id !== id || !isRecord(msg.result)) break;
        return msg.result;
      }
    } catch {
      // Transport errors may contain signed resources.
    } finally {
      clearTimeout(timer);
    }
    signal.throwIfAborted();
    throw new Error(
      method === "mcpServer/tool/call"
        ? "Sound could not confirm completion. Check Sound history before submitting again."
        : "Cannot connect to Sound. Check the Codex CLI installation, login and Sound plugin.",
    );
  }
  try {
    await request("initialize", {
      clientInfo: { name: "pi_better_openai", version: "1" },
      capabilities: { experimentalApi: true },
    });
    child.stdin.write('{"method":"initialized","params":{}}\n');
    const { thread } = await request("thread/start", {
      ephemeral: true,
      sandbox: "read-only",
      approvalPolicy: "never",
    });
    if (!isRecord(thread) || typeof thread.id !== "string")
      throw new Error("Codex did not start a Sound session.");
    const threadId = thread.id;
    const server = "codex_apps";
    const { data } = await request("mcpServerStatus/list", {
      threadId,
      serverName: server,
      connectorId: "connector_openai_audiogen",
    });
    const available =
      Array.isArray(data) &&
      data.some(
        (s) =>
          isRecord(s) &&
          s.name === server &&
          isRecord(s.tools) &&
          s.tools["sound.generate_audio"] &&
          s.tools["sound.get_audio_result"],
      );
    if (!available)
      throw new Error("Sound unavailable. Sign in to Codex and enable the Sound plugin.");
    return await run((tool, args) =>
      request(
        "mcpServer/tool/call",
        { threadId, server, tool: "sound." + tool, arguments: args },
        210000,
      ),
    );
  } finally {
    signal.removeEventListener("abort", close);
    close();
  }
}
