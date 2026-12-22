import { describe, expect, it } from "vitest";
import { admit, confidenceThreshold, detectCues, detectWake, shouldCheck, windowTranscript } from "./gate";
import type { AdmitContext, CheckContext } from "./gate";
import type { Intervention, Utterance } from "./types";

const WAKE = ["tablemate", "table mate"];

describe("detectWake", () => {
  it("matches a leading wake word and strips it", () => {
    expect(detectWake("Hey Tablemate, can I trade twice?", WAKE)).toEqual({
      addressed: true,
      rest: "can i trade twice",
    });
  });
  it("matches a two-word wake phrase", () => {
    expect(detectWake("table mate how many cards do I draw", WAKE).addressed).toBe(true);
  });
  it("matches a short trailing address", () => {
    expect(detectWake("is that legal tablemate", WAKE)).toEqual({ addressed: true, rest: "is that legal" });
  });
  it("ignores passing mentions mid-sentence", () => {
    expect(detectWake("I was reading about tablemate and other apps last week", WAKE).addressed).toBe(false);
  });
  it("hears a Brazilian hey", () => {
    expect(detectWake("ei tablemate posso trocar duas vezes", WAKE)).toEqual({ addressed: true, rest: "posso trocar duas vezes" });
  });
  it("ignores unrelated speech", () => {
    expect(detectWake("pass me the dice", WAKE).addressed).toBe(false);
  });
});

describe("detectCues", () => {
  it("spots rule uncertainty without punctuation", () => {
    expect(detectCues("wait can you build on a port")).toContain("rule-question");
    expect(detectCues("I don't remember if robbers block that")).toContain("rule-question");
  });
  it("spots phase changes", () => {
    expect(detectCues("ok that's the last round")).toContain("phase-change");
    expect(detectCues("alright let's start")).toContain("phase-change");
  });
  it("stays silent on table banter", () => {
    expect(detectCues("who wants more pizza")).toEqual([]);
    expect(detectCues("nice move")).toEqual([]);
  });
  it("spots round transitions in any game", () => {
    expect(detectCues("ok round two everyone has seven cubes")).toContain("phase-change");
    expect(detectCues("everyone passed so production")).toContain("phase-change");
    expect(detectCues("the round is over")).toContain("phase-change");
  });
  it("understands Brazilian Portuguese, with or without accents", () => {
    expect(detectCues("pera aí pode isso")).toContain("rule-question");
    expect(detectCues("eu não lembro se pode")).toContain("rule-question");
    expect(detectCues("eu nao lembro se pode")).toContain("rule-question");
    expect(detectCues("de quem é a vez")).toContain("rule-question");
    expect(detectCues("beleza última rodada galera")).toContain("phase-change");
    expect(detectCues("acabou a geração todo mundo passou")).toContain("phase-change");
    expect(detectCues("rodada três")).toContain("phase-change");
  });
  it("ignores Portuguese banter", () => {
    expect(detectCues("porra que sorte do caralho")).toEqual([]);
    expect(detectCues("alguém quer mais cerveja")).toEqual([]);
    expect(detectCues("o flamengo jogou muito ontem")).toEqual([]);
  });
  it("needs whole words for round transitions", () => {
    expect(detectCues("walk around one more time")).toEqual([]);
  });
  it("uses the game's watch words", () => {
    expect(detectCues("seven robber time", ["robber", "bank"])).toContain("game-moment");
    expect(detectCues("seven robber time")).not.toContain("game-moment");
    expect(detectCues("I'll give the Bank two wheat", ["bank"])).toContain("game-moment");
  });
  it("does not match cue fragments inside other words", () => {
    expect(detectCues("the canine ate my meeple")).toEqual([]);
  });
});

const u = (text: string, at: number, typed = false): Utterance => ({ id: `${at}`, text, at, typed });

function checkCtx(over: Partial<CheckContext>): CheckContext {
  return {
    pending: [],
    lastCheckAt: 0,
    lastSpeechAt: 0,
    speaking: false,
    now: 100_000,
    phase: "play",
    presence: "balanced",
    ...over,
  };
}

