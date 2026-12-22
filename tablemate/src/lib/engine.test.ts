import { describe, expect, it } from "vitest";
import { buildListenRequest, deliveryStep, queueIntervention } from "./engine";
import { newSession } from "./session";
import type { FeedItem } from "./session";
import type { GameBrief } from "./types";

const item = (delivery: FeedItem["delivery"]) => ({ delivery, at: 100_000 }) as FeedItem;
const loud = (now: number) => ({ now, lastCheckAt: 0, lastSpeechAt: now, speaking: true });
const quiet = (now: number) => ({ now, lastCheckAt: 0, lastSpeechAt: now - 5_000, speaking: false });

describe("deliveryStep", () => {
  it("delivers right away in a lull", () => {
    expect(deliveryStep(item("voice"), quiet(100_100), 0)).toBe("deliver");
  });
  it("shows a card within a couple of seconds even if nobody stops talking", () => {
    expect(deliveryStep(item("card"), loud(101_000), 0)).toBe("wait");
    expect(deliveryStep(item("card"), loud(102_000), 0)).toBe("deliver");
  });
  it("never talks over the table: voice becomes a card", () => {
    expect(deliveryStep(item("voice"), loud(105_000), 0)).toBe("wait");
    expect(deliveryStep(item("voice"), loud(108_000), 0)).toBe("deliver-as-card");
  });
  it("spaces corrections out instead of losing one", () => {
    const [a, b] = [{ ...item("card"), at: 1, urgency: "normal" }, { ...item("card"), at: 2, urgency: "normal" }] as FeedItem[];
    expect(queueIntervention([a], b)).toEqual([a, b]);
    expect(deliveryStep(item("card"), quiet(104_000), 98_000)).toBe("wait");
    expect(deliveryStep(item("card"), quiet(108_000), 98_000)).toBe("deliver");
  });
  it("puts urgent ones first", () => {
    const later = { ...item("card"), at: 9, urgency: "high" } as FeedItem;
    expect(queueIntervention([{ ...item("card"), urgency: "normal" } as FeedItem], later)[0]).toBe(later);
  });
});

describe("buildListenRequest", () => {
  it("tells the listener what was said and what's still waiting to be said", () => {
    const s = newSession(
      { gameName: "Catan", players: ["Ana"], experience: "new", rulebook: { kind: "none" } },
      {} as GameBrief,
      { presence: "balanced", voice: false, wakeWords: [] },
      { utterances: [{ id: "a", text: "oi", at: 5 }], feed: [{ ...item("card"), message: "first", at: 1 }] },
    );
    const queued = [{ ...item("card"), message: "second", at: 2 }];
    expect(buildListenRequest(s, "test", 10, queued)?.request.said).toEqual(["first", "second"]);
  });
});
