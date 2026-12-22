import { describe, expect, it } from "vitest";
import { deliveryStep } from "./engine";
import type { FeedItem } from "./session";

const item = (delivery: FeedItem["delivery"]) => ({ delivery, at: 100_000 }) as FeedItem;
const loud = (now: number) => ({ now, lastCheckAt: 0, lastSpeechAt: now, speaking: true });
const quiet = (now: number) => ({ now, lastCheckAt: 0, lastSpeechAt: now - 5_000, speaking: false });

describe("deliveryStep", () => {
  it("delivers right away in a lull", () => {
    expect(deliveryStep(item("voice"), quiet(100_100))).toBe("deliver");
  });
  it("shows a card within a couple of seconds even if nobody stops talking", () => {
    expect(deliveryStep(item("card"), loud(101_000))).toBe("wait");
    expect(deliveryStep(item("card"), loud(102_000))).toBe("deliver");
  });
  it("never talks over the table: voice becomes a card", () => {
    expect(deliveryStep(item("voice"), loud(105_000))).toBe("wait");
    expect(deliveryStep(item("voice"), loud(108_000))).toBe("deliver-as-card");
  });
});
