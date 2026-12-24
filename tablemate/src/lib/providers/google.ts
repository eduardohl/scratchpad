import "server-only";

import { ApiError, GoogleGenAI, ThinkingLevel } from "@google/genai";
import type { GenerateContentConfig, GenerateContentResponseUsageMetadata, Part } from "@google/genai";
import { z } from "zod";
import type { CallUsage } from "../pricing";
import type { RulebookRef } from "../types";
import { DECLINED_TEXT } from "./types";
import type { CallOptions, Prompt, Provider } from "./types";

export const googleKey = () => process.env.GEMINI_API_KEY || process.env.GOOGLEAI_API_KEY || process.env.GOOGLE_API_KEY;

class NotConfigured extends Error {}

let shared: GoogleGenAI | null = null;
function client(): GoogleGenAI {
  const apiKey = googleKey();
  if (!apiKey) throw new NotConfigured("No Gemini key");
  shared ??= new GoogleGenAI({
    apiKey,
    httpOptions: { timeout: 110_000, retryOptions: { attempts: 3 }, ...(process.env.GEMINI_BASE_URL ? { baseUrl: process.env.GEMINI_BASE_URL } : {}) },
  });
  return shared;
}

/** Gemini counts cached tokens inside the prompt and bills thinking as output. */
export function usageOf(u: GenerateContentResponseUsageMetadata | undefined): CallUsage {
  const cacheRead = u?.cachedContentTokenCount ?? 0;
  return {
    input: Math.max(0, (u?.promptTokenCount ?? 0) - cacheRead),
    cacheRead,
    cacheWrite: 0, // reuse of a repeated prefix is automatic and free to set up
    output: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0),
  };
}

function rulebookParts(rulebook: RulebookRef): Part[] {
  switch (rulebook.kind) {
    case "file":
      return [{ fileData: { fileUri: rulebook.fileId, mimeType: "application/pdf" } }];
    case "text":
      return [{ text: `RULEBOOK (${rulebook.name}):\n${rulebook.text}` }];
    case "none":
      return [];
  }
}

function request(prompt: Prompt, { model, effort, maxTokens }: CallOptions, extra: GenerateContentConfig = {}) {
  return {
    model,
    contents: [
      {
        role: "user",
        parts: [...rulebookParts(prompt.rulebook), ...(prompt.stable ? [{ text: prompt.stable }] : []), { text: prompt.volatile }],
      },
    ],
    config: {
      systemInstruction: prompt.system,
      maxOutputTokens: maxTokens,
      thinkingConfig: { thinkingLevel: effort === "low" ? ThinkingLevel.LOW : ThinkingLevel.MEDIUM },
      ...extra,
    },
  };
}

/** Gemini's own `$schema` handling is strict, so drop the marker. */
export function jsonSchema(schema: z.ZodType): object {
  const { $schema: _, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}

export const google: Provider = {
  async structured(prompt, schema, options) {
    const res = await client().models.generateContent(
      request(prompt, options, { responseMimeType: "application/json", responseJsonSchema: jsonSchema(schema) }),
    );
    let json: unknown = null;
    try {
      json = JSON.parse(res.text ?? "");
    } catch {
      // blocked, cut off, or not JSON
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      console.warn("Gemini gave no usable answer:", res.promptFeedback?.blockReason ?? res.candidates?.[0]?.finishReason ?? "unknown");
    }
    return { result: parsed.success ? parsed.data : null, usage: usageOf(res.usageMetadata), model: options.model };
  },

  async stream(prompt, options, onUsage) {
    const abort = new AbortController();
    const chunks = await client().models.generateContentStream(request(prompt, options, { abortSignal: abort.signal }));
    const first = await chunks.next(); // throws on auth / bad request

    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          let usage: GenerateContentResponseUsageMetadata | undefined;
          let said = false;
          for (let next = first; !next.done; next = await chunks.next()) {
            usage = next.value.usageMetadata ?? usage;
            const text = next.value.text;
            if (text) {
              said = true;
              controller.enqueue(encoder.encode(text));
            }
          }
          if (usage) await onUsage(usageOf(usage), options.model);
          if (!said) controller.enqueue(encoder.encode(DECLINED_TEXT.trim()));
          controller.close();
        } catch (err) {
          controller.error(err);
        }
      },
      cancel() {
        abort.abort();
      },
    });
  },

  async uploadPdf(file) {
    const { files } = client();
    let meta = await files.upload({ file, config: { mimeType: "application/pdf" } });
    for (let i = 0; meta.state === "PROCESSING" && i < 25; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      meta = await files.get({ name: meta.name! });
    }
    if (meta.state === "FAILED" || meta.state === "PROCESSING" || !meta.uri) throw new Error("Gemini couldn't process the PDF");
    return meta.uri; // Google deletes it after 48 hours
  },

  explain(err) {
    if (err instanceof NotConfigured) {
      return { status: 500, message: "Gemini isn't configured on the server. Set GEMINI_API_KEY.", rejected: true };
    }
    if (!(err instanceof ApiError)) return null;
    const rejected = err.status >= 400;
    if (/API key not valid|API_KEY_INVALID/i.test(err.message) || err.status === 401) {
      return { status: 500, message: "The server's Gemini key isn't valid.", rejected };
    }
    if (err.status === 429) {
      return /prepay|credit|billing|spend/i.test(err.message)
        ? { status: 503, message: "Tablemate's Gemini account is out of credit or over its limit.", rejected }
        : { status: 429, message: "Busy right now, try again in a moment.", rejected };
    }
    return { status: err.status === 400 ? 400 : 502, message: `Gemini couldn't answer (${err.status}).`, rejected };
  },
};
