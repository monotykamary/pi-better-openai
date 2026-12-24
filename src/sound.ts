import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { withSound } from "./codex-app-server.ts";
import type { ResolvedConfig } from "./config.ts";
import { registerOptionalTool } from "./optional-tool.ts";
import { generateClip, validateSound } from "./sound-runtime.ts";

export function parseSound(input: string) {
  const match = /^([+-]?[\d.]+)s(?:\s+|$)/i.exec(input.trim());
  const prompt = input
    .trim()
    .slice(match?.[0].length ?? 0)
    .trim();
  const seconds = match ? Number(match[1]) : 10;
  validateSound(prompt, seconds);
  return { prompt, seconds };
}

export function registerSound(pi: ExtensionAPI, config: (ctx: ExtensionContext) => ResolvedConfig) {
  async function generate(
    ctx: ExtensionContext,
    prompt: string,
    seconds: number,
    abort?: AbortSignal,
  ) {
    if (!config(ctx).sound.enabled) throw new Error("Enable Sound in /openai-settings first.");
    validateSound(prompt, seconds);
    const timeout = AbortSignal.timeout(22 * 60_000);
    const signal = abort ? AbortSignal.any([abort, timeout]) : timeout;
    const result = await withSound(signal, (call) =>
      generateClip(call, ctx.cwd, prompt, seconds, signal),
    );
    return {
      content: [
        {
          type: "text" as const,
          text:
            "Saved " +
            result.path +
            (result.continuationSaved ? "" : " (continuation unavailable)"),
        },
      ],
      details: result,
    };
  }

  pi.registerCommand("openai-sound", {
    description: "Generate effects, ambience or instrumental music with Codex Sound",
    async handler(args, ctx) {
      try {
        if (!args.trim()) {
          ctx.ui.notify("Usage: /openai-sound [10s] <description> | status", "info");
          return;
        }
        if (args.trim() === "status") {
          await withSound(AbortSignal.timeout(45000), async () => {});
          ctx.ui.notify(
            "Codex Sound available. Tool " + (config(ctx).sound.enabled ? "enabled" : "disabled"),
            "info",
          );
          return;
        }
        const { prompt, seconds } = parseSound(args);
        if (config(ctx).sound.enabled)
          ctx.ui.notify("Requesting " + seconds + "s of audio from Codex Sound…", "info");
        const result = await generate(ctx, prompt, seconds, ctx.signal);
        pi.sendMessage({ customType: "openai-sound", display: true, ...result });
      } catch (error) {
        ctx.ui.notify(error instanceof Error ? error.message : "Sound failed.", "error");
      }
    },
  });
  return registerOptionalTool(pi, {
    name: "openai_sound",
    label: "OpenAI Sound",
    description:
      "Generate a WAV of sound effects, ambience or original instrumental music using the signed-in Codex CLI. Defaults to 10 seconds.",
    promptSnippet: "Generate effects, ambience and instrumental music with Codex Sound.",
    promptGuidelines: [
      "Use openai_sound only for explicitly requested sound effects, ambience or original instrumental music. Exclude speech, vocals and artist imitation. Never automatically resubmit a failed or uncertain request.",
    ],
    parameters: Type.Object({
      prompt: Type.String({ minLength: 1, maxLength: 4000 }),
      seconds: Type.Optional(
        Type.Number({
          minimum: 0.1,
          maximum: 180,
          description:
            "Duration in seconds with one decimal place, e.g. 2.5 for two and a half seconds.",
        }),
      ),
    }),
    async execute(_id, params, signal, _update, ctx) {
      return generate(ctx, params.prompt, params.seconds ?? 10, signal);
    },
  });
}
