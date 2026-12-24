import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { ListenResultSchema } from "../schemas";
import { google, jsonSchema, usageOf } from "./google";
import type { Prompt } from "./types";

type Reply = { status?: number; body?: unknown; chunks?: unknown[] };
let reply: Reply = {};
const seen: { url: string; key: unknown; body: Record<string, any> }[] = [];
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    seen.push({ url: req.url!, key: req.headers["x-goog-api-key"], body: JSON.parse(raw || "{}") });
    res.writeHead(reply.status ?? 200, { "content-type": reply.chunks ? "text/event-stream" : "application/json" });
    res.end(reply.chunks ? reply.chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") : JSON.stringify(reply.body));
  });
});
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.GEMINI_API_KEY = "test-key";
  process.env.GEMINI_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());
beforeEach(() => void (seen.length = 0));

const prompt: Prompt = { system: "SYS", rulebook: { kind: "text", text: "RULES", name: "r" }, stable: "PLAYBOOK", volatile: "NOW" };
const options = { model: "gemini-3.5-flash-lite", effort: "low", maxTokens: 100 } as const;
const usageMetadata = { promptTokenCount: 1000, cachedContentTokenCount: 800, candidatesTokenCount: 50, thoughtsTokenCount: 30 };
const answer = {
  state: { phase: null, round: 2, activePlayer: "Rafa", completedSetupStepIds: [], logEntries: [] },
  intervention: { speak: true, kind: "correction", urgency: "normal", confidence: 0.9, message: "São 2 ações.", topicKey: "acoes" },
};
const say = (text: string) => ({ candidates: [{ content: { role: "model", parts: [{ text }] } }], usageMetadata });

describe("gemini", () => {
  it("sends unchanging text first and reads back structured answers", async () => {
    reply = { body: say(JSON.stringify(answer)) };
    const r = await google.structured(prompt, ListenResultSchema, options);
    expect(r.result).toEqual(answer);
    expect(r.usage).toEqual({ input: 200, cacheRead: 800, cacheWrite: 0, output: 80 });
    const { url, key, body } = seen[0];
    expect(url).toContain("gemini-3.5-flash-lite:generateContent");
    expect(key).toBe("test-key");
    expect(body.contents[0].parts.map((p: { text: string }) => p.text)).toEqual(["RULEBOOK (r):\nRULES", "PLAYBOOK", "NOW"]);
    expect(body.generationConfig.responseJsonSchema.required).toEqual(["state", "intervention"]);
    expect(body.generationConfig.thinkingConfig.thinkingLevel).toBe("LOW");
  });

  it("treats blocked or malformed answers as no answer, but still counts them", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const body of [{ promptFeedback: { blockReason: "PROHIBITED_CONTENT" }, usageMetadata }, say('{"state":'), say('{"state":{}}')]) {
      reply = { body };
      const r = await google.structured(prompt, ListenResultSchema, options);
      expect(r.result).toBeNull();
      expect(r.usage.output).toBe(80);
    }
  });

  it("streams text and reports usage before finishing", async () => {
    reply = { chunks: [say("Custa "), say("8 MC.")] };
    const onUsage = vi.fn(async () => {});
    const text = await new Response(await google.stream(prompt, options, onUsage)).text();
    expect(text).toBe("Custa 8 MC.");
    expect(onUsage).toHaveBeenCalledExactlyOnceWith({ input: 200, cacheRead: 800, cacheWrite: 0, output: 80 }, options.model);
  });

  it("explains failures in plain words, and knows they were free", async () => {
    const failing = async (status: number, message: string) => {
      reply = { status, body: { error: { code: status, message, status: "X" } } };
      return google.explain(await google.structured(prompt, ListenResultSchema, options).catch((e: unknown) => e));
    };
    expect(await failing(400, "API key not valid. Please pass a valid API key.")).toMatchObject({ status: 500, rejected: true });
    expect(await failing(403, "denied")).toMatchObject({ status: 502, rejected: true });
    expect(google.explain(new Error("other"))).toBeNull();
  });
});

describe("helpers", () => {
  it("bills thinking as output and never double-counts cached input", () => {
    expect(usageOf(undefined)).toEqual({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
  });
  it("drops the $schema marker", () => expect(jsonSchema(ListenResultSchema)).not.toHaveProperty("$schema"));
});
