import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { createAnthropic, hasAnthropicCredentials } from "../anthropic-client";
import type { CallUsage } from "../pricing";
import type { RulebookRef } from "../types";
import { DECLINED_TEXT } from "./types";
import type { Prompt, Provider } from "./types";

type Block = Anthropic.Beta.BetaContentBlockParam;

const client = createAnthropic();

// Route safety-classifier declines to Anthropic's recommended fallback model instead of failing.
const RESILIENCE = {
  betas: ["server-side-fallback-2026-07-01"],
  fallbacks: "default",
} as const satisfies Pick<Anthropic.Beta.Messages.MessageCreateParamsNonStreaming, "betas" | "fallbacks">;

function usageOf(u: Anthropic.Beta.BetaUsage): CallUsage {
  return {
    input: u.input_tokens,
    cacheRead: u.cache_read_input_tokens ?? 0,
    cacheWrite: u.cache_creation_input_tokens ?? 0,
    output: u.output_tokens,
  };
}

function rulebookBlock(rulebook: RulebookRef): Block[] {
  switch (rulebook.kind) {
    case "file":
      return [{ type: "document", source: { type: "file", file_id: rulebook.fileId }, title: rulebook.name }];
    case "text":
      return [{ type: "document", source: { type: "text", media_type: "text/plain", data: rulebook.text }, title: rulebook.name }];
    case "none":
      return [];
  }
}

const contentOf = (p: Prompt): Block[] => [
  ...rulebookBlock(p.rulebook),
  ...(p.stable ? [{ type: "text", text: p.stable, cache_control: { type: "ephemeral" } } satisfies Block] : []),
  { type: "text", text: p.volatile },
];

export const anthropic: Provider = {
  async structured(prompt, schema, { model, effort, maxTokens }) {
    const res = await client.beta.messages.parse({
      ...RESILIENCE,
      model,
      max_tokens: maxTokens,
      output_config: { effort, format: betaZodOutputFormat(schema) },
      system: prompt.system,
      messages: [{ role: "user", content: contentOf(prompt) }],
    });
    return {
      result: res.stop_reason === "refusal" ? null : (res.parsed_output ?? null),
      usage: usageOf(res.usage),
      model: res.model,
    };
  },

  async stream(prompt, { model, effort, maxTokens }, onUsage) {
    const stream = client.beta.messages.stream({
      ...RESILIENCE,
      model,
      max_tokens: maxTokens,
      output_config: { effort },
      system: prompt.system,
      messages: [{ role: "user", content: contentOf(prompt) }],
    });
    const events = stream[Symbol.asyncIterator]();
    const first = await events.next(); // throws on auth / bad request

    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for (let next = first; !next.done; next = await events.next()) {
            const event = next.value;
            if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
              controller.enqueue(encoder.encode(event.delta.text));
            }
          }
          const final = await stream.finalMessage();
          await onUsage(usageOf(final.usage), final.model);
          if (final.stop_reason === "refusal") controller.enqueue(encoder.encode(DECLINED_TEXT));
          controller.close();
        } catch (err) {
          controller.error(err);
        }
      },
      cancel() {
        stream.abort();
      },
    });
  },

  async uploadPdf(file) {
    return (await client.files.upload({ file, expires_in_seconds: 7 * 24 * 3600 })).id;
  },

  explain(err) {
    if (err instanceof Anthropic.APIError) {
      const rejected = typeof err.status === "number" && err.status >= 400;
      if (err instanceof Anthropic.AuthenticationError) return { status: 500, message: "The server's Claude key isn't valid.", rejected };
      if (err instanceof Anthropic.RateLimitError) return { status: 429, message: "Busy right now, try again in a moment.", rejected };
      // The API has no distinct type for this one, and it's the failure an owner most needs to recognize.
      if (/credit balance is too low/i.test(err.message)) {
        return { status: 503, message: "Tablemate's Claude account is out of credit.", rejected };
      }
      if (err instanceof Anthropic.BadRequestError) return { status: 400, message: err.message, rejected };
      return { status: 502, message: `Claude API error (${err.status ?? "network"}).`, rejected };
    }
    // The SDK throws a plain Error when it can't find any credentials at all.
    if (!hasAnthropicCredentials()) {
      return { status: 500, message: "Claude isn't configured on the server. Set ANTHROPIC_API_KEY.", rejected: true };
    }
    return null;
  },
};
