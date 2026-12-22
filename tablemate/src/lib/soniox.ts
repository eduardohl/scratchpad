// Soniox real-time protocol, minus the I/O: the start message and turning its token stream
// into who-said-what segments.

import type { Session } from "./session";

export const SONIOX_URL = "wss://stt-rt.soniox.com/transcribe-websocket";

export interface SonioxToken {
  text: string;
  is_final: boolean;
  speaker?: string | number;
}

export interface SonioxMessage {
  tokens?: SonioxToken[];
  finished?: boolean;
  error_code?: number;
  error_message?: string;
}

export interface Segment {
  text: string;
  /** Diarization label, arbitrary and only meaningful within one stream. */
  speaker: string | null;
}

export function sonioxConfig(s: Pick<Session, "config" | "brief" | "settings">, sampleRate: number) {
  const portuguese = s.config.language === "pt-BR";
  const terms = [...s.settings.wakeWords.slice(0, 1), s.brief.title, ...s.config.players, ...(s.brief.watchWords ?? [])];
  return {
    model: "stt-rt-v6",
    audio_format: "pcm_s16le",
    sample_rate: sampleRate,
    num_channels: 1,
    language_hints: portuguese ? ["pt", "en"] : ["en"],
    enable_speaker_diarization: true,
    // Finalize at each pause (~1 s) rather than after ~6 s.
    enable_endpoint_detection: true,
    context: {
      general: [
        { key: "domain", value: "board games" },
        {
          key: "topic",
          value: portuguese
            ? `Friends playing ${s.brief.title}, speaking Brazilian Portuguese mixed with English game terms.`
            : `Friends playing ${s.brief.title}.`,
        },
      ],
      terms: [...new Set(terms)].slice(0, 100),
    },
  };
}

/**
 * Collects final tokens into segments, closing one when the speaker changes or Soniox
 * reports a pause ("<end>"). Non-final tokens only ever appear as interim text.
 */
export class SegmentAssembler {
  private text = "";
  private speaker: string | null = null;

  push(tokens: SonioxToken[]): { segments: Segment[]; interim: string } {
    const segments: Segment[] = [];
    let interim = "";
    for (const t of tokens) {
      if (t.text === "<end>" || t.text === "<fin>") {
        segments.push(...this.flush());
        continue;
      }
      if (!t.is_final) {
        interim += t.text;
        continue;
      }
      const speaker = t.speaker === undefined ? this.speaker : String(t.speaker);
      if (speaker !== this.speaker) {
        segments.push(...this.flush());
        this.speaker = speaker;
      }
      this.text += t.text;
    }
    return { segments, interim: (this.text + interim).trim() };
  }

  /** Close whatever is open, e.g. when the stream ends. */
  flush(): Segment[] {
    const text = this.text.trim();
    this.text = "";
    return text ? [{ text, speaker: this.speaker }] : [];
  }
}
