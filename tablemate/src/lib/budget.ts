// Spending caps. Before each Claude call we set aside an estimate; afterwards we replace it
// with what the call really cost. Setting it aside first means parallel requests can't slip
// past the cap together. The most a cap can be exceeded by is how far estimates were off.
import "server-only";

import type { Counters } from "./counters";

const MICRO = 1_000_000;

export interface Limits {
  gameUsd: number;
  dayUsd: number;
  /** Transcription streams opened per day; each can run for hours. */
  streamsPerDay: number;
}

function positive(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid spending limit: "${value}"`);
  return n;
}

export function limits(env: Record<string, string | undefined> = process.env): Limits {
  return {
    gameUsd: positive(env.TABLEMATE_GAME_LIMIT_USD, 8),
    dayUsd: positive(env.TABLEMATE_DAY_LIMIT_USD, 12),
    streamsPerDay: positive(env.TABLEMATE_STREAMS_PER_DAY, 30),
  };
}

/** Days turn over at 7 am in Brazil, so one game night doesn't straddle two. */
export function budgetDay(now = Date.now()): string {
  return new Date(now - 10 * 3600_000).toISOString().slice(0, 10);
}

/** Set-aside per call, in USD: roughly the high end of what each has cost in testing. */
export const ESTIMATE_USD = { listen: 0.03, ask: 0.04, prepare: 0.5 } as const;
export type PaidCall = keyof typeof ESTIMATE_USD;

export type Hold =
  | {
      ok: true;
      gameUsd: number | null;
      /** Replace the set-aside with the real cost. Skipping this keeps the estimate, the safe side. */
      settle: (actualUsd: number) => Promise<void>;
    }
  | { ok: false; limit: "game" | "day" };

/**
 * @param game counts toward this game's cap. Null skips it: direct questions keep working
 *   after a game's allowance is used up, until the day's is.
 */
export async function hold(store: Counters, call: PaidCall, game: string | null, l: Limits, now = Date.now()): Promise<Hold> {
  const estimate = Math.round(ESTIMATE_USD[call] * MICRO);
  const gameKey = game && `game:${game}`;
  const dayKey = `day:${budgetDay(now)}`;

  let gameTotal: number | null = null;
  if (gameKey) {
    gameTotal = await store.add(gameKey, estimate, Math.round(l.gameUsd * MICRO));
    if (gameTotal === null) return { ok: false, limit: "game" };
  }
  if ((await store.add(dayKey, estimate, Math.round(l.dayUsd * MICRO))) === null) {
    if (gameKey) await store.adjust(gameKey, -estimate);
    return { ok: false, limit: "day" };
  }

  let settled = false;
  return {
    ok: true,
    gameUsd: gameTotal === null ? null : gameTotal / MICRO,
    settle: async (actualUsd) => {
      if (settled) return;
      settled = true;
      const delta = Math.round(actualUsd * MICRO) - estimate;
      await store.adjust(dayKey, delta);
      if (gameKey) await store.adjust(gameKey, delta);
    },
  };
}

export async function takeStream(store: Counters, l: Limits, now = Date.now()): Promise<boolean> {
  return (await store.add(`streams:${budgetDay(now)}`, 1, l.streamsPerDay)) !== null;
}

/** Login throttling: per caller and overall, in 15-minute windows. */
export async function takeLoginAttempt(store: Counters, caller: string, now = Date.now()): Promise<boolean> {
  const window = Math.floor(now / 900_000);
  return (
    (await store.add(`login:${window}:${caller}`, 1, 10)) !== null && (await store.add(`login:${window}`, 1, 200)) !== null
  );
}