describe("shouldCheck", () => {
  it("waits while the table is still talking", () => {
    const d = shouldCheck(checkCtx({ pending: [u("can I do that", 99_500)], lastSpeechAt: 99_500 }));
    expect(d.check).toBe(false);
  });
  it("checks after a pause when someone sounds unsure", () => {
    const d = shouldCheck(checkCtx({ pending: [u("can I do that", 90_000)], lastSpeechAt: 90_000, lastCheckAt: 80_000 }));
    expect(d.check).toBe(true);
  });
  it("looks anyway when a loud table never pauses", () => {
    const pending = [u("I'll keep my energy", 95_000), u("ok round two", 99_800)];
    expect(shouldCheck(checkCtx({ pending, lastSpeechAt: 99_800, speaking: true })).check).toBe(true);
  });
  it("lets the table answer a question first", () => {
    const ask = u("can I do that", 98_000);
    expect(shouldCheck(checkCtx({ pending: [ask], lastSpeechAt: 98_000, lastCheckAt: 80_000 })).check).toBe(false);
    const answered = [ask, u("no only once", 98_500)];
    expect(shouldCheck(checkCtx({ pending: answered, lastSpeechAt: 98_500, lastCheckAt: 80_000 })).check).toBe(true);
  });
  it("hears someone out while they're answering", () => {
    const pending = [u("can I do that", 93_000)];
    expect(shouldCheck(checkCtx({ pending, lastSpeechAt: 100_000, speaking: true, lastCheckAt: 80_000 })).check).toBe(false);
    expect(shouldCheck(checkCtx({ pending, lastSpeechAt: 96_000, speaking: false, lastCheckAt: 80_000 })).check).toBe(true);
  });
  it("does not spam calls", () => {
    const d = shouldCheck(checkCtx({ pending: [u("can I do that", 98_000)], lastSpeechAt: 98_000, lastCheckAt: 97_000 }));
    expect(d.check).toBe(false);
  });
  it("checks game moments, but less eagerly than questions", () => {
    const pending = [u("seven robber time", 98_000)];
    const base = { pending, lastSpeechAt: 98_000, watchWords: ["robber"] };
    expect(shouldCheck(checkCtx({ ...base, lastCheckAt: 90_000 })).check).toBe(false);
    expect(shouldCheck(checkCtx({ ...base, lastCheckAt: 80_000 })).check).toBe(true);
  });
  it("glances at a busy table with no cues", () => {
    const pending = ["pizza", "ha", "ok", "nice", "go"].map((t, i) => u(t, 90_000 + i * 1000));
    expect(shouldCheck(checkCtx({ pending, lastSpeechAt: 94_000, lastCheckAt: 85_000 })).check).toBe(false);
    expect(shouldCheck(checkCtx({ pending, lastSpeechAt: 94_000, lastCheckAt: 75_000 })).check).toBe(true);
  });
  it("ignores banter until the sweep interval", () => {
    const pending = [u("pizza", 95_000), u("ha", 96_000)];
    expect(shouldCheck(checkCtx({ pending, lastSpeechAt: 96_000, lastCheckAt: 70_000 })).check).toBe(false);
    expect(shouldCheck(checkCtx({ pending, lastSpeechAt: 96_000, lastCheckAt: 30_000 })).check).toBe(true);
  });
});

function iv(over: Partial<Intervention>): Intervention {
  return {
    id: "x",
    kind: "correction",
    urgency: "normal",
    confidence: 0.9,
    message: "Only one trade per turn.",
    topicKey: "trade-limit",
    at: 0,
    ...over,
  };
}

function admitCtx(over: Partial<AdmitContext>): AdmitContext {
  return {
    presence: "balanced",
    voice: true,
    phase: "play",
    now: 1_000_000,
    lastUnsolicitedAt: 0,
    recentTopics: {},
    dismissStreak: 0,
    ...over,
  };
}

describe("admit", () => {
  it("always answers direct questions", () => {
    expect(admit(iv({ direct: true, confidence: 0.1 }), admitCtx({})).delivery).toBe("voice");
    expect(admit(iv({ direct: true }), admitCtx({ voice: false })).delivery).toBe("card");
  });
  it("shows a confident correction as a card, not a voice, unless high urgency", () => {
    expect(admit(iv({}), admitCtx({})).delivery).toBe("card");
    expect(admit(iv({ urgency: "high" }), admitCtx({})).delivery).toBe("voice");
  });
  it("never repeats a topic", () => {
    const d = admit(iv({}), admitCtx({ recentTopics: { "trade-limit": 1_000_000 - 60_000 } }));
    expect(d.delivery).toBe("drop");
  });
  it("demotes to a badge during the cooldown", () => {
    expect(admit(iv({ kind: "reminder" }), admitCtx({ lastUnsolicitedAt: 1_000_000 - 10_000 })).delivery).toBe("badge");
  });
  it("never demotes a real correction just because it spoke recently", () => {
    const ctx = admitCtx({ lastUnsolicitedAt: 1_000_000 - 25_000 });
    expect(admit(iv({ kind: "correction" }), ctx).delivery).toBe("card");
    expect(admit(iv({ kind: "answer" }), ctx).delivery).toBe("card");
    expect(admit(iv({ kind: "reminder" }), ctx).delivery).toBe("badge");
  });
  it("lets high urgency through the cooldown", () => {
    expect(admit(iv({ urgency: "high" }), admitCtx({ lastUnsolicitedAt: 1_000_000 - 10_000 })).delivery).toBe("voice");
  });
  it("keeps tips out of the way unless in guide mode", () => {
    expect(admit(iv({ kind: "tip" }), admitCtx({})).delivery).toBe("badge");
    expect(admit(iv({ kind: "tip" }), admitCtx({ presence: "guide" })).delivery).toBe("card");
  });
  it("quiet mode only interrupts for high-stakes corrections", () => {
    expect(admit(iv({}), admitCtx({ presence: "quiet" })).delivery).toBe("badge");
    expect(admit(iv({ urgency: "high", confidence: 0.95 }), admitCtx({ presence: "quiet" })).delivery).toBe("voice");
  });
  it("gets more reserved after dismissals", () => {
    expect(confidenceThreshold("balanced", 0)).toBeCloseTo(0.7);
    expect(confidenceThreshold("balanced", 3)).toBeCloseTo(0.85);
    expect(admit(iv({ confidence: 0.75 }), admitCtx({ dismissStreak: 2 })).delivery).toBe("badge");
  });
  it("drops guesses outright", () => {
    expect(admit(iv({ confidence: 0.3 }), admitCtx({})).delivery).toBe("drop");
  });
});

describe("windowTranscript", () => {
  it("splits seen from new", () => {
    const all = [u("a", 1), u("b", 2), u("c", 3)];
    const { earlier, recent } = windowTranscript(all, 2);
    expect(earlier.map((x) => x.text)).toEqual(["a", "b"]);
    expect(recent.map((x) => x.text)).toEqual(["c"]);
  });
});
