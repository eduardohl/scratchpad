// What Tablemate needs from an AI company's API. One file per provider implements this.

import type { z } from "zod";
import type { CallUsage } from "../pricing";
import type { RulebookRef } from "../types";

/** Ordered from most to least stable, so providers can reuse the unchanged start of each request. */
export interface Prompt {
  system: string;
  rulebook: RulebookRef;
  /** Doesn't change during a game. */
  stable: string;
  /** This moment's state and conversation. */
  volatile: string;
}

export interface CallOptions {
  model: string;
  effort: "low" | "medium";
  maxTokens: number;
}

/** A call's result with what it used, so callers can account for its cost. */
export interface Metered<T> {
  result: T;
  usage: CallUsage;
  /** The model that answered, which can differ from the one requested. */
  model: string;
}

export interface Provider {
  /** Null when the model declined or returned something that doesn't fit the schema. */
  structured<T>(prompt: Prompt, schema: z.ZodType<T>, options: CallOptions): Promise<Metered<T | null>>;
  /**
   * Plain text as it's written. Resolves once the answer has begun, so early failures become
   * proper errors. `onUsage` runs after a complete answer, before the stream closes.
   */
  stream(prompt: Prompt, options: CallOptions, onUsage: (usage: CallUsage, model: string) => Promise<void>): Promise<ReadableStream<Uint8Array>>;
  /** Store a PDF and return an id to reference it by. */
  uploadPdf(file: File): Promise<string>;
  /** Null when the error isn't this provider's. `rejected` means the call was refused, so it cost nothing. */
  explain(err: unknown): { status: number; message: string; rejected: boolean } | null;
}

export const DECLINED_TEXT = "\n\nSorry, I can't help with that one.";
