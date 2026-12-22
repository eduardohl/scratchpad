import { describe, expect, it } from "vitest";
import { SegmentAssembler } from "./soniox";

const f = (text: string, speaker = "1") => ({ text, speaker, is_final: true });

describe("SegmentAssembler", () => {
  it("joins sub-word tokens across messages and closes at a pause", () => {
    const a = new SegmentAssembler();
    expect(a.push([f("Pos"), f("so")])).toEqual({ segments: [], interim: "Posso" });
    expect(a.push([f(" trocar?"), f("<end>")]).segments).toEqual([{ text: "Posso trocar?", speaker: "1" }]);
    expect(a.flush()).toEqual([]);
  });
  it("splits when the speaker changes", () => {
    const { segments } = new SegmentAssembler().push([f("Passo."), f(" Eu", "2"), f(" também", "2"), f("<end>")]);
    expect(segments).toEqual([{ text: "Passo.", speaker: "1" }, { text: "Eu também", speaker: "2" }]);
  });
  it("never commits non-final words", () => {
    const a = new SegmentAssembler();
    expect(a.push([f("Vou"), { text: " trocer", is_final: false, speaker: "1" }]).interim).toBe("Vou trocer");
    expect(a.push([f(" trocar"), f("<end>")]).segments[0].text).toBe("Vou trocar");
  });
});
