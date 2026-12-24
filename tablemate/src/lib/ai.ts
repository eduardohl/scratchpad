// Everything Tablemate asks an AI model, whichever company runs it.
// Never import this from a client component.
import "server-only";

import {
  ASK_SYSTEM,
  LISTEN_SYSTEM,
  PREPARE_SYSTEM,
  RECAP_SYSTEM,
  languageText,
  playbookText,
  stateText,
  transcriptText,
} from "./prompts";
import type { CallUsage } from "./pricing";
import { anthropic } from "./providers/anthropic";
import { google, googleKey } from "./providers/google";
import type { Metered, Prompt, Provider } from "./providers/types";
import { GameBriefSchema, ListenResultSchema } from "./schemas";
import type { AskRequest, GameBrief, GameConfig, ListenRequest, ListenResult } from "./types";

// Gemini when there's a key for it, since it costs far less to have listening all evening.
const DEFAULTS = googleKey()
  ? { listener: "gemini-3.5-flash-lite", answer: "gemini-3.8-flash" }
  : { listener: "claude-opus-5-5", answer: "claude-opus-5-5" };

export const LISTENER_MODEL = process.env.TABLEMATE_LISTENER_MODEL || DEFAULTS.listener;
export const ANSWER_MODEL = process.env.TABLEMATE_ANSWER_MODEL || DEFAULTS.answer;

export const providerFor = (model: string): Provider => (model.startsWith("gemini") ? google : anthropic);

if (providerFor(LISTENER_MODEL) !== providerFor(ANSWER_MODEL)) {
  // An uploaded rulebook lives with one company; the other couldn't open it.
  throw new Error("TABLEMATE_LISTENER_MODEL and TABLEMATE_ANSWER_MODEL must come from the same company.");
}

export class DeclinedError extends Error {
  constructor(
    message: string,
    readonly metered: Omit<Metered<unknown>, "result">,
  ) {
    super(message);
  }
}

export async function prepareGame(config: GameConfig): Promise<Metered<GameBrief>> {
  const { result, ...metered } = await providerFor(ANSWER_MODEL).structured(
    {
      system: PREPARE_SYSTEM,
      rulebook: config.rulebook,
      stable: "",
      volatile: `Prepare the playbook for tonight's game.
Game: ${config.gameName}
Players (${config.players.length}): ${config.players.join(", ")}
Table experience: ${config.experience}
${languageText(config)}
Write the playbook's text in the table's language. For watchWords, list the words this table will actually say: in Portuguese AND the English game terms they use (e.g. "ladrão", "robber", "banco", "porto"), lower-case.
${config.rulebook.kind === "none" ? "No rulebook provided; rely on what you know and be honest about gaps." : "The rulebook is attached above; follow it."}`,
    },
    GameBriefSchema,
    { model: ANSWER_MODEL, effort: "medium", maxTokens: 16000 },
  );
  if (!result) throw new DeclinedError("Couldn't prepare a playbook for that game. Try again.", metered);
  return { result, ...metered };
}

const SILENT: ListenResult["intervention"] = {
  speak: false,
  kind: "tip",
  urgency: "low",
  confidence: 0,
  message: "",
  topicKey: "",
};

/** The listener's prompt: rulebook and playbook first, then this moment's state and transcript. */
export function listenPrompt(req: ListenRequest): Prompt {
  const start = req.earlier[0]?.at ?? req.recent[0]?.at ?? Date.now();
  const volatile = `${stateText(req.state)}

PRESENCE SETTING: ${req.presence} (quiet = only high-stakes; balanced = default; guide = new players, more help welcome)
ALREADY RAISED RECENTLY (don't repeat): ${req.recentTopics.join(", ") || "none"}
WHAT YOU'VE ALREADY TOLD THE TABLE (don't say any of it again):
${req.said?.map((m) => `- ${m}`).join("\n") || "- (nothing yet)"}
WHY YOU'RE BEING CHECKED: ${req.reason}

EARLIER CONVERSATION (already reviewed, for context):
${transcriptText(req.earlier, start)}

NEW SINCE YOUR LAST LOOK (judge this):
${transcriptText(req.recent, start)}`;
  return { system: LISTEN_SYSTEM, rulebook: req.config.rulebook, stable: playbookText(req.config, req.brief), volatile };
}

export async function listen(req: ListenRequest): Promise<Metered<ListenResult>> {
  const { result: out, ...metered } = await providerFor(LISTENER_MODEL).structured(listenPrompt(req), ListenResultSchema, {
    model: LISTENER_MODEL,
    effort: "low",
    maxTokens: 4000,
  });
  if (!out) {
    return {
      result: {
        state: { phase: null, round: null, activePlayer: null, completedSetupStepIds: [], logEntries: [] },
        intervention: SILENT,
      },
      ...metered,
    };
  }
  out.intervention.confidence = Math.min(1, Math.max(0, out.intervention.confidence));
  if (!out.intervention.speak) out.intervention = { ...SILENT };
  return { result: out, ...metered };
}

/** Streams a spoken-style answer (or the end-of-game recap) as plain text. */
export async function ask(
  req: AskRequest,
  /** Called once the full answer is in, before the stream closes. Not called if it's cut short. */
  onUsage: (usage: CallUsage, model: string) => Promise<void>,
): Promise<ReadableStream<Uint8Array>> {
  const start = req.recent[0]?.at ?? Date.now();
  const recap = req.mode === "recap";
  const scores = Object.entries(req.state.scores)
    .map(([player, cats]) => `${player}: ${Object.values(cats).reduce((a, b) => a + b, 0)} (${JSON.stringify(cats)})`)
    .join("\n");
  const volatile = `${stateText(req.state)}
${scores ? `\nSCORES\n${scores}\n` : ""}
RECENT CONVERSATION:
${transcriptText(req.recent, start)}

${recap ? "Write the recap now." : `QUESTION: ${req.question}\n\nLatency-sensitive; begin your visible answer immediately.`}`;

  return providerFor(ANSWER_MODEL).stream(
    {
      system: recap ? RECAP_SYSTEM : ASK_SYSTEM,
      rulebook: req.config.rulebook,
      stable: playbookText(req.config, req.brief),
      volatile,
    },
    { model: ANSWER_MODEL, effort: "low", maxTokens: 4000 },
    onUsage,
  );
}

/** Upload a rulebook PDF once; later requests reference it by id instead of re-sending bytes. */
export function uploadRulebook(file: File): Promise<string> {
  return providerFor(ANSWER_MODEL).uploadPdf(file);
}

export function describeError(err: unknown): { status: number; message: string } {
  if (err instanceof DeclinedError) return { status: 422, message: err.message };
  const known = providerFor(ANSWER_MODEL).explain(err);
  return known ? { status: known.status, message: known.message } : { status: 500, message: "Unexpected error." };
}

/** True when the call was refused outright, so it cost nothing. */
export function wasRejected(err: unknown): boolean {
  return providerFor(ANSWER_MODEL).explain(err)?.rejected ?? false;
}
