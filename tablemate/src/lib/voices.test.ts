import { describe, expect, it } from "vitest";
import { detectIntro, nameSpeakers, voiceLabel } from "./voices";

const PLAYERS = ["Edu", "Rafa", "Bia", "João"];

describe("detectIntro", () => {
  it("hears players introduce themselves", () => {
    expect(detectIntro("Eu sou o Rafa.", PLAYERS)).toBe("Rafa");
    expect(detectIntro("oi, aqui é a Bia", PLAYERS)).toBe("Bia");
    expect(detectIntro("me chamo Joao", PLAYERS)).toBe("João");
    expect(detectIntro("I'm Edu", PLAYERS)).toBe("Edu");
  });
  it("ignores names that aren't introductions", () => {
    expect(detectIntro("Rafa, sua vez", PLAYERS)).toBeNull();
    expect(detectIntro("eu não sou o Edu", PLAYERS)).toBeNull();
    expect(detectIntro("eu sou o melhor", PLAYERS)).toBeNull();
    expect(detectIntro("eu sou o Eduardo", PLAYERS)).toBeNull();
  });
});

describe("voice names", () => {
  it("renames past lines when a voice is claimed, and keeps streams apart", () => {
    const lines = [{ id: "a", text: "oi", at: 1, voice: "1:2" }, { id: "b", text: "oi", at: 2, voice: "2:2" }];
    expect(nameSpeakers(lines, { "1:2": "Edu" }).map((u) => u.speaker)).toEqual(["Edu", "Voice 2"]);
    expect(voiceLabel("1:4", {})).toBe("Voice 4");
  });
});
