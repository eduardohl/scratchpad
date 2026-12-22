// Mapping anonymous voices ("1", "2") to players. Players introduce themselves out loud,
// or someone fixes a label by hand.

import { normalize } from "./gate";
import type { Utterance } from "./types";

/** Voice id → player name. Several voices can be one player: diarization sometimes splits a person. */
export type VoiceMap = Record<string, string>;

const INTRO = "(?:eu sou|sou|aqui e|quem fala e|meu nome e|me chamo|i'm|i am|this is|my name is)";

/** "eu sou o Rafa" → "Rafa", if Rafa is at the table. */
export function detectIntro(text: string, players: string[]): string | null {
  const n = normalize(text);
  for (const player of players) {
    const name = normalize(player).trim();
    if (!name) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(?<! nao| not) ${INTRO} (?:o |a )?${escaped} `).test(n)) return player;
  }
  return null;
}

/** A readable name for a voice nobody has claimed yet: stream-scoped "2:3" → "Voice 3". */
export function voiceLabel(voice: string, voices: VoiceMap): string {
  return voices[voice] ?? `Voice ${voice.split(":").at(-1)}`;
}

/** Fill in `speaker` from the current mapping, so fixing a label also fixes past lines. */
export function nameSpeakers(utterances: Utterance[], voices: VoiceMap): Utterance[] {
  return utterances.map((u) => (u.voice ? { ...u, speaker: voiceLabel(u.voice, voices) } : u));
}
